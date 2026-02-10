/**
 * Secure Web Terminal Module for Zeeploy PaaS
 * 
 * Provides isolated terminal access to user containers via Socket.IO + docker exec.
 * - Each session is verified against MongoDB for ownership
 * - Container names are resolved from DB only (never user input)
 * - Uses child_process.spawn (not exec) for streaming I/O
 * - Kills terminal processes on disconnect
 * - 15-minute max session lifetime, 10-minute idle timeout
 */

const { spawn, execSync } = require('child_process');
const passport = require('passport');
const Deployment = require('./models/Deployment');

// --- Configuration ---
const MAX_INPUT_LENGTH = 1024;           // Max bytes per terminal:input message
const KILL_TIMEOUT_MS = 5000;            // Time to wait after SIGTERM before SIGKILL
const MAX_SESSION_DURATION_MS = 15 * 60 * 1000;  // 15 minutes max session lifetime
const IDLE_TIMEOUT_MS = 10 * 60 * 1000;          // 10 minutes idle timeout
const MAX_INPUT_PER_SECOND = 30;         // Rate limit: max inputs per second
const INPUT_WINDOW_MS = 1000;            // Window for rate limiting

// Logger placeholder — will use the same winston logger from index.js
let logger = console;

/**
 * Detect available shell inside a container.
 * Tries bash first, falls back to sh.
 */
function detectShell(containerName) {
    try {
        execSync(`docker exec ${containerName} which bash`, {
            timeout: 5000,
            stdio: 'pipe'
        });
        return '/bin/bash';
    } catch {
        return '/bin/sh';
    }
}

/**
 * Validate a repoName to prevent injection.
 * Only allows alphanumeric, hyphens, underscores, and dots.
 */
function isValidRepoName(repoName) {
    if (!repoName || typeof repoName !== 'string') return false;
    if (repoName.length > 100) return false;
    return /^[a-zA-Z0-9._-]+$/.test(repoName);
}

/**
 * Sanitize terminal input — strip null bytes.
 */
function sanitizeInput(data) {
    if (typeof data !== 'string') return '';
    return data.replace(/\0/g, '');
}

/**
 * Sets up the /terminal Socket.IO namespace with authentication,
 * ownership verification, and secure docker exec spawning.
 * 
 * @param {import('socket.io').Server} io - The Socket.IO server instance
 * @param {Function} sessionMiddleware - Express session middleware
 * @param {Object} [options] - Optional configuration
 * @param {Object} [options.logger] - Winston logger instance
 */
