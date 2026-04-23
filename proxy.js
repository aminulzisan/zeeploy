require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const { createProxyMiddleware } = require('http-proxy-middleware');
const winston = require('winston');
const path = require('path');
const fs = require('fs').promises;
const rateLimit = require('express-rate-limit');

// Models
const User = require('./models/User');
const Deployment = require('./models/Deployment');
const Server = require('./models/Server');

// Config
const BASE_DOMAIN = process.env.BASE_DOMAIN || 'zeeploy.xyz';
const MAIN_APP_DOMAIN = process.env.MAIN_APP_DOMAIN || `www.${BASE_DOMAIN}`;
const MONGODB_URI = process.env.MONGODB_URI;
const SERVER_IP = process.env.SERVER_IP;
const PORT = process.env.PROXY_PORT || 8002;

// Logger
const logger = winston.createLogger({
    level: process.env.LOG_LEVEL || 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.json()
    ),
    transports: [
        new winston.transports.Console({
            format: winston.format.combine(
                winston.format.colorize(),
                winston.format.simple()
            )
        }),
    ],
});

const app = express();

// Trust Caddy reverse proxy for accurate IP detection
app.set('trust proxy', 1);

function normalizeAssetContentType(req, proxyRes) {
    const requestPath = (req.originalUrl || req.url || '').split('?')[0].toLowerCase();
    const currentType = String(proxyRes.headers['content-type'] || '').toLowerCase();

    // Some upstream app servers fall back to a generic content type for AVIF assets.
    // Normalize it here so browsers render the image instead of treating it as an unknown file.
    if (requestPath.endsWith('.avif') && (!currentType || currentType.startsWith('application/octet-stream'))) {
        proxyRes.headers['content-type'] = 'image/avif';
    }
}

// MEMORY LEAK FIX: Cache proxy instances by host:port to prevent creating new ones per request
const proxyCache = new Map();

function getOrCreateProxy(port, host = 'localhost') {
    const cacheKey = `${host}:${port}`;
    if (proxyCache.has(cacheKey)) {
        return proxyCache.get(cacheKey);
    }

    const proxy = createProxyMiddleware({
        target: `http://${host}:${port}`,
        changeOrigin: true,
        ws: true,
        logLevel: 'warn',
        on: {
            error: (err, req, res) => {
                logger.error(`[Proxy Error] for ${host}:${port}:`, err.message);
                if (res && !res.headersSent) {
                    // res can be a Socket (for WebSocket upgrades) which doesn't have .status()
                    if (typeof res.status === 'function') {
                        serveOfflinePage(res, 502,
                            'Service <span class="gradient-text">Unavailable</span>',
                            'The application is temporarily unavailable. The container may have crashed or is restarting.',
                            'Connection Failed',
                            '502'
                        );
                    } else if (typeof res.end === 'function') {
                        // It's a raw socket (WebSocket upgrade error)
                        res.end();
                    }
                }
            },
            proxyReq: (proxyReq, req, res) => {
                // FIX: Sanitize Origin header if it contains :0
                if (req.headers.origin && req.headers.origin.includes(':0')) {
                    const newOrigin = req.headers.origin.replace(':0', '');
                    proxyReq.setHeader('Origin', newOrigin);
                    // logger.debug(`[Proxy] Sanitized Origin header: ${req.headers.origin} -> ${newOrigin}`);
                }
            },
            proxyRes: (proxyRes, req, res) => {
                normalizeAssetContentType(req, proxyRes);
            }
        }
    });

    proxyCache.set(cacheKey, proxy);
    logger.info(`[Proxy] Created and cached proxy for ${host}:${port}`);
    return proxy;
}

// Clean up stale proxies periodically (every 10 minutes)
setInterval(() => {
    logger.info(`[Proxy] Cache size: ${proxyCache.size} proxies`);
}, 10 * 60 * 1000);

// SECURITY: Rate limiting to prevent DDoS attacks
const proxyRateLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 minute
    max: 100, // Limit each IP to 100 requests per minute
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
        logger.warn(`Rate limit exceeded for IP ${req.ip} on ${req.hostname}`);
        res.status(429).send('<h1>429 Too Many Requests</h1><p>Please slow down and try again later.</p>');
    }
});

app.use(proxyRateLimiter);

// Helpers
function isSubdomainOfBase(hostname, baseDomain) {
    if (hostname === baseDomain) return false;
    return hostname.endsWith('.' + baseDomain);
}

function getSubdomainFromHostname(hostname, baseDomain) {
    if (!isSubdomainOfBase(hostname, baseDomain)) return null;
    return hostname.replace('.' + baseDomain, '');
}

