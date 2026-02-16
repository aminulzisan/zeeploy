const { spawn } = require('child_process');

/**
 * Executes a command using spawn (no shell) and returns a Promise.
 * @param {string} command - The command to run (e.g., 'git', 'docker')
 * @param {string[]} args - Array of arguments
 * @param {Object} options - Spawn options (cwd, env, etc.)
 * @returns {Promise<{stdout: string, stderr: string}>}
 */
function spawnPromise(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        const proc = spawn(command, args, options);
        let stdout = '';
        let stderr = '';

        if (proc.stdout) {
            proc.stdout.on('data', (data) => {
                stdout += data.toString();
            });
        }

        if (proc.stderr) {
            proc.stderr.on('data', (data) => {
                stderr += data.toString();
            });
        }

        proc.on('close', (code) => {
            if (code !== 0) {
                const error = new Error(`Command failed with code ${code}`);
                error.code = code;
                error.stdout = stdout;
                error.stderr = stderr;
                reject(error);
            } else {
                resolve({ stdout, stderr });
            }
        });

        proc.on('error', (err) => {
            reject(err);
        });
    });
}

module.exports = spawnPromise;
