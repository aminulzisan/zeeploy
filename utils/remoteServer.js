const { Client } = require('ssh2');
const fs = require('fs');
const path = require('path');

/**
 * Connects to a remote server via SSH.
 * @param {Object} config - { host, port, username, password, privateKey }
 * @returns {Promise<Client>} Connected SSH client
 */
function connectSSH(config) {
    return new Promise((resolve, reject) => {
        const conn = new Client();
        conn.on('ready', () => resolve(conn))
            .on('error', (err) => reject(err))
            .connect(config);
    });
}

/**
 * Executes a command on the remote server.
 * @param {Client} conn - Active SSH connection
 * @param {string} command - Command to execute
 * @returns {Promise<{stdout: string, stderr: string}>}
 */
function execCommand(conn, command) {
    return new Promise((resolve, reject) => {
        conn.exec(command, (err, stream) => {
            if (err) return reject(err);
            let stdout = '';
            let stderr = '';
            stream.on('close', (code, signal) => {
                if (code !== 0) {
                    reject(new Error(`Command failed with code ${code}: ${stderr}`));
                } else {
                    resolve({ stdout, stderr });
                }
            }).on('data', (data) => {
                stdout += data;
            }).stderr.on('data', (data) => {
                stderr += data;
            });
        });
    });
}

/**
 * Installs Docker and unzip on the remote server.
 * @param {Object} config - SSH config
 * @returns {Promise<void>}
 */
async function setupServer(config) {
    const conn = await connectSSH(config);
    try {
        // Check if docker is installed
        try {
            await execCommand(conn, 'docker --version');
            console.log('Docker already installed on remote.');
        } catch (e) {
            console.log('Installing Docker on remote...');
            await execCommand(conn, 'curl -fsSL https://get.docker.com -o get-docker.sh');
            await execCommand(conn, 'sh get-docker.sh');
        }

        // Install unzip if missing
        try {
            await execCommand(conn, 'unzip -v');
        } catch (e) {
            console.log('Installing unzip on remote...');
            // Detecting OS is hard, assume Ubuntu/Debian for now or try generic
            try {
                await execCommand(conn, 'apt-get update && apt-get install -y unzip');
            } catch (err) {
                console.log('Failed to install unzip, maybe not Debian/Ubuntu? Ignoring.');
            }
        }
    } finally {
        conn.end();
    }
}

/**
 * Uploads a file to the remote server.
 * @param {Client} conn 
 * @param {string} localPath 
 * @param {string} remotePath 
 */
function uploadFile(conn, localPath, remotePath) {
    return new Promise((resolve, reject) => {
        conn.sftp((err, sftp) => {
            if (err) return reject(err);
            sftp.fastPut(localPath, remotePath, (err) => {
                if (err) reject(err);
                else resolve();
            });
        });
    });
}

/**
 * Executes a command on the remote server and streams output.
 * @param {Client} conn - Active SSH connection
 * @param {string} command - Command to execute
 * @param {Function} onStdout - Callback for stdout data
 * @param {Function} onStderr - Callback for stderr data
 * @returns {Promise<void>} Resolves when command finishes
 */
function streamCommand(conn, command, onStdout, onStderr) {
    return new Promise((resolve, reject) => {
        conn.exec(command, (err, stream) => {
            if (err) return reject(err);
            stream.on('close', (code, signal) => {
                if (code !== 0) {
                    // Start/Build might return non-zero but we still want to resolve to let caller handle it?
                    // Actually, usually we want to know if it failed.
                    reject(new Error(`Command failed with code ${code}`));
                } else {
                    resolve();
                }
            }).on('data', (data) => {
                if (onStdout) onStdout(data.toString());
            }).stderr.on('data', (data) => {
                if (onStderr) onStderr(data.toString());
            });
        });
    });
}

module.exports = {
    connectSSH,
    execCommand,
    setupServer,
    uploadFile,
    streamCommand
};