function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// Proxy Middleware
// Helper to serve dynamic offline page
async function serveOfflinePage(res, statusCode, title, message, status, errorCode) {
    try {
        let html = await fs.readFile(path.join(__dirname, 'offline.html'), 'utf-8');
        html = html.replace('{{TITLE}}', title || 'Application Offline')
            .replace('{{MESSAGE}}', message || 'The application is currently unavailable.')
            .replace('{{STATUS}}', status || 'Unknown Status')
            .replace('{{ERROR_CODE}}', errorCode || statusCode.toString());

        // Also handle the gradient text span separate if needed, but TITLE handles it mostly.
        // If we want "Application <span class='gradient-text'>Unavailable</span>", we pass that as title.

        res.status(statusCode).send(html);
    } catch (err) {
        logger.error('Failed to serve offline page:', err);
        res.status(statusCode).send(`<h1>${title}</h1><p>${message}</p>`);
    }
}

// Proxy Middleware
app.use(async (req, res, next) => {
    try {
        const hostname = req.hostname;

        // Skip main domain (handled by API server)
        if (hostname === MAIN_APP_DOMAIN || hostname === BASE_DOMAIN || hostname === 'localhost') {
            return res.status(404).send('Not Found: This is the User App Proxy. Main site is on a different port.');
        }

        let runningDeployment;
        let nonRunningDeployment;

        // First, check for a running deployment
        if (!hostname.endsWith('.' + BASE_DOMAIN)) {
            runningDeployment = await Deployment.findOne({
                customDomain: hostname,
                status: 'running',
                customDomainStatus: 'active'
            }).populate('userId').populate('server');
        } else if (isSubdomainOfBase(hostname, BASE_DOMAIN)) {
            const subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
            if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                runningDeployment = await Deployment.findOne({
                    subdomain: subdomain,
                    status: 'running'
                }).populate('userId').populate('server');
            }
        }

        if (runningDeployment && runningDeployment.port) {
            const user = runningDeployment.userId;
            if (user && user.subscriptionStatus === 'inactive') {
                logger.warn(`Blocking access for inactive user ${user.username} to ${hostname}`);
                return serveOfflinePage(res, 403,
                    'Access <span class="gradient-text">Denied</span>',
                    'This application has been paused due to a subscription issue or exceeded bandwidth limits. Please check your dashboard.',
                    'Limit Exceeded',
                    '403'
                );
            }

            let targetHost = 'localhost';
            if (runningDeployment.server) {
                targetHost = runningDeployment.server.ip;
            }

            const proxy = getOrCreateProxy(runningDeployment.port, targetHost);
            return proxy(req, res, next);
        }

        // Check for non-running
        if (!hostname.endsWith('.' + BASE_DOMAIN)) {
            nonRunningDeployment = await Deployment.findOne({
                customDomain: hostname
            });
        } else if (isSubdomainOfBase(hostname, BASE_DOMAIN)) {
            const subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
            if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                nonRunningDeployment = await Deployment.findOne({
                    subdomain: subdomain
                });
            }
        }

        if (nonRunningDeployment) {
            if (nonRunningDeployment.customDomain === hostname && nonRunningDeployment.customDomainStatus === 'pending') {
                return res.status(503).send(`
                    <div style="font-family: sans-serif; text-align: center; padding-top: 50px; color: #333;">
                        <h1>Domain Pending Verification</h1>
                        <p>The domain <strong>${escapeHtml(hostname)}</strong> has been saved but is not yet active.</p>
                        <p>Please add the following DNS records to your domain provider:</p>
                        <div style="display: inline-block; text-align: left; background: #f4f4f4; padding: 20px; border-radius: 8px; margin-top: 20px;">
                            <pre style="margin: 0; line-height: 1.6;"><strong>Type:</strong>  A<br><strong>Name:</strong>  @<br><strong>Value:</strong> ${SERVER_IP}</pre>
                            <hr style="border: 0; border-top: 1px solid #ddd; margin: 15px 0;">
                            <pre style="margin: 0; line-height: 1.6;"><strong>Type:</strong>  TXT<br><strong>Name:</strong>  _zeeploy-verify<br><strong>Value:</strong> ${nonRunningDeployment.verificationToken || 'Check your dashboard'}</pre>
                        </div>
                        <p style="margin-top: 20px;">We are checking your DNS settings in the background and will activate the domain automatically.</p>
                    </div>
                `);
            }
            if (nonRunningDeployment.status === 'paused') {
                return serveOfflinePage(res, 503,
                    'Application <span class="gradient-text">Paused</span>',
                    `The application <strong>${nonRunningDeployment.repoName}</strong> is currently paused. Please resume it from the dashboard.`,
                    'Paused',
                    '503'
                );
            }

            // Map other statuses
            let statusText = 'Stopped';
            let messageText = 'This application is currently not running.';

            if (nonRunningDeployment.status === 'building') {
                statusText = 'Building';
                messageText = 'This application is currently being built. Please check back in a few minutes.';
            } else if (nonRunningDeployment.status === 'failed') {
                statusText = 'Build Failed';
                messageText = 'The last build for this application failed. Please check the logs in your dashboard.';
            }

            return serveOfflinePage(res, 503,
                'Application <span class="gradient-text">Offline</span>',
                messageText,
                statusText,
                '503'
            );
        }

        logger.warn(`404 Not Found for hostname: ${hostname}`);
        return serveOfflinePage(res, 404,
            'Deployment <span class="gradient-text">Not Found</span>',
            `The domain <strong>${escapeHtml(hostname)}</strong> is not configured correctly or no deployment was found.`,
            'Not Found',
            '404'
        );

    } catch (error) {
        logger.error('[Proxy] Middleware error:', error);
        if (!res.headersSent) {
            res.status(500).send('<h1>500 Internal Server Error</h1><p>An error occurred in the proxy.</p>');
        }
    }
});

