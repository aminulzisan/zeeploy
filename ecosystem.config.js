module.exports = {
    apps: [{
        name: "zeeploy-api",
        script: "./index.js",
        watch: false,
        env: {
            NODE_ENV: "production",
            PORT: 3000
        }
    }, {
        name: "zeeploy-proxy",
        script: "./proxy.js",
        watch: false,
        env: {
            NODE_ENV: "production",
            PROXY_PORT: 8002
        }
    }]
}
