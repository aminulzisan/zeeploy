require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const { createProxyMiddleware } = require('http-proxy-middleware');
const httpProxy = require('http-proxy'); // Requires 'http-proxy' (installed as dependency of http-proxy-middleware)
const winston = require('winston');
const path = require('path');
const fs = require('fs').promises;
const rateLimit = require('express-rate-limit');

// Models
const User = require('./models/User');
const Deployment = require('./models/Deployment');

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

// Global Proxy Server for WebSockets
const wsProxy = httpProxy.createProxyServer({
    ws: true,
    changeOrigin: true
});



wsProxy.on('error', (err, req, socket) => {
    // Silent error for sockets to prevent crashing, just close connection
    logger.warn(`[WS Proxy Error] ${err.message}`);
    if (socket.writable) {
        socket.end();
    }
});

// Trust Caddy reverse proxy for accurate IP detection
app.set('trust proxy', 1);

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

// Helper to serve dynamic offline page
async function serveOfflinePage(res, statusCode, title, message, status, errorCode) {
    try {
        let html = await fs.readFile(path.join(__dirname, 'offline.html'), 'utf-8');
        html = html.replace('{{TITLE}}', title || 'Application Offline')
            .replace('{{MESSAGE}}', message || 'The application is currently unavailable.')
            .replace('{{STATUS}}', status || 'Unknown Status')
            .replace('{{ERROR_CODE}}', errorCode || statusCode.toString());
        res.status(statusCode).send(html);
    } catch (err) {
        logger.error('Failed to serve offline page:', err);
        res.status(statusCode).send(`<h1>${title}</h1><p>${message}</p>`);
    }
}

/**
 * Shared logic to find a deployment based on hostname.
 * Returns { deployment, errorResponse }
 * errorResponse is an object { code, title, message, status } if an error occurred.
 */
async function findDeployment(hostname) {
    // Skip main domain
    if (hostname === MAIN_APP_DOMAIN || hostname === BASE_DOMAIN || hostname === 'localhost') {
        return { errorResponse: { code: 404, title: 'Not Found', message: 'Main site is on a different port.', status: 'Not Found' } };
    }

    let runningDeployment;
    let nonRunningDeployment;

    // 1. Check for Running Deployment
    if (!hostname.endsWith('.' + BASE_DOMAIN)) {
        // Custom Domain
        runningDeployment = await Deployment.findOne({
            customDomain: hostname,
            status: 'running',
            customDomainStatus: 'active'
        }).populate('userId');
    } else {
        // Subdomain
        const subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
        if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
            runningDeployment = await Deployment.findOne({
                subdomain: subdomain,
                status: 'running'
            }).populate('userId');
        }
    }

    if (runningDeployment && runningDeployment.port) {
        const user = runningDeployment.userId;
        if (user && user.subscriptionStatus === 'inactive') {
            return {
                errorResponse: {
                    code: 403,
                    title: 'Access <span class="gradient-text">Denied</span>',
                    message: 'This application has been paused due to a subscription issue.',
                    status: 'Limit Exceeded'
                }
            };
        }
        return { deployment: runningDeployment };
    }

    // 2. Check for Non-Running Deployment (for error messaging)
    if (!hostname.endsWith('.' + BASE_DOMAIN)) {
        nonRunningDeployment = await Deployment.findOne({ customDomain: hostname });
    } else {
        const subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
        if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
            nonRunningDeployment = await Deployment.findOne({ subdomain: subdomain });
        }
    }

    if (nonRunningDeployment) {
        if (nonRunningDeployment.customDomain === hostname && nonRunningDeployment.customDomainStatus === 'pending') {
            // Special HTML for pending domain
            return { isPendingDomain: true, deployment: nonRunningDeployment };
        }

        let statusText = 'Stopped';
        let messageText = 'This application is currently not running.';
        
        if (nonRunningDeployment.status === 'paused') {
            statusText = 'Paused';
            messageText = `The application <strong>${nonRunningDeployment.repoName}</strong> is currently paused.`;
        } else if (nonRunningDeployment.status === 'building') {
            statusText = 'Building';
            messageText = 'This application is currently being built. Please check back in a few minutes.';
        } else if (nonRunningDeployment.status === 'failed') {
            statusText = 'Build Failed';
            messageText = 'The last build for this application failed. Please check the logs.';
        }

        return {
            errorResponse: {
                code: 503,
                title: `Application <span class="gradient-text">${statusText}</span>`,
                message: messageText,
                status: statusText
            }
        };
    }

    return {
        errorResponse: {
            code: 404,
            title: 'Deployment <span class="gradient-text">Not Found</span>',
            message: `The domain <strong>${hostname}</strong> is not configured correctly.`,
            status: 'Not Found'
        }
    };
}

// HTTP Proxy Middleware
app.use(async (req, res, next) => {
    try {
        const result = await findDeployment(req.hostname);

        if (result.errorResponse) {
            return serveOfflinePage(res, result.errorResponse.code, result.errorResponse.title, result.errorResponse.message, result.errorResponse.status, result.errorResponse.code.toString());
        }

        if (result.isPendingDomain) {
             return res.status(503).send(`
                <div style="font-family: sans-serif; text-align: center; padding-top: 50px; color: #333;">
                    <h1>Domain Pending Verification</h1>
                    <p>The domain <strong>${req.hostname}</strong> is not yet active.</p>
                    <p>Please add the DNS records shown in your dashboard.</p>
                </div>
            `);
        }

        if (result.deployment) {
            const proxy = createProxyMiddleware({
                target: `http://localhost:${result.deployment.port}`,
                changeOrigin: true,
                ws: true, // Keep this for polling transports
                logLevel: 'warn',
                onError: (err, proxyReq, proxyRes) => {
                    logger.error(`[Proxy Error] for ${req.hostname}:`, err.message);
                    if (proxyRes && !proxyRes.headersSent) {
                        serveOfflinePage(proxyRes, 502,
                            'Service <span class="gradient-text">Unavailable</span>',
                            'The application is temporarily unavailable.',
                            'Connection Failed',
                            '502'
                        );
                    }
                }
            });
            return proxy(req, res, next);
        }
    } catch (error) {
        logger.error('[Proxy] Middleware error:', error);
        if (!res.headersSent) res.status(500).send('Internal Server Error');
    }
});

// Start Server & Handle WebSocket Upgrades
async function startServer() {
    try {
        await mongoose.connect(MONGODB_URI);
        logger.info('Proxy Service: Connected to MongoDB.');
        
        const server = app.listen(PORT, () => {
            logger.info(`Proxy Service running on port ${PORT}`);
        });

        // MANUAL UPGRADE HANDLING FOR WEBSOCKETS
        server.on('upgrade', async (req, socket, head) => {
            try {
                const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
                const hostname = hostHeader ? hostHeader.split(':')[0] : null;

                if (!hostname) {
                    socket.destroy();
                    return;
                }

                const result = await findDeployment(hostname);

                if (result.deployment && result.deployment.status === 'running' && result.deployment.port) {
                    wsProxy.ws(req, socket, head, {
                        target: `http://localhost:${result.deployment.port}`,
                        headers: {
                            'X-Forwarded-Proto': 'https',
                            'X-Forwarded-For': req.socket.remoteAddress,
                            'X-Forwarded-Host': req.headers.host
                        }
                    });
                } else {
                    socket.destroy();
                }
            } catch (err) {
                logger.error('[WS Upgrade Error]', err);
                socket.destroy();
            }
        });

    } catch (err) {
        logger.error('Proxy Service failed to start:', err);
        process.exit(1);
    }
}

startServer();

