module.exports = {
    apps: [{
        name: 'zeeploy',
        script: './index.js',
        instances: 1,
        exec_mode: 'fork',
        wait_ready: true,           // CRITICAL: Wait for ready signal before routing traffic
        listen_timeout: 10000,      // 10 seconds timeout for ready signal
        kill_timeout: 5000,         // 5 seconds for graceful shutdown
        autorestart: true,
        watch: false,
        max_memory_restart: '1G',
        env: {
            NODE_ENV: 'production'
        },
        error_file: './logs/pm2-error.log',
        out_file: './logs/pm2-out.log',
        log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
        merge_logs: true
    }]
};