// --- WebSocket Upgrade Handling ---
const httpProxy = require('http-proxy'); // Ensure http-proxy is available (dependency of http-proxy-middleware)
const wsProxy = httpProxy.createProxyServer({
    ws: true,
    changeOrigin: true
});

wsProxy.on('error', (err, req, socket) => {
    logger.error('[Proxy WebSocket] Error:', err);
    socket.end();
});

// Start Server
async function startServer() {
    try {
        await mongoose.connect(MONGODB_URI);
        logger.info('Proxy Service: Connected to MongoDB.');

        const server = app.listen(PORT, () => {
            logger.info(`Proxy Service running on port ${PORT}`);
        });

        // Handle WebSocket Upgrades
        server.on('upgrade', async (req, socket, head) => {
            try {
                const hostHeader = req.headers.host;
                if (!hostHeader) {
                    socket.destroy();
                    return;
                }

                // Remove port from host if present
                const hostname = hostHeader.split(':')[0];

                // FIX: Sanitize Origin header for WebSocket upgrade
                if (req.headers.origin && req.headers.origin.includes(':0')) {
                    req.headers.origin = req.headers.origin.replace(':0', '');
                    logger.debug(`[Proxy WebSocket] Sanitized Origin header for upgrade`);
                }

                logger.info(`[Proxy WebSocket] Upgrade request for: ${hostname}`);

                // Logic matches standard middleware lookup
                let port = null;
                let targetHost = 'localhost';

                // 1. Check Custom Domain (Running)
                if (!hostname.endsWith('.' + BASE_DOMAIN)) {
                    const deployment = await Deployment.findOne({
                        customDomain: hostname,
                        status: 'running',
                        customDomainStatus: 'active'
                    }).select('port server').populate('server');
                    if (deployment) {
                        port = deployment.port;
                        if (deployment.server) targetHost = deployment.server.ip;
                    }
                }
                // 2. Check Subdomain (Running)
                else if (isSubdomainOfBase(hostname, BASE_DOMAIN)) {
                    const subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
                    if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                        const deployment = await Deployment.findOne({
                            subdomain: subdomain,
                            status: 'running'
                        }).select('port server').populate('server');
                        if (deployment) {
                            port = deployment.port;
                            if (deployment.server) targetHost = deployment.server.ip;
                        }
                    }
                }

                if (port) {
                    logger.info(`[Proxy WebSocket] Proxying to localhost:${port}`);

                    // FIX: Disable WebSocket compression to prevent "RSV1 must be clear" errors
                    if (req.headers['sec-websocket-extensions']) {
                        delete req.headers['sec-websocket-extensions'];
                    }

                    // Proxy the WebSocket
                    wsProxy.ws(req, socket, head, {
                        target: `http://${targetHost}:${port}`
                    });
                } else {
                    logger.warn(`[Proxy WebSocket] No running deployment found for ${hostname}`);
                    socket.destroy(); // Or simpler close
                }

            } catch (err) {
                logger.error('[Proxy WebSocket] Error handling upgrade:', err);
                socket.destroy();
            }
        });

    } catch (err) {
        logger.error('Proxy Service failed to start:', err);
        process.exit(1);
    }
}

startServer();
