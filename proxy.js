require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const { createProxyMiddleware } = require('http-proxy-middleware');
const winston = require('winston');
const path = require('path');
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
            }).populate('userId');
        } else if (isSubdomainOfBase(hostname, BASE_DOMAIN)) {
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
                logger.warn(`Blocking access for inactive user ${user.username} to ${hostname}`);
                return res.status(403).send('<h1>403 Forbidden</h1><p>This application has been paused due to a subscription issue or exceeded bandwidth limits. Please check your dashboard.</p>');
            }

            const proxy = createProxyMiddleware({
                target: `http://localhost:${runningDeployment.port}`,
                changeOrigin: true,
                ws: true,
                logLevel: 'warn',
                onError: (err, proxyReq, proxyRes) => {
                    logger.error(`[Proxy Error] for ${hostname}:`, err.message);
                    if (proxyRes && !proxyRes.headersSent) {
                        proxyRes.status(502).send('<h1>502 Bad Gateway</h1><p>The application is temporarily unavailable.</p>');
                    }
                }
            });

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
                        <p>The domain <strong>${hostname}</strong> has been saved but is not yet active.</p>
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
                return res.status(503).send(`
                    <div style="font-family: sans-serif; text-align: center; padding-top: 50px; color: #333;">
                        <h1>Application Paused</h1>
                        <p>The application <strong>${nonRunningDeployment.repoName}</strong> is currently paused.</p>
                        <p>Please resume the application from your Zeeploy dashboard to make it available.</p>
                    </div>
                `);
            }
            return res.status(503).sendFile(path.join(__dirname, 'offline.html'));
        }

        logger.warn(`404 Not Found for hostname: ${hostname}`);
        res.status(404).send(`
            <div style="font-family: sans-serif; text-align: center; padding-top: 50px; color: #333;">
                <h1>404 Not Found</h1>
                <p>The domain <strong>${hostname}</strong> is not configured correctly or no deployment was found.</p>
                <p>Please check your settings in the Zeeploy dashboard.</p>
            </div>
        `);

    } catch (error) {
        logger.error('[Proxy] Middleware error:', error);
        if (!res.headersSent) {
            res.status(500).send('<h1>500 Internal Server Error</h1><p>An error occurred in the proxy.</p>');
        }
    }
});

// Start Server
async function startServer() {
    try {
        await mongoose.connect(MONGODB_URI);
        logger.info('Proxy Service: Connected to MongoDB.');
        app.listen(PORT, () => {
            logger.info(`Proxy Service running on port ${PORT}`);
        });
    } catch (err) {
        logger.error('Proxy Service failed to start:', err);
        process.exit(1);
    }
}

startServer();
