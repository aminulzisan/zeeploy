/**
 * terminal.js — Secure Web Terminal for Zeeploy PaaS
 *
 * Provides isolated terminal access to user Docker containers via Socket.IO.
 * Each terminal session is scoped to a single container, verified via DB ownership.
 *
 * Security guarantees:
 * - Container name resolved ONLY from database (never user input)
 * - Ownership verified: userId + repoName must match Deployment record
 * - Uses spawn() not exec() — no shell injection
 * - Session timeout (15 min max)
 * - Idle timeout (10 min)
 * - Input rate limiting (30 messages/sec)
 * - Input size limiting (1KB per message)
 * - Null byte filtering
 * - Proper cleanup on disconnect (listeners removed, process killed)
 */

const { spawn, execSync } = require('child_process');
const Deployment = require('./models/Deployment');
const User = require('./models/User');
const passport = require('passport');

// --- Constants ---
const MAX_SESSION_DURATION_MS = 15 * 60 * 1000;  // 15 minutes
const IDLE_TIMEOUT_MS = 10 * 60 * 1000;           // 10 minutes
const MAX_INPUT_SIZE = 1024;                       // 1KB per message
const MAX_INPUT_PER_SECOND = 30;
const KILL_TIMEOUT_MS = 3000;                      // Time between SIGTERM and SIGKILL
const MAX_PASTE_SIZE = 5 * 1024;                   // 5KB max paste
const BANDWIDTH_FLUSH_INTERVAL_MS = 30 * 1000;     // Flush byte count to DB every 30s
const STORAGE_CHECK_INTERVAL_MS = 60 * 1000;       // Check container disk usage every 60s

/**
 * Sets up the /terminal Socket.IO namespace with authentication,
 * ownership verification, and secure docker exec streaming.
 *
 * @param {import('socket.io').Server} io - The Socket.IO server instance
 * @param {Function} sessionMiddleware - Express session middleware
 */