function setupTerminalNamespace(io, sessionMiddleware, options = {}) {
    if (options.logger) {
        logger = options.logger;
    }

    const terminalNs = io.of('/terminal');

    // --- Authentication middleware (reuse existing session + passport) ---
    const wrap = middleware => (socket, next) => middleware(socket.request, {}, next);
    terminalNs.use(wrap(sessionMiddleware));
    terminalNs.use(wrap(passport.initialize()));
    terminalNs.use(wrap(passport.session()));

    // Reject unauthenticated connections
    terminalNs.use((socket, next) => {
        if (socket.request.user) {
            next();
        } else {
            logger.warn(`[Terminal] Connection rejected: unauthorized socket ${socket.id}`);
            next(new Error('unauthorized'));
        }
    });

    // --- Connection handler ---
    terminalNs.on('connection', (socket) => {
        const user = socket.request.user;
        logger.info(`[Terminal] Socket connected: ${socket.id} for user: ${user.username}`);

        // Track active terminal process for this socket
        let activeProcess = null;
        let activeContainerName = null;
        let sessionTimer = null;
        let idleTimer = null;
        let inputCount = 0;
        let inputWindowStart = Date.now();

        // --- Stdout/stderr handlers (stored for proper cleanup) ---
        let stdoutHandler = null;
        let stderrHandler = null;
        let exitHandler = null;
        let errorHandler = null;

        /**
         * Reset idle timeout — called on every user input
         */
        function resetIdleTimeout() {
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                logger.info(`[Terminal] Idle timeout for socket ${socket.id}, container: ${activeContainerName}`);
                socket.emit('terminal:terminated', { reason: 'Idle timeout (10 minutes). Reconnect to continue.' });
                cleanupProcess(socket.id);
                socket.disconnect(true);
            }, IDLE_TIMEOUT_MS);
        }

        /**
         * Check input rate limit — returns true if within limits
         */
        function checkRateLimit() {
            const now = Date.now();
            if (now - inputWindowStart >= INPUT_WINDOW_MS) {
                // Reset window
                inputCount = 0;
                inputWindowStart = now;
            }
            inputCount++;
            return inputCount <= MAX_INPUT_PER_SECOND;
        }

        // --- Start terminal session ---
        socket.on('terminal:start', async (data) => {
            try {
                // Prevent multiple sessions per socket
                if (activeProcess) {
                    socket.emit('terminal:error', { message: 'Terminal session already active. Disconnect first.' });
                    return;
                }

                const { repoName } = data || {};

                // Validate repoName format
                if (!isValidRepoName(repoName)) {
                    socket.emit('terminal:error', { message: 'Invalid application name.' });
                    logger.warn(`[Terminal] Invalid repoName from user ${user.username}: ${repoName}`);
                    return;
                }

                // --- CRITICAL: Verify ownership via database ---
                const deployment = await Deployment.findOne({
                    repoName: repoName,
                    userId: user._id
                });

                if (!deployment) {
                    socket.emit('terminal:error', { message: 'Application not found or access denied.' });
                    logger.warn(`[Terminal] Access denied: user ${user.username} tried to access ${repoName}`);
                    return;
                }

                // Only allow terminal access to running containers
                if (deployment.status !== 'running') {
                    socket.emit('terminal:error', {
                        message: `Application is not running (status: ${deployment.status}). Deploy it first.`
                    });
                    return;
                }

                // --- Resolve container name from DB data (NEVER from user input) ---
                const containerName = `zeeploy-app-${user._id}-${deployment.repoName}`.toLowerCase();
                activeContainerName = containerName;

                logger.info(`[Terminal] Starting session for ${user.username} → container: ${containerName}`);

                // Verify container is actually running
                try {
                    execSync(`docker inspect --format="{{.State.Running}}" ${containerName}`, {
                        timeout: 5000,
                        stdio: 'pipe'
                    });
                } catch (err) {
                    socket.emit('terminal:error', { message: 'Container is not running. Please redeploy.' });
                    logger.warn(`[Terminal] Container not running: ${containerName}`);
                    activeContainerName = null;
                    return;
                }

                // Detect available shell
                const shell = detectShell(containerName);
                logger.info(`[Terminal] Using shell: ${shell} for container: ${containerName}`);

                // --- Spawn docker exec process ---
                // Using spawn (NOT exec) for streaming I/O
                // We use `script` as a PTY allocator inside the container.
                // Docker's -t flag fails with piped stdin, but `script -qc`
                // creates a PTY inside the container, giving proper prompt/echo.
                // Falls back to plain interactive shell if `script` isn't available.
                const scriptCmd = `script -qc "${shell}" /dev/null 2>/dev/null || exec ${shell}`;
                const termProcess = spawn('docker', [
                    'exec',
                    '-i',                    // Interactive (stdin open)
                    '-e', 'TERM=xterm-256color',  // Tell shell the terminal type
                    containerName,
                    '/bin/sh', '-c', scriptCmd
                ], {
                    stdio: ['pipe', 'pipe', 'pipe']
                });

                activeProcess = termProcess;

                socket.emit('terminal:started', {
                    shell,
                    containerName: deployment.repoName  // Only send repoName, not internal container name
                });

                // --- Set max session lifetime (15 minutes) ---
                sessionTimer = setTimeout(() => {
                    logger.info(`[Terminal] Session expired for socket ${socket.id}, container: ${containerName}`);
                    socket.emit('terminal:terminated', { reason: 'Session expired (15 minute limit). Reconnect to continue.' });
                    cleanupProcess(socket.id);
                    socket.disconnect(true);
                }, MAX_SESSION_DURATION_MS);

                // --- Start idle timeout ---
                resetIdleTimeout();

                // --- Stream stdout → client ---
                let isFirstOutput = true;
                stdoutHandler = (data) => {
                    let output = data.toString('utf-8');
                    // Filter out "Script started..." line if it appears at the start
                    if (isFirstOutput && output.includes('Script started')) {
                        output = output.replace(/Script started.*[\r\n]*/, '');
                        isFirstOutput = false;
                    }
                    if (output) socket.emit('terminal:output', output);
                };
                termProcess.stdout.on('data', stdoutHandler);

                // --- Stream stderr → client ---
                stderrHandler = (data) => {
                    let output = data.toString('utf-8');
                    if (isFirstOutput && output.includes('Script started')) {
                        output = output.replace(/Script started.*[\r\n]*/, '');
                        isFirstOutput = false;
                    }
                    if (output) socket.emit('terminal:output', output);
                };
                termProcess.stderr.on('data', stderrHandler);

                // --- Handle process exit ---
                exitHandler = (code, signal) => {
                    logger.info(`[Terminal] Process exited for ${containerName}: code=${code}, signal=${signal}`);
                    cleanupProcess(socket.id);
                    socket.emit('terminal:exit', { code, signal });
                };
                termProcess.on('exit', exitHandler);

                errorHandler = (err) => {
                    logger.error(`[Terminal] Process error for ${containerName}:`, err.message);
                    cleanupProcess(socket.id);
                    socket.emit('terminal:error', { message: 'Terminal process error.' });
                };
                termProcess.on('error', errorHandler);

            } catch (err) {
                logger.error(`[Terminal] Failed to start session:`, err);
                socket.emit('terminal:error', { message: 'Failed to start terminal session.' });
            }
        });

        // --- Handle terminal input from client ---
        socket.on('terminal:input', (data) => {
            if (!activeProcess || !activeProcess.stdin.writable) {
                return;
            }

            // Rate limit check
            if (!checkRateLimit()) {
                return; // Silently drop excess input
            }

            // Reset idle timeout on input
            resetIdleTimeout();

            // Validate and sanitize input
            if (typeof data !== 'string') return;
            if (data.length > MAX_INPUT_LENGTH) {
                socket.emit('terminal:error', { message: 'Input too large.' });
                return;
            }

            const sanitized = sanitizeInput(data);
            if (sanitized.length > 0) {
                try {
                    activeProcess.stdin.write(sanitized);
                } catch (err) {
                    logger.warn(`[Terminal] Failed to write to stdin:`, err.message);
                }
            }
        });

        // --- Handle terminal resize ---
        socket.on('terminal:resize', (data) => {
            // docker exec -i doesn't support resize natively without a PTY.
            // Known limitation — terminal still works, just without dynamic resizing.
            logger.debug(`[Terminal] Resize requested (cols=${data?.cols}, rows=${data?.rows}) — not supported in non-PTY mode`);
        });

        // --- Stop terminal session ---
        socket.on('terminal:stop', () => {
            cleanupProcess(socket.id);
        });

        // --- Cleanup on disconnect ---
        socket.on('disconnect', (reason) => {
            logger.info(`[Terminal] Socket ${socket.id} disconnected: ${reason}`);
            cleanupProcess(socket.id);
        });

        // --- Process cleanup helper ---
        // Removes all listeners, clears timers, kills process, nulls references
        function cleanupProcess(socketId) {
            // Clear timers
            if (sessionTimer) {
                clearTimeout(sessionTimer);
                sessionTimer = null;
            }
            if (idleTimer) {
                clearTimeout(idleTimer);
                idleTimer = null;
            }

            if (!activeProcess) return;

            const proc = activeProcess;
            const container = activeContainerName;
            activeProcess = null;
            activeContainerName = null;

            logger.info(`[Terminal] Cleaning up process for socket ${socketId}, container: ${container}`);

            // Remove all listeners to prevent memory leaks
            if (stdoutHandler && proc.stdout) {
                proc.stdout.removeListener('data', stdoutHandler);
            }
            if (stderrHandler && proc.stderr) {
                proc.stderr.removeListener('data', stderrHandler);
            }
            if (exitHandler) {
                proc.removeListener('exit', exitHandler);
            }
            if (errorHandler) {
                proc.removeListener('error', errorHandler);
            }
            stdoutHandler = null;
            stderrHandler = null;
            exitHandler = null;
            errorHandler = null;

            try {
                // Close stdin first
                if (proc.stdin && proc.stdin.writable) {
                    proc.stdin.end();
                }

                // Send SIGTERM
                if (!proc.killed) {
                    proc.kill('SIGTERM');
                }

                // Force kill after timeout if still alive
                const killTimeout = setTimeout(() => {
                    try {
                        if (!proc.killed) {
                            proc.kill('SIGKILL');
                            logger.warn(`[Terminal] Force-killed process for container: ${container}`);
                        }
                    } catch (e) {
                        // Process already dead
                    }
                }, KILL_TIMEOUT_MS);

                // Clear kill timeout if process exits cleanly
                proc.once('exit', () => {
                    clearTimeout(killTimeout);
                });
            } catch (err) {
                logger.error(`[Terminal] Error during cleanup:`, err.message);
            }
        }
    });

    logger.info('[Terminal] Terminal namespace /terminal initialized.');
    return terminalNs;
}

module.exports = { setupTerminalNamespace };