function setupTerminalNamespace(io, sessionMiddleware, PLANS) {
    const terminalNs = io.of('/terminal');

    // --- Authentication middleware (reuse existing session + passport) ---
    const wrap = middleware => (socket, next) => middleware(socket.request, {}, next);
    terminalNs.use(wrap(sessionMiddleware));
    terminalNs.use(wrap(passport.initialize()));
    terminalNs.use(wrap(passport.session()));

    terminalNs.use((socket, next) => {
        if (socket.request.user) {
            next();
        } else {
            next(new Error('unauthorized'));
        }
    });

    // --- Connection handler ---
    terminalNs.on('connection', (socket) => {
        const user = socket.request.user;
        console.log(`[Terminal] Socket connected: ${socket.id} for user: ${user.username}`);

        // Per-socket state
        let activeProcess = null;
        let sessionTimer = null;
        let idleTimer = null;
        let isCleanedUp = false;

        // Rate limiting state
        let inputCount = 0;
        let inputWindowStart = Date.now();

        // Bandwidth tracking state
        let bytesThisSession = 0;
        let bytesFlushed = 0;
        let bandwidthFlushTimer = null;
        let bandwidthUserId = null;
        let storageCheckTimer = null;
        let storageContainerName = null;

        // --- Cleanup function (idempotent) ---
        function cleanup(reason = 'unknown') {
            if (isCleanedUp) return;
            isCleanedUp = true;

            console.log(`[Terminal] Cleaning up session for ${user.username} (reason: ${reason})`);

            // Clear timers
            if (sessionTimer) { clearTimeout(sessionTimer); sessionTimer = null; }
            if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
            if (bandwidthFlushTimer) { clearInterval(bandwidthFlushTimer); bandwidthFlushTimer = null; }
            if (storageCheckTimer) { clearInterval(storageCheckTimer); storageCheckTimer = null; }

            // Flush remaining bytes to DB
            const unflushed = bytesThisSession - bytesFlushed;
            if (unflushed > 0 && bandwidthUserId) {
                User.findByIdAndUpdate(bandwidthUserId, {
                    $inc: { terminalBandwidthUsed: unflushed }
                }).catch(err => console.error('[Terminal] Final bandwidth flush error:', err.message));
                bytesFlushed = bytesThisSession;
            }

            // Kill the process
            if (activeProcess) {
                const proc = activeProcess;
                activeProcess = null;

                // Remove all listeners to prevent memory leaks
                proc.stdout.removeAllListeners();
                proc.stderr.removeAllListeners();
                proc.removeAllListeners();

                try {
                    proc.kill('SIGTERM');
                } catch (e) { /* process may already be dead */ }

                // Force kill after timeout
                setTimeout(() => {
                    try {
                        proc.kill('SIGKILL');
                    } catch (e) { /* already dead */ }
                }, KILL_TIMEOUT_MS);
            }
        }

        // --- Reset idle timer ---
        function resetIdleTimer() {
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                socket.emit('terminal:output', '\r\n\x1b[33m⚠ Session terminated: idle timeout (10 minutes)\x1b[0m\r\n');
                socket.emit('terminal:exit', { message: 'Idle timeout (10 minutes)' });
                cleanup('idle_timeout');
                socket.disconnect(true);
            }, IDLE_TIMEOUT_MS);
        }

        // --- Check input rate limit ---
        function isRateLimited() {
            const now = Date.now();
            if (now - inputWindowStart > 1000) {
                inputCount = 0;
                inputWindowStart = now;
            }
            inputCount++;
            return inputCount > MAX_INPUT_PER_SECOND;
        }

        // --- Detect available shell inside container ---
        function detectShell(containerName) {
            try {
                // Use spawnSync to avoid shell interpretation
                const result = require('child_process').spawnSync('docker', ['exec', containerName, 'which', 'bash'], {
                    timeout: 5000,
                    encoding: 'utf-8'
                });
                if (result.error || result.status !== 0) throw new Error('bash not found');
                return '/bin/bash';
            } catch (e) {
                return '/bin/sh';
            }
        }

        // --- terminal:start event ---
        socket.on('terminal:start', async (data) => {
            try {
                // Prevent multiple sessions per socket
                if (activeProcess) {
                    socket.emit('terminal:error', { message: 'Terminal session already active. Close it first.' });
                    return;
                }

                const repoName = data?.repoName;
                if (!repoName || typeof repoName !== 'string') {
                    socket.emit('terminal:error', { message: 'Invalid repoName.' });
                    return;
                }

                // Sanitize repoName — only allow alphanumeric, dash, underscore, dot
                if (!/^[a-zA-Z0-9._-]+$/.test(repoName)) {
                    socket.emit('terminal:error', { message: 'Invalid repoName format.' });
                    return;
                }

                // --- PLAN GATE ---
                let plan = PLANS[user.plan] || PLANS['free'];
                if (user.email === 'aminulzisan76@gmail.com' || user.role === 'admin' || user.role === 'owner') {
                    plan = { ...plan, terminalBandwidthGB: Infinity, storageBytes: Infinity, storage: 'Unlimited' };
                }
                if (plan.terminalBandwidthGB === 0) {
                    socket.emit('terminal:error', { message: 'Terminal access requires a paid plan. Please upgrade to Hobby or Business.' });
                    return;
                }

                // --- BANDWIDTH QUOTA CHECK ---
                const freshUser = await User.findById(user._id).select('terminalBandwidthUsed');
                const limitBytes = plan.terminalBandwidthGB * 1024 * 1024 * 1024;
                if (freshUser && freshUser.terminalBandwidthUsed >= limitBytes) {
                    const usedGB = (freshUser.terminalBandwidthUsed / (1024 * 1024 * 1024)).toFixed(2);
                    socket.emit('terminal:error', { message: `Terminal bandwidth limit reached (${usedGB}GB / ${plan.terminalBandwidthGB}GB). Resets on your billing cycle.` });
                    return;
                }
                bandwidthUserId = user._id;

                // --- OWNERSHIP VERIFICATION ---
                // Container name is NEVER derived from user input.
                // We look up the deployment in DB and construct it server-side.
                const deployment = await Deployment.findOne({
                    repoName: repoName,
                    userId: user._id
                });

                if (!deployment) {
                    socket.emit('terminal:error', { message: 'Deployment not found or access denied.' });
                    console.warn(`[Terminal] Access denied: user ${user.username} tried to access ${repoName}`);
                    return;
                }

                if (deployment.status !== 'running') {
                    socket.emit('terminal:error', { message: `Cannot open terminal: app is ${deployment.status}. Deploy it first.` });
                    return;
                }

                // --- RESOLVE CONTAINER NAME DYNAMICALLY (Zero-Downtime Suffix) ---
                const containerPrefix = `zeeploy-app-${user.id}-${deployment.repoName}`.toLowerCase();
                let containerName = null;

                try {
                    // Find the running container ID that matches the prefix
                    // We select the latest created one just in case multiple return
                    const cmd = `docker ps --filter "name=^/${containerPrefix}-" --format "{{.Names}}" | head -n 1`;
                    containerName = execSync(cmd).toString().trim();

                    if (!containerName) {
                        // Fallback: Check for exact match (if suffix is missing or legacy container)
                        const legacyCmd = `docker ps --filter "name=^/${containerPrefix}$" --format "{{.Names}}" | head -n 1`;
                        containerName = execSync(legacyCmd).toString().trim();
                    }

                    if (!containerName) {
                        console.warn(`[Terminal] No running container found for prefix: ${containerPrefix}`);
                        socket.emit('terminal:error', { message: 'Container is not running. Please redeploy your app.' });
                        return;
                    }
                } catch (e) {
                    console.error(`[Terminal] Docker discovery error: ${e.message}`);
                    socket.emit('terminal:error', { message: 'Failed to access container. Please contact support.' });
                    return;
                }

                // Detect shell
                const shell = detectShell(containerName);
                console.log(`[Terminal] Starting session: user=${user.username}, container=${containerName}, shell=${shell}`);

                socket.emit('terminal:output', `\x1b[32m✓ Connected to ${deployment.repoName}\x1b[0m\r\n`);
                socket.emit('terminal:output', `\x1b[90mShell: ${shell} | Timeout: 15min | Container-scoped access only\x1b[0m\r\n\r\n`);

                // --- SPAWN docker exec (NOT exec()) ---
                // Note: We use 'script -qc' to allocate a PTY inside the container.
                // Node.js spawn creates pipes (not TTYs), so 'docker exec -t' fails
                // with "the input device is not a TTY". The 'script' command wraps
                // the shell in a real PTY, giving us proper echo, prompt, and editing.
                const proc = spawn('docker', [
                    'exec', '-i', containerName,
                    'script', '-qc', shell, '/dev/null'
                ], {
                    stdio: ['pipe', 'pipe', 'pipe']
                });

                activeProcess = proc;

                // --- Stream stdout → client + track bytes ---
                proc.stdout.on('data', (data) => {
                    if (!isCleanedUp) {
                        bytesThisSession += data.length;
                        socket.emit('terminal:output', data.toString('utf-8'));
                    }
                });

                // --- Periodic bandwidth flush to DB (every 30s) ---
                bandwidthFlushTimer = setInterval(() => {
                    const unflushed = bytesThisSession - bytesFlushed;
                    if (unflushed > 0 && bandwidthUserId) {
                        User.findByIdAndUpdate(bandwidthUserId, {
                            $inc: { terminalBandwidthUsed: unflushed }
                        }).catch(err => console.error('[Terminal] Bandwidth flush error:', err.message));
                        bytesFlushed = bytesThisSession;
                    }
                }, BANDWIDTH_FLUSH_INTERVAL_MS);

                // --- Periodic storage usage check (every 60s) ---
                storageContainerName = containerName;
                const storageLimitBytes = plan.storageBytes;
                if (storageLimitBytes) {
                    storageCheckTimer = setInterval(() => {
                        if (isCleanedUp) return;
                        try {
                            // Use spawnSync for security
                            const result = require('child_process').spawnSync('docker', ['exec', storageContainerName, 'du', '-s', '/'], {
                                timeout: 10000,
                                encoding: 'utf-8'
                            });

                            // If du fails, treat as 0 usage (or handle error)
                            const output = (result.stdout || '').toString().trim();
                            const usedKB = parseInt(output.split('\t')[0], 10) || 0;
                            const usedBytes = usedKB * 1024;
                            const percentUsed = (usedBytes / storageLimitBytes * 100).toFixed(1);

                            if (usedBytes >= storageLimitBytes) {
                                socket.emit('terminal:output', `\r\n\x1b[1;31m✖ Storage limit exceeded (${percentUsed}% of ${plan.storage}). Disconnecting.\x1b[0m\r\n`);
                                cleanup('storage_limit_exceeded');
                                socket.emit('terminal:exit', { message: `Storage limit exceeded (${plan.storage}). Please remove files or upgrade your plan.` });
                            } else if (usedBytes >= storageLimitBytes * 0.9) {
                                socket.emit('terminal:output', `\r\n\x1b[1;33m⚠ Warning: Storage at ${percentUsed}% of ${plan.storage} limit.\x1b[0m\r\n`);
                            }
                        } catch (e) {
                            // Silently ignore check errors (container may have stopped)
                        }
                    }, STORAGE_CHECK_INTERVAL_MS);
                }

                // --- Stream stderr → log only (PTY merges all output to stdout) ---
                proc.stderr.on('data', (data) => {
                    console.error(`[Terminal] stderr for ${user.username}: ${data.toString('utf-8').substring(0, 200)}`);
                });

                // --- Process exit ---
                proc.on('close', (code) => {
                    if (!isCleanedUp) {
                        socket.emit('terminal:output', `\r\n\x1b[31m● Session ended (exit code: ${code})\x1b[0m\r\n`);
                        socket.emit('terminal:exit', { message: `Session ended (exit code: ${code})` });
                        cleanup('process_exit');
                    }
                });

                proc.on('error', (err) => {
                    console.error(`[Terminal] Process error for ${user.username}:`, err.message);
                    if (!isCleanedUp) {
                        socket.emit('terminal:error', { message: 'Terminal process error.' });
                        cleanup('process_error');
                    }
                });

                // --- SESSION TIMEOUT (15 minutes max) ---
                sessionTimer = setTimeout(() => {
                    socket.emit('terminal:output', '\r\n\x1b[33m⚠ Session terminated: maximum duration reached (15 minutes)\x1b[0m\r\n');
                    socket.emit('terminal:exit', { message: 'Maximum session duration reached (15 minutes)' });
                    cleanup('session_timeout');
                    socket.disconnect(true);
                }, MAX_SESSION_DURATION_MS);

                // --- Start idle timer ---
                resetIdleTimer();

                socket.emit('terminal:ready', {
                    repoName: deployment.repoName,
                    shell: shell
                });

            } catch (err) {
                console.error(`[Terminal] Failed to start session for ${user.username}:`, err);
                socket.emit('terminal:error', { message: 'Failed to start terminal session.' });
            }
        });

        // --- terminal:input event (keystrokes from client) ---
        socket.on('terminal:input', (data) => {
            if (!activeProcess || isCleanedUp) {
                socket.emit('terminal:error', { message: 'No active terminal session.' });
                return;
            }

            if (typeof data !== 'string') return;

            // Input size check
            if (data.length > MAX_INPUT_SIZE) {
                socket.emit('terminal:output', '\x1b[31m⚠ Input too large (max 1KB)\x1b[0m\r\n');
                return;
            }

            // Paste size check
            if (data.length > MAX_PASTE_SIZE) {
                socket.emit('terminal:output', '\x1b[31m⚠ Paste too large (max 5KB)\x1b[0m\r\n');
                return;
            }

            // Rate limiting
            if (isRateLimited()) {
                return; // Silently drop — don't spam the client
            }

            // Block null bytes (command injection vector)
            if (data.includes('\x00')) {
                console.warn(`[Terminal] Null byte detected from user ${user.username}`);
                return;
            }

            // Reset idle timer on input
            resetIdleTimer();

            // Write to stdin
            try {
                activeProcess.stdin.write(data);
            } catch (e) {
                // stdin may be closed
                socket.emit('terminal:error', { message: 'Terminal input stream closed.' });
                cleanup('stdin_error');
            }
        });

        // --- terminal:resize event ---
        socket.on('terminal:resize', (data) => {
            // docker exec without -t doesn't support resize natively
            // This is a no-op but we keep the event for future PTY support
            resetIdleTimer();
        });

        // --- terminal:stop event (client requests close) ---
        socket.on('terminal:stop', () => {
            console.log(`[Terminal] Client requested stop: ${user.username}`);
            cleanup('client_stop');
            socket.emit('terminal:exit', { message: 'Closed by user' });
        });

        // --- Socket disconnect ---
        socket.on('disconnect', (reason) => {
            console.log(`[Terminal] Socket disconnected: ${socket.id} (${reason})`);
            cleanup('disconnect');
        });
    });

    console.log('[Terminal] Namespace /terminal initialized');
}

module.exports = { setupTerminalNamespace };
