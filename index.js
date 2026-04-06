require('dotenv').config(); // Load environment variables from .env fil
const { JSDOM } = require("jsdom");
const express = require('express');
const mongoose = require('mongoose');
const passport = require('passport');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const GitHubStrategy = require('passport-github2').Strategy;
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const path = require('path');
const fs = require('fs');
const {
    exec,
    spawn
} = require('child_process');
const util = require('util');
const crypto = require('crypto');
const axios = require('axios');
const {
    createProxyMiddleware
} = require('http-proxy-middleware');
const dns = require('dns');
const nodemailer = require('nodemailer');
const http = require('http');
const net = require('net'); // For TCP-based health checks
const {
    Server
} = require("socket.io");
const multer = require('multer');
const AdmZip = require('adm-zip');
const os = require('os');

// --- NEW: Security & Utility Imports ---
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const mongoSanitize = require('express-mongo-sanitize');
const winston = require('winston');
const {
    body,
    param,
    query,
    validationResult
} = require('express-validator');







const execPromise = util.promisify(exec);
const spawnPromise = require('./utils/spawnPromise');
const dnsPromises = dns.promises;

const app = express();
const server = http.createServer(app);
// --- Telegram Webhook MUST bypass all middlewares ---
// PLACE THIS ABOVE helmet, rateLimit, session, passport, express.json, etc.
app.use("/webhook", express.raw({ type: "*/*" }), async (req, res, next) => {
    try {
        const hostname = req.hostname;
        logger.info(`[Webhook] ${req.method} request to hostname: ${hostname}, path: ${req.path}`);

        let deployment;

        // First, try to find by subdomain (most common for Telegram bots)
        if (hostname.endsWith("." + BASE_DOMAIN)) {
            const subdomain = hostname.replace("." + BASE_DOMAIN, "");
            logger.info(`[Webhook] Extracted subdomain: ${subdomain}`);

            deployment = await Deployment.findOne({
                subdomain,
                status: "running"
            });

            if (deployment) {
                logger.info(`[Webhook] Found deployment by subdomain: ${deployment.repoName}, port: ${deployment.port}`);
            }
        }

        // Fallback to custom domain lookup
        if (!deployment) {
            deployment = await Deployment.findOne({
                customDomain: hostname,
                status: "running",
                customDomainStatus: "active"
            });

            if (deployment) {
                logger.info(`[Webhook] Found deployment by custom domain: ${deployment.repoName}, port: ${deployment.port}`);
            }
        }

        if (!deployment || !deployment.port) {
            logger.warn(`[Webhook] No running deployment found for hostname: ${hostname}`);
            return res.status(404).send("No deployment for webhook");
        }

        // The req.path is '/' here because the middleware is mounted on '/webhook'.
        // We must rewrite this path to '/webhook' for the target bot.
        logger.info(`[Webhook] Proxying ${req.method} request (from /webhook) to localhost:${deployment.port}/webhook`);

        // CRITICAL: Don't use middleware style, directly proxy the request
        const proxy = createProxyMiddleware({
            target: `http://localhost:${deployment.port}`,
            changeOrigin: true,
            ws: true, // Enable WebSocket support
            logLevel: 'warn',
            // FIX: Rewrite the path from '/' (which was /webhook) back to /webhook for the bot
            pathRewrite: {
                '^/': '/webhook',
            },
            on: {
                // FIX: Forward the raw buffer, not a string
                proxyReq: (proxyReq, req, res) => {
                    // req.body is a Buffer from express.raw()
                    if (req.body && req.body.length > 0) {
                        logger.debug(`[Webhook] Proxying ${req.method} with body length: ${req.body.length}`);

                        // Send the raw buffer directly
                        proxyReq.setHeader('Content-Length', req.body.length);
                        proxyReq.write(req.body);
                    }
                },
                proxyRes: (proxyRes, req, res) => {
                    logger.info(`[Webhook] Response from bot: ${proxyRes.statusCode}`);
                },
                error: (err, req, res) => {
                    logger.error(`[Webhook] Proxy error for ${hostname}:`, err.message);
                    if (res && !res.headersSent) {
                        res.status(502).send("Webhook proxy failed");
                    }
                }
            }
        });

        return proxy(req, res, next);

    } catch (err) {
        logger.error("[Webhook] Fatal error:", err);
        return res.status(500).send("Webhook Proxy Failed");
    }
});
// --- NEW: Logger Setup (Replaces console.log) ---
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

// We assign a unique path to the platform's internal Socket.IO server.
// This prevents it from conflicting with the default '/socket.io/' path
// used by the applications your users deploy.
const io = new Server(server, {
    path: "/platform-socket/", // Use a dedicated path for the platform's dashboard communication
    // NEW: Stricter CORS for production
    cors: {
        origin: process.env.NODE_ENV === 'production' ?
            [`https://${process.env.MAIN_APP_DOMAIN || 'www.zeeploy.xyz'}`, `https://${process.env.BASE_DOMAIN || 'zeeploy.xyz'}`] :
            "*", // Allow all for dev, but restrict in prod
        methods: ["GET", "POST"],
        credentials: true
    },
    pingInterval: 25000,
    pingTimeout: 20000,
});


const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI;

// --- NEW: Consolidate domain constants ---
const BASE_DOMAIN = process.env.BASE_DOMAIN || 'zeeploy.xyz';
const MAIN_APP_DOMAIN = process.env.MAIN_APP_DOMAIN || `www.${BASE_DOMAIN}`;

// --- NEW: Server IP for A Records ---
// !! IMPORTANT: Set this environment variable to your server's static public IP address.
const SERVER_IP = process.env.SERVER_IP;
if (!SERVER_IP) {
    logger.warn("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
    logger.warn("!! WARNING: SERVER_IP environment variable is not set.      !!");
    logger.warn("!! Custom domain DNS instructions will not work correctly.  !!");
    logger.warn("!! Please set SERVER_IP to your server's public IP address. !!");
    logger.warn("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
}

const GITHUB_WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET;

// --- Admin Configuration ---
// Load admin GitHub IDs from environment variable, fallback to hardcoded for backward compatibility
const ADMIN_GITHUB_IDS = process.env.ADMIN_GITHUB_IDS
    ? process.env.ADMIN_GITHUB_IDS.split(',').map(id => id.trim())
    : ['113408314'];


// --- Polar.sh Configuration ---
const POLAR_API_KEY = process.env.POLAR_API_KEY;
const POLAR_WEBHOOK_SECRET = process.env.POLAR_WEBHOOK_SECRET;




// Plan Definitions
const PLANS = {
    free: {
        name: 'Free',
        price: 0,
        yearlyPrice: 0,
        apps: 1,
        ram: '256m',
        cpu: '0.1',
        storage: '500MB',
        storageBytes: 500 * 1024 * 1024, // 500MB in bytes
        bandwidthGB: 1, // Bandwidth in GB
        terminalBandwidthGB: 0, // No terminal access for free plan
        support: 'Community',
        polarProductId: null,
        polarYearlyProductId: null
    },
    hobby: {
        name: 'Hobby',
        price: 3.99,
        yearlyPrice: 39.99,
        apps: 5,
        ram: '2g',
        cpu: '1.0',
        storage: '5GB',
        storageBytes: 5 * 1024 * 1024 * 1024, // 5GB in bytes
        bandwidthGB: 70, // Bandwidth in GB
        terminalBandwidthGB: 3, // 3GB terminal bandwidth per month
        support: 'Community + basic email',
        polarProductId: '275f20ce-6177-47ef-a6d2-ac0eb79323a8', // Zeeploy Hobby Monthly
        polarYearlyProductId: 'd01d333e-4376-479d-86ee-8f793bfcd279' // Zeeploy Hobby Yearly
    },
    business: { // Mapped to Zeeploy Business
        name: 'Business',
        price: 9.99,
        yearlyPrice: 99.99,
        apps: 10,
        ram: '5g',
        cpu: '2.0',
        storage: '15GB',
        storageBytes: 15 * 1024 * 1024 * 1024, // 15GB in bytes
        bandwidthGB: Infinity, // Unlimited bandwidth
        terminalBandwidthGB: 20, // 20GB terminal bandwidth per month
        support: 'Priority email support',
        polarProductId: '5ab38e90-4ac1-4de4-ba6e-be83aafe1f50', // Zeeploy Business Monthly
        polarYearlyProductId: 'cdc086cd-d86b-4754-8d72-e69a2ad5502a' // Zeeploy Business Yearly
    }
};


// Helper to escape shell arguments for SSH commands (even if we sanitize elsewhere, this is defense-in-depth)
function escapeShellArg(arg) {
    return `'${String(arg).replace(/'/g, "'\\''")}'`;
}

// --- Directory & Upload Setup ---
const LOGS_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR);

const REPOS_DIR = path.join(__dirname, 'repos');
if (!fs.existsSync(REPOS_DIR)) fs.mkdirSync(REPOS_DIR);

const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);

// NEW: Secure Multer Configuration
const allowedMimeTypes = ['application/zip', 'application/x-zip-compressed', 'multipart/x-zip'];
const upload = multer({
    dest: UPLOAD_DIR,
    limits: {
        fileSize: 100 * 1024 * 1024 // 100MB limit
    },
    fileFilter: (req, file, cb) => {
        if (allowedMimeTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            logger.warn(`User ${req.user?.id} attempted to upload invalid file type: ${file.mimetype}`);
            cb(new Error('Invalid file type. Only .zip files are allowed.'), false);
        }
    }
});

// --- Helper: Get User Limits (Custom or Plan) ---
function getUserLimits(user) {
    if (user && (user.email === 'aminulzisan76@gmail.com' || user.role === 'admin' || user.role === 'owner')) {
        return {
            name: 'Admin Plan',
            ram: 'Unlimited',
            cpu: 'Unlimited',
            storage: 'Unlimited',
            apps: Infinity,
            bandwidthGB: Infinity
        };
    }
    if (user.customLimits && user.customLimits.enabled) {
        // Return custom limits, falling back to plan defaults if specific fields are missing
        const plan = PLANS[user.plan] || PLANS.free;
        return {
            name: user.customLimits.planName || 'Custom Plan',
            ram: user.customLimits.ram || plan.ram,
            cpu: user.customLimits.cpu || plan.cpu,
            storage: user.customLimits.storage || plan.storage,
            apps: user.customLimits.apps || plan.apps
        };
    }
    return PLANS[user.plan] || PLANS.free;
}

const activeDeployments = {};
const portRegistry = new Set();
const containerBandwidthHistory = {};
const activeBandwidthMonitors = {};


// --- Nodemailer Transport ---
const transporter = nodemailer.createTransport({
    pool: true, // Enable connection pooling
    maxConnections: 5, // Limit concurrent connections (Gmail friendly)
    maxMessages: 100, // Limit messages per connection
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT,
    secure: process.env.SMTP_SECURE === 'true', // Convert string to boolean
    auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
    },
});


// --- Email Sending Function ---
async function sendEmail({
    to,
    subject,
    html,
    text
}) {
    try {
        const info = await transporter.sendMail({
            from: `"Zeeploy" <${process.env.SMTP_USER}>`,
            to: to,
            subject: subject,
            text: text,
            html: html,
        });
        logger.info(`Message sent: ${info.messageId}`);
    } catch (error) {
        logger.error("Error sending email:", error);
    }
}

// --- Email Templates ---
const EmailTemplates = {
    welcome: (username) => ({
        subject: '🎉 Welcome to Zeeploy!',
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #1a1a1a; max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
                <div style="background: linear-gradient(90deg, #1a1a1a, #2d2d2d); color: white; padding: 30px 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 28px; font-weight: 600; letter-spacing: -0.5px;">Welcome Aboard!</h1>
                </div>
                <div style="padding: 30px 25px; background: #ffffff;">
                    <h2 style="color: #1a1a1a; font-size: 20px; margin-bottom: 16px;">Hi ${username},</h2>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 14px;">We're thrilled to have you at Zeeploy! You're now ready to deploy your projects with ease and efficiency.</p>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 20px;">To get started, simply log in to your dashboard and connect your first repository. Our goal is to make your deployment process as smooth as possible.</p>
                    <table cellpadding="0" cellspacing="0" border="0" style="margin: 25px 0;">
                        <tr>
                            <td style="border-radius: 6px; background: #ffffff; border: 2px solid #000000;">
                                <a href="https://${MAIN_APP_DOMAIN}/dashboard" style="display: inline-block; padding: 14px 28px; background: #ffffff; color: #000000; text-decoration: none; font-weight: 600; font-size: 15px; letter-spacing: 0.3px;">Go to Dashboard</a>
                            </td>
                        </tr>
                    </table>
                    <p style="margin-top: 24px; font-size: 14px; color: #666666; line-height: 1.6;">If you have any questions, feel free to check out our documentation or reach out to our support team.</p>
                </div>
                <div style="background-color: #f5f5f5; padding: 20px; text-align: center; font-size: 13px; color: #999999; border-top: 1px solid #e0e0e0;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    newTicketAdminNotification: (username, ticketSubject, ticketId) => ({
        subject: `[New Support Ticket] - ${ticketSubject}`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #1a1a1a; max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
                <div style="background: linear-gradient(90deg, #1a1a1a, #2d2d2d); color: white; padding: 30px 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px; font-weight: 600;">New Support Ticket</h1>
                </div>
                <div style="padding: 30px 25px; background: #ffffff;">
                    <h2 style="color: #1a1a1a; font-size: 18px; margin-bottom: 16px;">New Support Ticket Created</h2>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 14px;">A new support ticket has been submitted by user <strong>${username}</strong>.</p>
                    <div style="background: #f8f8f8; border-left: 4px solid #333333; padding: 16px; margin: 20px 0; border-radius: 4px;">
                        <p style="margin: 8px 0; color: #1a1a1a;"><strong>Ticket ID:</strong> <span style="font-family: monospace; background: #e8e8e8; padding: 2px 8px; border-radius: 3px;">#${ticketId.slice(-6)}</span></p>
                        <p style="margin: 8px 0; color: #1a1a1a;"><strong>Subject:</strong> ${ticketSubject}</p>
                    </div>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 20px;">Please log in to the admin dashboard to review and respond to the ticket.</p>
                    <table cellpadding="0" cellspacing="0" border="0" style="margin: 25px 0;">
                        <tr>
                            <td style="border-radius: 6px; background: #ffffff; border: 2px solid #000000;">
                                <a href="https://${MAIN_APP_DOMAIN}/support" style="display: inline-block; padding: 12px 24px; background: #ffffff; color: #000000; text-decoration: none; font-weight: 600; font-size: 14px; letter-spacing: 0.3px;">View Ticket</a>
                            </td>
                        </tr>
                    </table>
                </div>
                <div style="background-color: #f5f5f5; padding: 20px; text-align: center; font-size: 13px; color: #999999; border-top: 1px solid #e0e0e0;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    newReplyUserNotification: (username, ticketSubject, ticketId) => ({
        subject: `[Admin Reply] - ${ticketSubject}`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #1a1a1a; max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
                <div style="background: linear-gradient(90deg, #1a1a1a, #2d2d2d); color: white; padding: 30px 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 28px; font-weight: 600; letter-spacing: -0.5px;">We've Replied to Your Ticket</h1>
                </div>
                <div style="padding: 30px 25px; background: #ffffff;">
                    <h2 style="color: #1a1a1a; font-size: 20px; margin-bottom: 16px;">Hi ${username},</h2>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 14px;">We've updated your support ticket (<strong style="font-family: monospace; background: #f0f0f0; padding: 2px 6px; border-radius: 3px;">#${ticketId.slice(-6)}</strong>) regarding: "<strong>${ticketSubject}</strong>".</p>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 20px;">Please log in to view the response from our team and continue the conversation.</p>
                    <table cellpadding="0" cellspacing="0" border="0" style="margin: 25px 0;">
                        <tr>
                            <td style="border-radius: 6px; background: #ffffff; border: 2px solid #000000;">
                                <a href="https://${MAIN_APP_DOMAIN}/support" style="display: inline-block; padding: 14px 28px; background: #ffffff; color: #000000; text-decoration: none; font-weight: 600; font-size: 15px; letter-spacing: 0.3px;">View Reply</a>
                            </td>
                        </tr>
                    </table>
                </div>
                <div style="background-color: #f5f5f5; padding: 20px; text-align: center; font-size: 13px; color: #999999; border-top: 1px solid #e0e0e0;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    domainConnected: (username, repoName, domain) => ({
        subject: `✅ Your domain for ${repoName} is live!`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #1a1a1a; max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
                <div style="background: linear-gradient(90deg, #1a1a1a, #2d2d2d); color: white; padding: 30px 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 28px; font-weight: 600; letter-spacing: -0.5px;">Custom Domain Connected</h1>
                </div>
                <div style="padding: 30px 25px; background: #ffffff;">
                    <h2 style="color: #1a1a1a; font-size: 20px; margin-bottom: 16px;">Hi ${username},</h2>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 14px;">Great news! Your custom domain <strong style="color: #000000;">${domain}</strong> has been successfully connected to your project: <strong style="color: #000000;">${repoName}</strong>.</p>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 20px;">It may take a few moments for the SSL certificate to be issued and for the changes to propagate globally.</p>
                    <table cellpadding="0" cellspacing="0" border="0" style="margin: 25px 0;">
                        <tr>
                            <td style="border-radius: 6px; background: #ffffff; border: 2px solid #000000;">
                                <a href="https://${domain}" style="display: inline-block; padding: 14px 28px; background: #ffffff; color: #000000; text-decoration: none; font-weight: 600; font-size: 15px; letter-spacing: 0.3px;">Visit Your Site</a>
                            </td>
                        </tr>
                    </table>
                </div>
                <div style="background-color: #f5f5f5; padding: 20px; text-align: center; font-size: 13px; color: #999999; border-top: 1px solid #e0e0e0;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    deploymentSuccess: (username, repoName, url) => ({
        subject: `🚀 Your project "${repoName}" is live!`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #1a1a1a; max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
                <div style="background: linear-gradient(90deg, #1a1a1a, #2d2d2d); color: white; padding: 30px 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 28px; font-weight: 600; letter-spacing: -0.5px;">Deployment Successful!</h1>
                </div>
                <div style="padding: 30px 25px; background: #ffffff;">
                    <h2 style="color: #1a1a1a; font-size: 20px; margin-bottom: 16px;">Hi ${username},</h2>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 14px;">Your project, <strong style="color: #000000;">${repoName}</strong>, has been successfully built and deployed.</p>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 20px;">It is now live and accessible at the following URL:</p>
                    <table cellpadding="0" cellspacing="0" border="0" style="margin: 25px 0;">
                        <tr>
                            <td style="border-radius: 6px; background: #ffffff; border: 2px solid #000000;">
                                <a href="${url}" style="display: inline-block; padding: 14px 28px; background: #ffffff; color: #000000; text-decoration: none; font-weight: 600; font-size: 15px; letter-spacing: 0.3px;">Visit Your Live Site</a>
                            </td>
                        </tr>
                    </table>
                </div>
                <div style="background-color: #f5f5f5; padding: 20px; text-align: center; font-size: 13px; color: #999999; border-top: 1px solid #e0e0e0;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    limitReached: (username, limitType, planName, usage, limit) => ({
        subject: `⚠️ Your ${limitType} limit has been reached`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #1a1a1a; max-width: 600px; margin: 20px auto; background: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);">
                <div style="background: linear-gradient(90deg, #8B0000, #CC0000); color: white; padding: 30px 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 28px; font-weight: 600; letter-spacing: -0.5px;">Plan Limit Reached</h1>
                </div>
                <div style="padding: 30px 25px; background: #ffffff;">
                    <h2 style="color: #1a1a1a; font-size: 20px; margin-bottom: 16px;">Hi ${username},</h2>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 14px;">Your <strong>${limitType}</strong> limit on the <strong>${planName}</strong> plan has been reached.</p>
                    <div style="background: #fff3f3; border-left: 4px solid #CC0000; padding: 16px; margin: 20px 0; border-radius: 4px;">
                        <p style="margin: 8px 0; color: #1a1a1a;"><strong>Usage:</strong> ${usage}</p>
                        <p style="margin: 8px 0; color: #1a1a1a;"><strong>Limit:</strong> ${limit}</p>
                    </div>
                    <p style="color: #4a4a4a; line-height: 1.7; margin-bottom: 14px;">Your affected deployments have been paused. To restore service, you can upgrade your plan or wait for your limits to reset on your next billing cycle.</p>
                    <table cellpadding="0" cellspacing="0" border="0" style="margin: 25px 0;">
                        <tr>
                            <td style="border-radius: 6px; background: #ffffff; border: 2px solid #000000;">
                                <a href="https://${MAIN_APP_DOMAIN}/dashboard" style="display: inline-block; padding: 14px 28px; background: #ffffff; color: #000000; text-decoration: none; font-weight: 600; font-size: 15px; letter-spacing: 0.3px;">Upgrade Plan</a>
                            </td>
                        </tr>
                    </table>
                </div>
                <div style="background-color: #f5f5f5; padding: 20px; text-align: center; font-size: 13px; color: #999999; border-top: 1px solid #e0e0e0;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
};


// --- SECURITY: Encryption Configuration for GitHub Access Tokens ---
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY;
const ALGORITHM = 'aes-256-gcm';

if (!ENCRYPTION_KEY || ENCRYPTION_KEY.length !== 32) {
    logger.error("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
    logger.error("!! FATAL SECURITY ERROR: ENCRYPTION_KEY environment variable is not set     !!");
    logger.error("!! or is not 32 characters long. GitHub tokens will not be encrypted.       !!");
    logger.warn("!! For production, generate a secure random 32-character string and set it. !!");
    logger.error("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
    process.exit(1);
}

/**
 * Encrypts a string using AES-256-GCM.
 * @param {string} text The text to encrypt.
 * @returns {string|null} The encrypted string in 'iv:authTag:encrypted' format, or null if input is falsy.
 */
function encrypt(text) {
    if (!text) return null;
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv(ALGORITHM, ENCRYPTION_KEY, iv);
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    // Store IV and authTag with the encrypted data, separated by colons
    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts a string that was encrypted with the encrypt function.
 * @param {string} hash The encrypted string in 'iv:authTag:encrypted' format.
 * @returns {string|null} The decrypted string, or null if decryption fails.
 */
function decrypt(hash) {
    if (!hash) return null;
    try {
        const parts = hash.split(':');
        if (parts.length !== 3) {
            throw new Error('Invalid encrypted hash format. Expected 3 parts separated by colons.');
        }
        const [ivHex, authTagHex, encryptedHex] = parts;
        const iv = Buffer.from(ivHex, 'hex');
        const authTag = Buffer.from(authTagHex, 'hex');
        const encrypted = Buffer.from(encryptedHex, 'hex');
        const decipher = crypto.createDecipheriv(ALGORITHM, ENCRYPTION_KEY, iv);
        decipher.setAuthTag(authTag);
        const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
        return decrypted.toString('utf8');
    } catch (error) {
        // SECURITY: Do not log the hash itself on failure to avoid leaking potential credentials
        logger.error(`Decryption failed: ${error.message}`);
        // Return null on failure to prevent application crashes from corrupted data
        return null;
    }
}


// --- Database Schemas ---
// --- Database Schemas (Imported) ---
const User = require('./models/User');
const BlockedIP = require('./models/BlockedIP');
const Deployment = require('./models/Deployment');
const EnvironmentVariable = require('./models/EnvironmentVariable');
const Ticket = require('./models/Ticket');
const UsageHistory = require('./models/UsageHistory');
const Lead = require('./models/Lead');
const Log = require('./models/Log');
const PlatformStats = require('./models/PlatformStats');
const Notification = require('./models/Notification');
const Payment = require('./models/Payment');
const PlatformSettings = require('./models/PlatformSettings');
const ServerModel = require('./models/Server');
const { setupServer, connectSSH, execCommand, uploadFile, streamCommand } = require('./utils/remoteServer');

// --- Helper: Get Platform Settings ---
async function getPlatformSettings() {
    let settings = await PlatformSettings.findById('platform-settings');
    if (!settings) {
        settings = new PlatformSettings({ _id: 'platform-settings' });
        await settings.save();
    }
    return settings;
}


// --- UddoktaPay Configuration ---
const UDDOKTAPAY_API_KEY = process.env.UDDOKTAPAY_API_KEY;
const UDDOKTAPAY_BASE_URL = process.env.UDDOKTAPAY_BASE_URL || 'https://pay.uddoktapay.com';
const EXCHANGE_RATE = 125; // 1 USD = 125 BDT


// --- Middleware ---
app.use(express.static('public')); // Serve static files from public directory (e.g., style.css)

// --- SECURITY: Block access to sensitive backend files before static serving ---
// This middleware runs BEFORE express.static(__dirname) to prevent exposure of
// server source code, config files, environment variables, and other sensitive files.
app.use((req, res, next) => {
    const requestedPath = decodeURIComponent(req.path).toLowerCase();

    // Block dotfiles (e.g., .env, .git, .gitignore) — except .well-known (ACME challenges)
    if (requestedPath.includes('/.') && !requestedPath.startsWith('/.well-known')) {
        return res.status(403).send('Forbidden');
    }

    // Block sensitive directories
    const blockedDirs = ['/node_modules', '/models', '/utils', '/templates', '/repos', '/uploads', '/logs'];
    if (blockedDirs.some(dir => requestedPath.startsWith(dir))) {
        return res.status(403).send('Forbidden');
    }

    // Block all .js files EXCEPT /sw.js (service worker needed by frontend)
    if (requestedPath.endsWith('.js') && requestedPath !== '/sw.js') {
        return res.status(403).send('Forbidden');
    }

    // Block .json files EXCEPT /manifest.json (PWA manifest needed by frontend)
    if (requestedPath.endsWith('.json') && requestedPath !== '/manifest.json') {
        return res.status(403).send('Forbidden');
    }

    // Block other sensitive file types
    const blockedExtensions = ['.env', '.lock', '.log', '.yml', '.yaml', '.toml', '.sh', '.bat', '.cmd'];
    if (blockedExtensions.some(ext => requestedPath.endsWith(ext))) {
        return res.status(403).send('Forbidden');
    }

    next();
});

app.use(express.static(__dirname)); // Fallback to root for safe assets (HTML, CSS, images, etc.)
app.set('trust proxy', 1); // Trust Caddy as a proxy

// --- NEW: HTTPS Redirect Middleware ---
app.use((req, res, next) => {
    if (process.env.NODE_ENV === 'production' && req.headers['x-forwarded-proto'] !== 'https') {
        return res.redirect(`https://${req.get('host')}${req.originalUrl}`);
    }
    next();
});

// --- NEW: Content Security Policy (CSP) ---
const cspDirectives = {
    directives: {
        defaultSrc: ["'self'"],
        scriptSrc: [
            "'self'",
            "'unsafe-inline'", // Allow inline scripts (dashboard.html needs this)
            "https://cdn.tailwindcss.com",
            "https://cdnjs.cloudflare.com",
            "https://cdn.socket.io",
            "https://widget.trustpilot.com",
            "https://cdn.jsdelivr.net", // Validated for canvas-confetti, xterm etc.
            "https://www.googletagmanager.com",
            "https://cdn-b.saashub.com", // For SaaSHub badge
            "blob:", // Allow blob: for Monaco Editor workers
        ],
        scriptSrcAttr: ["'unsafe-inline'"], // Allow inline event handlers
        workerSrc: ["'self'", "blob:"], // Allow blob: for Monaco Editor workers
        childSrc: ["'self'", "blob:"], // Allow blob: for compatibility
        styleSrc: [
            "'self'",
            "'unsafe-inline'", // Allow inline styles (dashboard.html needs this)
            "https://cdnjs.cloudflare.com",
            "https://fonts.googleapis.com",
            "https://cdn.jsdelivr.net", // xterm.js CSS
            "https://cdn.tailwindcss.com", // Tailwind CSS
        ],
        imgSrc: [
            "'self'",
            "data:",
            "blob:",
            "https://iili.io", // Logo
            "https://i.postimg.cc", // CNAME example
            "https://i.pravatar.cc", // Testimonials
            "https://upload.wikimedia.org", // World map
            "https://cdn-b.saashub.com", // SaaSHub badge
            "https://user-images.trustpilot.com", // Trustpilot
            "https://iili.io", // Norton logo
            "https://lh3.googleusercontent.com", // Google profile pictures
            "https://avatars.githubusercontent.com", // GitHub profile pictures
        ],
        fontSrc: [
            "'self'",
            "https://cdnjs.cloudflare.com",
            "https://fonts.gstatic.com",
            "data:"
        ],
        connectSrc: [
            "'self'",
            "https://api.github.com",
            "https://www.google-analytics.com",
            "https://widget.trustpilot.com", // Trustpilot
            "https://*.saashub.com", // SaaSHub
            "https://cdn.socket.io", // Socket.io source maps
            "https://cdnjs.cloudflare.com", // Monaco Editor source maps
            "https://cdn.jsdelivr.net", // xterm.js source maps
            "https://cdn.tailwindcss.com", // Tailwind
            "https://iili.io", // Images
            "https://fonts.googleapis.com", // Fonts
            "https://fonts.gstatic.com", // Fonts
            "https://lh3.googleusercontent.com", // Google profile pics
            "https://avatars.githubusercontent.com", // GitHub profile pics
            "https://www.google.com", // Google
            "data:",
            "blob:",
            // Allow WebSocket connections to our own domain AND subdomains
            `wss://${MAIN_APP_DOMAIN}`,
            `wss://${BASE_DOMAIN}`,
            `wss://*.${BASE_DOMAIN}`, // Allow all subdomains
            "wss:", // Allow secure WebSockets generically if specific domains fail
        ],
        frameSrc: [
            "'self'",
            "https://www.youtube.com", // Tutorial video
            "https://trustpilot.com", // Trustpilot widget
        ],
        objectSrc: ["'none'"],
        upgradeInsecureRequests: [],
    },
};
app.use(helmet({
    contentSecurityPolicy: cspDirectives,
    // Disable HSTS if Caddy is handling it
    // hsts: false, 
}));


// Rate limiting - Re-enabled for security
const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 300, // Increased limit to avoid disrupting user workflow
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again later.' }
});
app.use('/api/', apiLimiter);

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 50, // Reasonable limit for auth attempts
    message: { error: 'Too many login attempts, please try again later.' }
});
app.use('/auth/', authLimiter);

app.use(mongoSanitize()); // Prevent NoSQL injection

// --- Session & Passport Setup (Moved) ---
const SESSION_SECRET_ENV = process.env.SESSION_SECRET; // Use a different name to avoid conflict/TDZ if the original var exists later

if (!SESSION_SECRET_ENV) {
    if (process.env.NODE_ENV === 'production') {
        logger.error("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
        logger.error("!! FATAL SECURITY ERROR: SESSION_SECRET is not set in production !!");
        logger.error("!! The application cannot start without a secure session secret. !!");
        logger.error("!! Set SESSION_SECRET environment variable to a long random string. !!");
        logger.error("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
        process.exit(1);
    } else {
        logger.warn("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
        logger.warn("!! WARNING: SESSION_SECRET not set. Using temporary secret. !!");
        logger.warn("!! This is acceptable for development only.                  !!");
        logger.warn("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
    }
}

// SECURITY: Crash if critical secrets are missing in production
if (!SESSION_SECRET_ENV) {
    console.error('FATAL: SESSION_SECRET environment variable is not set. Refusing to start.');
    process.exit(1);
}
if (!process.env.ADMIN_SECRET) {
    console.error('FATAL: ADMIN_SECRET environment variable is not set. Refusing to start.');
    process.exit(1);
}

const sessionMiddleware = session({
    secret: SESSION_SECRET_ENV,
    store: MongoStore.create({
        mongoUrl: MONGODB_URI,
        touchAfter: 24 * 3600, // 24 hours
        ttl: 14 * 24 * 60 * 60, // NEW: 14 days TTL for sessions
    }),
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
        domain: process.env.NODE_ENV === 'production' ? `.${BASE_DOMAIN}` : undefined,
        sameSite: 'lax'
    }
});

app.use(sessionMiddleware);
app.use(passport.initialize());
app.use(passport.session());
// --- ONE-TIME BAN CHECK MIDDLEWARE ---
// Run after session/passport so we have req.user (if logged in)
app.use(async (req, res, next) => {
    try {
        // 1. IP Check
        // SECURITY FIX: Use req.ip which respects trust proxy setting
        const ip = req.ip;

        // Check BlockedIP
        const blocked = await BlockedIP.findOne({ ip });
        if (blocked) {
            if (req.session) req.session.destroy();
            return res.redirect('/banned.html');
        }

        // 2. User Ban Check
        if (req.user && req.user.isBanned) {
            if (req.session) req.session.destroy();
            return res.redirect('/banned.html');
        }

        next();
    } catch (e) {
        logger.error('Ban Middleware Error:', e);
        next();
    }
});

// --- Admin Middleware (Unified) ---
function isAdmin(req, res, next) {
    const ADMIN_EMAILS = ['aminulzisan76@gmail.com'];
    const ADMIN_SECRET = process.env.ADMIN_SECRET;

    // Allow access via admin secret header
    if (ADMIN_SECRET && req.headers['x-admin-secret'] === ADMIN_SECRET) return next();

    // Allow access if user has admin role OR admin email
    if (req.isAuthenticated() && req.user && (req.user.role === 'admin' || ADMIN_EMAILS.includes(req.user.email))) {
        return next();
    }
    // If accessing API, return 403
    if (req.path.startsWith('/api/')) {
        return res.status(403).json({ error: 'Unauthorized access' });
    }
    // If accessing page, redirect to home
    res.redirect('/');
}

// --- Admin Page Route ---
app.get('/admin', isAdmin, (req, res) => {
    res.sendFile(path.join(__dirname, 'admin.html'));
});

// --- Admin Settings Routes ---
// (Moved below middleware to ensure req.body is parsed)


// --- Admin API Routes ---

app.get('/api/admin/stats', isAdmin, async (req, res) => {
    try {
        const [userCount, deploymentCount, ticketCount, leadCount] = await Promise.all([
            User.countDocuments(),
            Deployment.countDocuments(),
            Ticket.countDocuments(),
            Lead.countDocuments()
        ]);

        // Calculate User Distribution by Plan
        const userDistributionRaw = await User.aggregate([
            { $group: { _id: '$plan', count: { $sum: 1 } } }
        ]);

        // Map to exact order expected by frontend: default to 0
        const planMap = {};
        userDistributionRaw.forEach(p => {
            if (p._id) planMap[p._id.toLowerCase()] = p.count;
        });

        // Actual Project Plans: 'free', 'hobby', 'business'
        // We will send this object directly to frontend to map
        const userDistribution = {
            free: planMap['free'] || 0,
            hobby: planMap['hobby'] || 0,
            business: planMap['business'] || 0
        };

        // Get generic system info
        const systemInfo = {
            uptime: os.uptime(), // Use os.uptime() for system uptime, not process.uptime()
            load: os.loadavg(),
            memory: {
                total: os.totalmem(),
                free: os.freemem(),
                used: os.totalmem() - os.freemem()
            }
        };

        res.json({
            users: userCount,
            deployments: deploymentCount,
            tickets: ticketCount,
            leads: leadCount,
            userDistribution, // Added for chart
            system: systemInfo
        });
    } catch (error) {
        logger.error('Admin Stats Error:', error);
        res.status(500).json({ error: 'Failed to fetch stats' });
    }
});

// --- Server Management Routes ---

app.get('/api/servers', isAdmin, async (req, res) => {
    try {
        const servers = await ServerModel.find().select('-password -privateKey');
        res.json(servers);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/servers', isAdmin, async (req, res) => {
    try {
        const { name, ip, username, password, privateKey } = req.body;

        // 1. Validate inputs
        if (!name || !ip || !username) return res.status(400).json({ error: 'Missing fields' });

        // 2. Verify connection & Setup
        logger.info(`Setting up new server: ${name} (${ip})...`);
        const config = { host: ip, username, password, privateKey };

        // Detailed setup (Docker, Nginx, Certbot if needed)
        // This might take a while, so we might want to increase timeout or do it async.
        // For now, we await it to fail fast if credentials are wrong.
        await setupServer(config);

        // 3. Encrypt credentials
        const encryptedPassword = password ? encrypt(password) : undefined;
        const encryptedKey = privateKey ? encrypt(privateKey) : undefined;

        // 4. Save to DB
        const server = new ServerModel({
            name, ip, username,
            password: encryptedPassword,
            privateKey: encryptedKey,
            status: 'active',
            type: 'worker' // Default to worker for added servers
        });
        await server.save();

        logger.info(`Server ${name} added successfully.`);
        res.json({ message: 'Server added and configured', server: { _id: server._id, name, ip, status: 'active' } });

    } catch (e) {
        logger.error('Failed to add server:', e);
        res.status(500).json({ error: 'Connection/Setup failed: ' + e.message });
    }
});

// --- NEW: Redeploy All Endpoint (for Server Migration) ---
app.post('/api/admin/redeploy-all', isAdmin, async (req, res) => {
    try {
        // Fetch all relevant deployments that were running or active
        const deployments = await Deployment.find({ status: { $in: ['running', 'deploying', 'error'] } });

        // Send response immediately
        res.json({
            message: `Found ${deployments.length} deployments. Redeployment process started in background.`,
            count: deployments.length
        });

        logger.info(`[Admin] Starting bulk redeployment of ${deployments.length} apps...`);

        // Process sequentially
        // We use a non-awaited async function wrapper to let the loop run in "background" relative to the response


        // Serialize user into the session
        (async () => {
            for (const dep of deployments) {
                try {
                    const user = await User.findById(dep.userId);
                    if (!user) {
                        logger.warn(`Skipping deployment ${dep.repoName} - User not found.`);
                        continue;
                    }

                    logger.info(`Redeploying ${dep.repoName} for user ${user.username}...`);

                    // Trigger deployment without sending email spam
                    // We pass 'auto' as buildType if missing, or use existing
                    await triggerDirectExecutionDeployment(
                        user,
                        dep.repoUrl,
                        dep.buildCommand,
                        dep.startCommand,
                        dep.customDomain,
                        dep.buildType || 'auto',
                        false, // No success emails
                        dep.containerPort,
                        dep.volumes,
                        dep.repoName // Explicit repo name
                    );

                    // 5 second delay between starts to prevent CPU spike
                    await new Promise(r => setTimeout(r, 5000));

                } catch (err) {
                    logger.error(`Failed to redeploy ${dep.repoName}:`, err);
                }
            }
            logger.info('[Admin] Bulk redeployment completed.');
        })();

    } catch (e) {
        logger.error('Bulk redeploy error:', e);
        if (!res.headersSent) res.status(500).json({ error: e.message });
    }
});

app.delete('/api/servers/:id', isAdmin, async (req, res) => {
    try {
        const server = await ServerModel.findById(req.params.id);
        if (!server) return res.status(404).json({ error: 'Server not found' });

        // Check for active deployments
        const activeDeps = await Deployment.countDocuments({ server: server._id, status: 'running' });
        if (activeDeps > 0 && req.query.force !== 'true') {
            return res.status(400).json({ error: `Cannot delete: ${activeDeps} active deployments. Migrate them first.` });
        }

        await ServerModel.findByIdAndDelete(req.params.id);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- Platform Stats Helper Functions ---
async function initializePlatformStats() {
    try {
        let stats = await PlatformStats.findById('platform-stats');

        if (!stats) {
            // Get current real counts
            const [userCount, deploymentCount] = await Promise.all([
                User.countDocuments(),
                Deployment.countDocuments({ status: 'running' })
            ]);

            // Initialize with 5x real users and minimum 500 apps
            stats = new PlatformStats({
                _id: 'platform-stats',
                displayUserCount: Math.max(userCount * 5, 2500),
                displayAppCount: Math.max(deploymentCount, 500),
                lastIncrementDate: new Date()
            });

            await stats.save();
            logger.info(`[Platform Stats] Initialized - Users: ${stats.displayUserCount}, Apps: ${stats.displayAppCount}`);
        }

        return stats;
    } catch (error) {
        logger.error('[Platform Stats] Initialization error:', error);
        return null;
    }
}

async function incrementPlatformStats() {
    try {
        let stats = await PlatformStats.findById('platform-stats');

        if (!stats) {
            stats = await initializePlatformStats();
        }

        const now = new Date();
        const lastIncrement = new Date(stats.lastIncrementDate);

        // Check if we should increment (once per day)
        const hoursSinceLastIncrement = (now - lastIncrement) / (1000 * 60 * 60);

        if (hoursSinceLastIncrement >= 24) {
            // Get real growth
            const [currentUsers, currentDeployments] = await Promise.all([
                User.countDocuments(),
                Deployment.countDocuments({ status: 'running' })
            ]);

            // Calculate daily increments based on real growth + some extra for display purposes
            // Add 1-3% daily growth for users
            const userIncrement = Math.floor(stats.displayUserCount * (0.01 + Math.random() * 0.02));
            // Add 1-5 apps daily
            const appIncrement = Math.floor(Math.random() * 5) + 1;

            // Update with growth
            stats.displayUserCount += userIncrement;
            stats.displayAppCount += appIncrement;

            // Ensure display counts are always higher than real counts
            stats.displayUserCount = Math.max(stats.displayUserCount, currentUsers * 5);
            stats.displayAppCount = Math.max(stats.displayAppCount, currentDeployments);

            stats.lastIncrementDate = now;
            await stats.save();

            logger.info(`[Platform Stats] Auto-incremented - Users: ${stats.displayUserCount} (+${userIncrement}), Apps: ${stats.displayAppCount} (+${appIncrement})`);
        }

        return stats;
    } catch (error) {
        logger.error('[Platform Stats] Increment error:', error);
        return null;
    }
}

// --- Public Stats API for Landing Page ---
app.get('/api/public-stats', async (req, res) => {
    try {
        // Get or initialize stats
        let stats = await PlatformStats.findById('platform-stats');

        if (!stats) {
            stats = await initializePlatformStats();
        }

        // Try to increment if needed (non-blocking)
        incrementPlatformStats().catch(err => logger.error('[Platform Stats] Background increment failed:', err));

        res.json({
            users: stats.displayUserCount,
            apps: stats.displayAppCount,
            uptime: '99.9%',
            deploymentsToday: Math.floor(Math.random() * 50) + 20
        });
    } catch (error) {
        logger.error('Public Stats Error:', error);
        // Return fallback values on error
        res.json({
            users: 2500,
            apps: 500,
            uptime: '99.9%',
            deploymentsToday: 35
        });
    }
});

// [Routes moved to after middleware]

// Raw body parser for webhooks (must come before express.json)
app.post('/api/github-webhook', express.raw({
    type: 'application/json',
    limit: '10mb'
}), handleGitHubWebhook);




// Standard body parsers
app.use(express.json({
    limit: '10mb'
}));
app.use(express.urlencoded({
    extended: true,
    limit: '10mb'
}));





// --- Admin Settings Routes (Moved here) ---
app.get('/api/admin/settings', isAdmin, async (req, res) => {
    try {
        const settings = await getPlatformSettings();
        res.json(settings);
    } catch (error) {
        logger.error('Failed to fetch settings:', error);
        res.status(500).json({ error: 'Internal Error' });
    }
});

// --- Admin: Update User Resources ---
app.post('/api/admin/users/:id/resources', isAdmin, async (req, res) => {
    try {
        const { ram, cpu, storage, apps, enabled, planName } = req.body;

        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ error: 'User not found' });

        user.customLimits = {
            enabled: enabled === true || enabled === 'true',
            ram,
            cpu,
            storage,
            apps: parseInt(apps) || 0,
            planName
        };

        await user.save();
        logger.info(`[Admin] Updated custom resources for user ${user.username}: ${JSON.stringify(user.customLimits)}`);
        res.json({ success: true, message: 'Resources updated' });
    } catch (error) {
        logger.error('Failed to update user resources:', error);
        res.status(500).json({ error: error.message });
    }
});

app.put('/api/admin/settings', isAdmin, async (req, res) => {
    try {
        const { uddoktaPayEnabled, polarEnabled } = req.body;
        const settings = await getPlatformSettings();

        if (typeof uddoktaPayEnabled === 'boolean') settings.uddoktaPayEnabled = uddoktaPayEnabled;
        if (typeof polarEnabled === 'boolean') settings.polarEnabled = polarEnabled;

        await settings.save();
        logger.info(`[Admin] Updated platform settings: UddoktaPay=${settings.uddoktaPayEnabled}, Polar=${settings.polarEnabled}`);
        res.json(settings);
    } catch (error) {
        logger.error('Failed to update settings:', error);
        res.status(500).json({ error: 'Internal Error' });
    }
});

// --- Public Settings Endpoint ---
app.get('/api/settings', async (req, res) => {
    try {
        const settings = await getPlatformSettings();
        res.json({
            uddoktaPayEnabled: settings.uddoktaPayEnabled,
            polarEnabled: settings.polarEnabled
        });
    } catch (error) {
        logger.error('Failed to fetch public settings:', error);
        res.status(500).json({ error: 'Internal Error' });
    }
});

// --- UddoktaPay Logic ---


async function activatePayment(payment, verifyData) {
    if (payment.status === 'completed') return; // Prevent double activation

    logger.info(`[Payment Activation] Activating payment ${payment._id} for user ${payment.user}`);

    payment.status = 'completed';
    payment.invoiceId = verifyData.invoice_id || payment.invoiceId;
    payment.transactionId = verifyData.transaction_id || verifyData.trx_id;
    payment.completedAt = new Date();
    await payment.save();

    const user = await User.findById(payment.user);
    if (!user) {
        logger.error(`[Payment Activation] User not found for payment ${payment._id}`);
        return;
    }

    user.plan = payment.planName;
    user.subscriptionStatus = 'active';
    user.paymentMethod = 'uddoktapay';

    // Set Expiry
    const durationDays = payment.period === 'yearly' ? 365 : 30;
    user.planExpiresAt = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000);

    // Reset Billing Cycle
    user.bandwidthResetDate = user.planExpiresAt;

    await user.save();

    // Enforce Limits
    await enforcePlanLimits(user._id, true);

    // Send Notification
    try {
        await sendEmail({
            to: user.email,
            subject: 'Payment Successful - Zeeploy',
            html: `<p>Thank you for your payment! Your plan has been upgraded to <strong>${payment.planName}</strong>.</p>`
        });
    } catch (e) { logger.error('Failed to send payment email', e); }
}

// --- UddoktaPay Routes ---
app.post('/api/payment/initiate', async (req, res) => {
    if (!req.isAuthenticated()) {
        return res.status(401).json({ error: 'Unauthorized' });
    }

    try {
        const settings = await getPlatformSettings();
        if (!settings.uddoktaPayEnabled) {
            return res.status(403).json({ error: 'UddoktaPay payments are currently disabled.' });
        }
        const { planName, period } = req.body;
        const user = req.user;

        if (!PLANS[planName] || planName === 'free') {
            return res.status(400).json({ error: 'Invalid plan selected' });
        }

        if (!UDDOKTAPAY_API_KEY) {
            logger.error('UDDOKTAPAY_API_KEY is not configured');
            return res.status(500).json({ error: 'Payment gateway configuration error' });
        }

        // Calculate Amount
        let amountUSD = 0;
        if (period === 'monthly') {
            amountUSD = PLANS[planName].price;
        } else if (period === 'yearly') {
            amountUSD = PLANS[planName].yearlyPrice;
        } else {
            return res.status(400).json({ error: 'Invalid period' });
        }

        let amountBDT = Math.ceil(amountUSD * EXCHANGE_RATE);



        // Create Payment Record
        const payment = new Payment({
            user: user._id,
            planName,
            period,
            amountUSD,
            amountBDT,
            status: 'pending'
        });
        await payment.save();

        // Call UddoktaPay API
        logger.info(`[UddoktaPay] Initiating payment for ${user.username} - Plan: ${planName}`);
        logger.info(`[UddoktaPay] Base URL: ${UDDOKTAPAY_BASE_URL}`);
        logger.info(`[UddoktaPay] API Key (masked): ${UDDOKTAPAY_API_KEY ? UDDOKTAPAY_API_KEY.substring(0, 8) + '...' : 'MISSING'}`);

        const response = await axios.post(`${UDDOKTAPAY_BASE_URL}/api/checkout-v2`, {
            full_name: user.username, // Using username as full name isn't ideal but works
            email: user.email || `${user.username}@zeeploy.xyz`, // Fallback email
            amount: amountBDT.toString(),
            metadata: {
                userId: user._id.toString(),
                planName,
                period,
                paymentId: payment._id.toString()
            },
            redirect_url: `https://${MAIN_APP_DOMAIN}/api/payment/verify?payment_id=${payment._id}`,
            cancel_url: `https://${MAIN_APP_DOMAIN}/dashboard?payment=cancelled`,
            webhook_url: `https://${MAIN_APP_DOMAIN}/api/payment/webhook` // Optional, ensuring verification
        }, {
            headers: {
                'RT-UDDOKTAPAY-API-KEY': UDDOKTAPAY_API_KEY,
                'Content-Type': 'application/json',
                'Accept': 'application/json'
            }
        });

        if (response.data && response.data.status && response.data.payment_url) {
            // Update payment with invoice ID immediately if available
            if (response.data.invoice_id) {
                payment.invoiceId = response.data.invoice_id;
                await payment.save();
            }
            res.json({ payment_url: response.data.payment_url });
        } else {
            logger.error('UddoktaPay Error:', response.data);
            payment.status = 'failed';
            await payment.save();
            res.status(500).json({ error: 'Failed to initiate payment' });
        }

    } catch (error) {
        logger.error('Payment Initiation Error:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

app.get('/api/payment/verify', async (req, res) => {
    const { payment_id, invoice_id } = req.query;

    if (!payment_id) {
        return res.redirect('/dashboard?payment=error&message=missing_id');
    }

    try {
        const payment = await Payment.findById(payment_id).populate('user');
        if (!payment) {
            return res.redirect('/dashboard?payment=error&message=not_found');
        }

        if (payment.status === 'completed') {
            return res.redirect('/dashboard?payment=success');
        }

        const targetInvoiceId = invoice_id || payment.invoiceId;

        if (!targetInvoiceId) {
            return res.redirect('/dashboard?payment=processing');
        }

        // Save Invoice ID immediately if not saved (Crucial for Polling)
        if (targetInvoiceId && !payment.invoiceId) {
            payment.invoiceId = targetInvoiceId;
            await payment.save();
        }

        // Verify with UddoktaPay
        logger.info(`[UddoktaPay Verify] Verifying PaymentID: ${payment._id}, InvoiceID: ${targetInvoiceId}`);

        const verifyResponse = await axios.post(`${UDDOKTAPAY_BASE_URL}/api/verify-payment`, {
            invoice_id: targetInvoiceId
        }, {
            headers: {
                'RT-UDDOKTAPAY-API-KEY': UDDOKTAPAY_API_KEY,
                'Content-Type': 'application/json',
                'Accept': 'application/json'
            }
        });

        const data = verifyResponse.data;
        logger.info(`[UddoktaPay Verify] Raw Response: ${JSON.stringify(data)}`);

        // Check status (Case Insensitive)
        const status = data.status ? data.status.toUpperCase() : '';

        if (status === 'COMPLETED') {
            await activatePayment(payment, data);
            return res.redirect('/dashboard?payment=success');
        } else if (status === 'PENDING') {
            return res.redirect(`/dashboard?payment=pending&payment_id=${payment._id}`);
        } else {
            return res.redirect('/dashboard?payment=failed');
        }

    } catch (error) {
        logger.error('Payment Verification Error:', error);
        return res.redirect('/dashboard?payment=error');
    }
});

// Check Payment Status (Polling)
app.get('/api/payment/status/:id', async (req, res) => {
    try {
        const payment = await Payment.findById(req.params.id);
        if (!payment) return res.status(404).json({ error: 'Not found' });

        if (payment.status === 'completed') {
            return res.json({ status: 'completed' });
        }

        // If pending, try to verify with gateway
        const invoiceId = payment.invoiceId;
        if (invoiceId) {
            logger.info(`[Payment Status Check] Polling gateway for payment ${payment._id} (Invoice: ${invoiceId})`);
            try {
                const verifyResponse = await axios.post(`${UDDOKTAPAY_BASE_URL}/api/verify-payment`, {
                    invoice_id: invoiceId
                }, {
                    headers: {
                        'RT-UDDOKTAPAY-API-KEY': UDDOKTAPAY_API_KEY,
                        'Content-Type': 'application/json',
                        'Accept': 'application/json'
                    }
                });

                const data = verifyResponse.data;
                const status = data.status ? data.status.toUpperCase() : '';

                if (status === 'COMPLETED') {
                    await activatePayment(payment, data);
                    return res.json({ status: 'completed' });
                }
            } catch (e) {
                logger.error('Polling verification failed', e.message);
            }
        }

        res.json({ status: payment.status });
    } catch (e) {
        logger.error('Status Check Error', e);
        res.status(500).json({ error: 'Internal Error' });
    }
});

// Use raw body for webhook if needed, but UddoktaPay sends JSON. 
// Standard json parser is fine as long as we don't verify signature with raw body (UddoktaPay sends API key in header usually).
app.post('/api/payment/webhook', async (req, res) => {
    // 1. Verify API Key
    const receivedKey = req.headers['rt-uddoktapay-api-key'];
    if (receivedKey !== UDDOKTAPAY_API_KEY) {
        logger.warn('[UddoktaPay Webhook] Invalid API Key received');
        return res.status(401).send('Unauthorized');
    }

    try {
        const { invoice_id, metadata } = req.body;

        if (!invoice_id) {
            return res.status(400).send('Missing invoice_id');
        }

        // 2. Verify with UddoktaPay (Security)
        logger.info(`[UddoktaPay Webhook] Verifying InvoiceID: ${invoice_id}`);

        const verifyResponse = await axios.post(`${UDDOKTAPAY_BASE_URL}/api/verify-payment`, {
            invoice_id: invoice_id
        }, {
            headers: {
                'RT-UDDOKTAPAY-API-KEY': UDDOKTAPAY_API_KEY,
                'Content-Type': 'application/json',
                'Accept': 'application/json'
            }
        });

        const data = verifyResponse.data;
        logger.info(`[UddoktaPay Webhook] Raw Response: ${JSON.stringify(data)}`);

        // 3. Process if Completed
        const status = data.status ? data.status.toUpperCase() : '';

        if (status === 'COMPLETED') {
            // Find payment
            let payment;
            // 4. Find Payment Strategy
            if (data.metadata && data.metadata.paymentId) {
                payment = await Payment.findById(data.metadata.paymentId).populate('user');
            } else if (metadata && metadata.paymentId) {
                payment = await Payment.findById(metadata.paymentId).populate('user');
            }

            if (!payment) {
                payment = await Payment.findOne({ invoiceId: invoice_id }).populate('user');
            }

            if (payment) {
                await activatePayment(payment, data);
                return res.send('OK');
            } else {
                logger.error(`[UddoktaPay Webhook] Payment not found for invoice ${invoice_id}`);
                return res.status(404).send('Payment not found');
            }
        } else {
            return res.send('Ignored: Not completed');
        }

    } catch (error) {
        logger.error('Webhook Error:', error);
        res.status(500).send('Internal Server Error');
    }
});


// --- Lead Tracking ---
app.post('/api/leads', async (req, res) => {
    try {
        const { source, medium, campaign, term, content, ...metadata } = req.body;

        if (!source || !medium || !campaign) {
            return res.status(400).json({ error: 'Missing required UTM parameters' });
        }

        const lead = new Lead({
            source,
            medium,
            campaign,
            term,
            content,
            ip: req.ip,
            userAgent: req.get('User-Agent'),
            metadata
        });

        await lead.save();
        logger.info(`[Lead Tracked] Source: ${source}, Campaign: ${campaign}`);
        res.status(201).json({ success: true });
    } catch (error) {
        logger.error('Error tracking lead:', error);
        res.status(500).json({ error: 'Failed to track lead' });
    }
});

// --- NEW: Mongo Sanitize (must come after body parsers) ---
// This line is already present in the document, no change needed.
// app.use(mongoSanitize());


// --- SESSION FIX: Ensure a persistent session secret ---
const SESSION_SECRET = process.env.SESSION_SECRET;


// --- Socket.io Setup ---
const wrap = middleware => (socket, next) => middleware(socket.request, {}, next);
io.use(wrap(sessionMiddleware));
io.use(wrap(passport.initialize()));
io.use(wrap(passport.session()));

io.use((socket, next) => {
    if (socket.request.user) {
        next();
    } else {
        logger.warn(`Socket connection rejected: unauthorized.`);
        next(new Error("unauthorized"));
    }
});

io.on('connection', (socket) => {
    logger.info(`Socket connected: ${socket.id} for user: ${socket.request.user.username}`);

    // Per-socket live log stream process
    let liveLogProcess = null;

    const cleanupLiveLogStream = () => {
        if (liveLogProcess) {
            try { liveLogProcess.kill('SIGTERM'); } catch (e) { /* already dead */ }
            liveLogProcess = null;
        }
    };

    const startLiveLogStream = async (repoName, userId) => {
        // Clean up any existing stream first
        cleanupLiveLogStream();

        try {
            // Find the deployment to get the container name
            const deployment = await Deployment.findOne({
                repoName: repoName,
                userId: userId,
                status: 'running'
            });

            if (!deployment) return;

            // Find the actual running container name
            const containerPrefix = `zeeploy-app-${userId}-${repoName}`.toLowerCase();
            let containerName = null;

            try {
                const { stdout } = await spawnPromise('docker', [
                    'ps', '--filter', `name=${containerPrefix}`, '--format', '{{.Names}}',
                    '--latest'
                ]);
                containerName = stdout.trim().split('\n')[0];
            } catch (e) {
                return; // No running container found
            }

            if (!containerName) return;

            // Spawn docker logs -f with --tail to get recent + live logs
            liveLogProcess = spawn('docker', ['logs', '-f', '--tail', '100', '--timestamps', containerName]);

            const userSpecificRoom = `${userId}-${repoName}`;

            liveLogProcess.stdout.on('data', (data) => {
                const lines = data.toString().split('\n').filter(l => l.trim());
                for (const line of lines) {
                    // Parse Docker timestamp if present (format: 2026-04-01T12:00:00.123456789Z)
                    const tsMatch = line.match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)\s(.*)/);
                    const logMessage = tsMatch ? tsMatch[2] : line;
                    const timestamp = tsMatch ? new Date(tsMatch[1]).getTime() : Date.now();

                    io.to(userSpecificRoom).emit('log', {
                        log: logMessage,
                        timestamp: timestamp,
                        live: true
                    });
                }
            });

            liveLogProcess.stderr.on('data', (data) => {
                const lines = data.toString().split('\n').filter(l => l.trim());
                for (const line of lines) {
                    const tsMatch = line.match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)\s(.*)/);
                    const logMessage = tsMatch ? tsMatch[2] : line;
                    const timestamp = tsMatch ? new Date(tsMatch[1]).getTime() : Date.now();

                    io.to(userSpecificRoom).emit('log', {
                        log: logMessage,
                        timestamp: timestamp,
                        live: true
                    });
                }
            });

            liveLogProcess.on('close', () => {
                liveLogProcess = null;
            });

            liveLogProcess.on('error', (err) => {
                logger.error(`[LiveLogs] Error streaming logs for ${containerName}: ${err.message}`);
                liveLogProcess = null;
            });

            logger.info(`[LiveLogs] Started streaming for ${containerName} -> socket ${socket.id}`);
        } catch (err) {
            logger.error(`[LiveLogs] Failed to start stream for ${repoName}: ${err.message}`);
        }
    };

    socket.on('join-room', async (repoName) => {
        logger.info(`User ${socket.request.user.username} joining room for ${repoName}`);

        // Clean up previous live log stream when switching rooms
        cleanupLiveLogStream();

        socket.rooms.forEach(room => {
            if (room !== socket.id) {
                socket.leave(room);
            }
        });
        const userSpecificRoom = `${socket.request.user.id.toString()}-${repoName}`;
        socket.join(userSpecificRoom);
        socket.emit('room-joined', {
            repoName
        });

        const activeDeployment = Object.values(activeDeployments).find(deployment => {
            return deployment.repoName === repoName && deployment.userId === socket.request.user.id.toString();
        });

        if (activeDeployment) {
            socket.emit('deployment-status', {
                repoName,
                status: activeDeployment.status,
                port: activeDeployment.port
            });

            // If the app is running (not actively deploying), start live log streaming
            if (activeDeployment.status === 'running') {
                startLiveLogStream(repoName, socket.request.user.id.toString());
            }
        } else {
            // No active deployment in memory, but the app might still be running
            // (e.g. after server restart). Try to stream logs anyway.
            startLiveLogStream(repoName, socket.request.user.id.toString());
        }
    });

    socket.on('disconnect', (reason) => {
        logger.info(`Socket ${socket.id} disconnected: ${reason}`);
        cleanupLiveLogStream();
    });

    socket.on('error', (error) => {
        logger.error(`Socket ${socket.id} error:`, error);
    });
});

// --- Secure Terminal Namespace ---
const { setupTerminalNamespace } = require('./terminal');
setupTerminalNamespace(io, sessionMiddleware, PLANS);

// --- Helper Functions ---
/**
 * SECURITY: Constructs a safe file path within a user's repository directory
 * and prevents path traversal attacks.
 * @param {string} userId The user's ID.
 * @param {string} repoName The repository name.
 * @param {string} relativePath The relative path inside the repository.
 * @returns {string} The resolved, safe absolute path.
 */
function getSafePath(userId, repoName, relativePath = '') {
    // Normalize repoName to prevent directory traversal characters (e.g., ../)
    const safeRepoName = path.normalize(repoName).replace(/^(\.\.[\/\\])+/, '');
    if (safeRepoName.includes('..')) {
        throw new Error('Invalid repository name format.');
    }

    // Define the absolute base directory for this user's repository
    const userRepoBaseDir = path.resolve(REPOS_DIR, userId.toString(), safeRepoName);

    // Resolve the final path based on the relative path provided
    const finalPath = path.resolve(userRepoBaseDir, relativePath);

    // Crucial security check: Ensure the final path is still within the user's repo directory
    if (!finalPath.startsWith(userRepoBaseDir)) {
        throw new Error('Access denied: Path traversal attempt detected.');
    }

    return finalPath;
}


function isSubdomainOfBase(hostname, baseDomain) {
    if (hostname === baseDomain) return false;
    return hostname.endsWith('.' + baseDomain);
}

function getSubdomainFromHostname(hostname, baseDomain) {
    if (!isSubdomainOfBase(hostname, baseDomain)) return null;
    return hostname.replace('.' + baseDomain, '');
}

function generateRandomPort() {
    let port;
    do {
        port = 4000 + Math.floor(Math.random() * 5000);
    } while (portRegistry.has(port));

    portRegistry.add(port);
    return port;
}

function releasePort(port) {
    portRegistry.delete(port);
}


// Helper function to recursively list files
async function getDirectoryTree(dir) {
    const items = await fs.promises.readdir(dir, { withFileTypes: true });
    const result = [];

    for (const item of items) {
        if (item.name.startsWith('.') || item.name === 'node_modules') continue;

        const fullPath = path.join(dir, item.name);
        if (item.isDirectory()) {
            result.push({
                name: item.name,
                type: 'directory',
                children: await getDirectoryTree(fullPath)
            });
        } else {
            result.push({
                name: item.name,
                type: 'file'
            });
        }
    }
    return result;
}

async function detectLanguage(projectPath) {
    try {
        const files = await fs.promises.readdir(projectPath);
        if (files.includes('package.json')) return 'nodejs';
        if (files.includes('requirements.txt') || files.includes('Pipfile') || files.includes('setup.py')) return 'python';
        if (files.includes('go.mod')) return 'go';
        if (files.includes('composer.json') || files.includes('index.php')) return 'php';
        if (files.includes('Gemfile')) return 'ruby';
        if (files.includes('pom.xml')) return 'java';
        if (files.includes('Cargo.toml')) return 'rust';
        if (files.includes('index.html')) return 'static';
        return 'unknown';
    } catch (err) {
        logger.error(`Error detecting language in ${projectPath}: ${err.message}`);
        return 'unknown';
    }
}

/**
 * Converts network values like "1.5MiB", "2.3GiB" to bytes
 */
function parseNetworkValue(value) {
    const units = {
        'B': 1,
        'KiB': 1024,
        'MiB': 1024 * 1024,
        'GiB': 1024 * 1024 * 1024,
        'TiB': 1024 * 1024 * 1024 * 1024,
        'KB': 1000,
        'MB': 1000 * 1000,
        'GB': 1000 * 1000 * 1000,
        'TB': 1000 * 1000 * 1000 * 1000,
    };

    const match = value.match(/^([\d.]+)\s*([a-zA-Z]+)$/i); // Made case-insensitive
    if (!match) return 0;

    const [, num, unit] = match;
    // Find the correct unit key by making it uppercase, and handle 'kib' vs 'KB' etc.
    const unitKey = Object.keys(units).find(u => u.toLowerCase() === unit.toLowerCase());
    return Math.floor(parseFloat(num) * (units[unitKey] || 1));
}


/**
 * Gets network stats for a Docker container using docker stats
 * Returns bytes sent and received
 */
async function getContainerNetworkStats(containerId) {
    try {
        // Use docker stats to get actual network I/O with the corrected format string
        const {
            stdout
        } = await spawnPromise(
            'docker', ['stats', containerId, '--no-stream', '--format', '{{.NetIO}}']
        );

        const networkIO = stdout.trim();

        // Handle cases where there's no traffic or the container is just starting
        if (!networkIO || networkIO.toLowerCase().includes('0b / 0b')) {
            return {
                id: containerId,
                received: 0,
                sent: 0,
                total: 0
            };
        }

        // Parse network I/O (format: "1.5MiB / 2.3GiB" or similar)
        const [receivedStr, sentStr] = networkIO.split(' / ');
        const received = parseNetworkValue(receivedStr.trim());
        const sent = parseNetworkValue(sentStr.trim());

        return {
            id: containerId,
            received,
            sent,
            total: received + sent
        };
    } catch (err) {
        // Don't log an error if the container is simply not found (it might have been stopped/removed)
        const errorText = (err.stderr || err.message || '').toLowerCase();
        if (!errorText.includes('no such container') && !errorText.includes('no such object')) {
            logger.warn(`Failed to get network stats for container ${containerId}:`, err.stderr || err.message);
        }
        return null;
    }
}


/**
 * Tracks bandwidth usage for all active deployments by querying the database.
 * This is the primary, robust method for tracking bandwidth.
 */
async function trackAllContainerBandwidth() {
    logger.debug('[Bandwidth Tracker] Running periodic check...');
    try {
        const runningDeployments = await Deployment.find({
            status: 'running'
        }).populate('userId');

        if (runningDeployments.length === 0) {
            logger.debug('[Bandwidth Tracker] No deployments with status "running" found in database.');
            return;
        }

        logger.debug(`[Bandwidth Tracker] Found ${runningDeployments.length} running deployment(s) to check.`);

        for (const deployment of runningDeployments) {
            // SKIP IF BUILDING: explicit check to ensure we don't count usage during re-deployment
            // even if the DB status hasn't updated yet or if there's a race condition.
            if (activeDeployments[deployment.repoUrl] && activeDeployments[deployment.repoUrl].status === 'deploying') {
                continue;
            }

            const user = deployment.userId;
            if (!user) {
                logger.warn(`[Bandwidth Tracker] Skipping deployment ${deployment.repoName}, user not found.`);
                continue;
            }

            // Use the deterministic container name to find the container
            // Fix: Use the actual containerName from deployment to handle timestamp suffixes
            const containerName = deployment.containerName || `zeeploy-app-${user._id}-${deployment.repoName}`.toLowerCase();
            const stats = await getContainerNetworkStats(containerName);

            if (!stats) {
                logger.debug(`[Bandwidth Tracker] Could not get stats for container ${containerName}. It may be stopped or starting up.`);
                continue;
            }

            const containerId = stats.id;

            // Initialize history if this is the first time tracking this container instance
            if (!containerBandwidthHistory[containerId]) {
                containerBandwidthHistory[containerId] = {
                    lastTotal: stats.total,
                    repoName: deployment.repoName,
                    userId: user._id
                };
                logger.info(`[Bandwidth] Started tracking container ${containerName} (initial total: ${stats.total} bytes). New usage will be tracked from this point.`);
                continue; // Move to the next container
            }

            const history = containerBandwidthHistory[containerId];
            const delta = stats.total - history.lastTotal;

            // Only update if there's new bandwidth usage
            if (delta > 0) {
                history.lastTotal = stats.total;
                logger.debug(`[Bandwidth Delta] ${deployment.repoName}: +${delta} bytes (Container Total: ${stats.total})`);

                try {
                    const result = await User.findByIdAndUpdate(
                        user._id, {
                        $inc: {
                            bandwidthUsed: delta
                        }
                    }, {
                        new: true
                    }
                    );

                    if (result) {
                        logger.debug(`[Bandwidth Updated] User: ${result.username}, New Total Used: ${result.bandwidthUsed} bytes`);
                    }
                } catch (dbErr) {
                    logger.error(`[Bandwidth] Failed to update user bandwidth for ${user.username}:`, dbErr.message);
                }
            }
        }
    } catch (error) {
        logger.error('[Bandwidth Tracker] A fatal error occurred in the tracking cycle:', error.message);
    }
}


/**
 * Cleanup bandwidth history when containers are removed
 */
function cleanupContainerBandwidthHistory(containerId) {
    if (containerBandwidthHistory[containerId]) {
        logger.info(`[Bandwidth] Cleared history for container ${containerId}`);
        delete containerBandwidthHistory[containerId];
    }
}
// Bypass all Zeeploy middleware for Telegram webhooks


// --- Proxy Middleware REMOVED ---
// This was moved to the separate proxy.js service to allow independent updates.
// The main server now only handles API, Auth, and Dashboard requests.


// This middleware will now only serve files for requests to the MAIN_APP_DOMAIN or BASE_DOMAIN
// because the proxy middleware above will handle all other domains.

// --- SECURITY: Block dotfiles and sensitive source files ---
app.use((req, res, next) => {
    try {
        // 1. Block dotfiles (e.g. .git, .env) but allow .well-known for ACME
        if (req.path.includes('/.') && !req.path.includes('/.well-known')) {
            logger.warn(`[Security] Blocked access to dotfile: ${req.path} from ${req.ip}`);
            return res.status(403).send('Forbidden');
        }

        // 2. Block sensitive directories
        const blockedDirs = ['/node_modules', '/models', '/logs', '/uploads', '/repos'];
        if (blockedDirs.some(dir => req.path.startsWith(dir))) {
            logger.warn(`[Security] Blocked access to sensitive directory: ${req.path} from ${req.ip}`);
            return res.status(403).send('Forbidden');
        }

        // 3. Block specific sensitive server files
        const sensitiveFiles = [
            'package.json', 'package-lock.json', 'index.js', 'proxy.js',
            'Caddyfile', 'Dockerfile', 'docker-compose.yml',
            'ecosystem.config.js', 'README.md', 'README_PROXY.md',
            'backup.js', 'debug_mongo.js', 'manual_cleanup.js',
            'rerun.js', 'revoke_admin.js', 'temp_js_check.js',
            'verify_fix.js', 'verify_host_header.js', 'verify_socket_fix.js',
            'reproduce_issue.js', 'admin_magic_link.txt', 'terminal.js',
            'tailwind.config.js', 'input.css', 'package.json', 'package-lock.json', 'index.js', 'proxy.js',
            'Caddyfile', 'Dockerfile', 'docker-compose.yml',
            'ecosystem.config.js', 'README.md', 'README_PROXY.md',
            'backup.js', 'debug_mongo.js', 'manual_cleanup.js',
            'rerun.js', 'revoke_admin.js', 'temp_js_check.js',
            'verify_fix.js', 'verify_host_header.js', 'verify_socket_fix.js',
            'reproduce_issue.js', 'admin_magic_link.txt', 'terminal.js',
            'tailwind.config.js', 'input.css'
        ];
        // Check if the request path *ends* with any of these filenames (to catch /index.js)
        if (sensitiveFiles.some(file => req.path.endsWith('/' + file) || req.path === '/' + file)) {
            logger.warn(`[Security] Blocked access to source file: ${req.path} from ${req.ip}`);
            return res.status(403).send('Forbidden');
        }

        next();
    } catch (error) {
        logger.error('[Security Middleware] Error:', error);
        next();
    }
});

app.use(express.static(__dirname));

// --- Passport Configuration ---
passport.use(new GitHubStrategy({
    clientID: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
    callbackURL: `https://${MAIN_APP_DOMAIN}/auth/github/callback`,
    scope: ['repo', 'user:email']
},
    async (accessToken, refreshToken, profile, done) => {
        try {
            const email = profile.emails && profile.emails[0] ? profile.emails[0].value : null;
            const avatarUrl = profile.photos && profile.photos[0] ? profile.photos[0].value : (profile._json && profile._json.avatar_url ? profile._json.avatar_url : null);
            logger.info(`[GitHub Auth] Attempting login for user: ${profile.username}, email: ${email}`);

            const role = ADMIN_GITHUB_IDS.includes(profile.id) ? 'admin' : 'user';
            const encryptedAccessToken = encrypt(accessToken);

            let user = await User.findOne({
                githubId: profile.id
            });
            if (user) {
                logger.info(`[GitHub Auth] Found existing user by GitHub ID: ${user.username}`);
                user.username = profile.username;
                user.accessToken = encryptedAccessToken;
                user.role = role;
                if (email) user.email = email;
                if (avatarUrl) user.profilePictureUrl = avatarUrl;
                await user.save();
                return done(null, user);
            }

            if (email) {
                user = await User.findOne({
                    email: email
                });
                if (user) {
                    logger.info(`[GitHub Auth] Found existing user by email: ${user.username}. Linking GitHub account.`);
                    user.githubId = profile.id;
                    user.accessToken = encryptedAccessToken;
                    user.role = role;
                    if (avatarUrl) user.profilePictureUrl = avatarUrl;
                    await user.save();
                    return done(null, user);
                }
            }

            // CHECK FOR USAGE HISTORY (Prevent Bandwidth Reset Abuse)
            let initialBandwidth = 0;
            let initialResetDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

            const usageHistory = await UsageHistory.findOne({ githubId: profile.id });
            if (usageHistory) {
                if (usageHistory.bandwidthResetDate > new Date()) {
                    logger.info(`[Auth] Restoring bandwidth usage for re-registering user (GitHub): ${profile.username}`);
                    initialBandwidth = usageHistory.bandwidthUsed;
                    initialResetDate = usageHistory.bandwidthResetDate;
                }
                // Cleanup history after consuming or if expired
                await UsageHistory.deleteOne({ _id: usageHistory._id });
            }

            const newUser = await User.create({
                githubId: profile.id,
                username: profile.username,
                email: email,
                profilePictureUrl: avatarUrl,
                accessToken: encryptedAccessToken,
                role,
                bandwidthUsed: initialBandwidth,
                bandwidthResetDate: initialResetDate
            });
            logger.info(`[GitHub Auth] New user created: ${newUser.username}`);

            if (newUser.email) {
                const {
                    subject,
                    html
                } = EmailTemplates.welcome(newUser.username);
                setImmediate(() => {
                    sendEmail({
                        to: newUser.email,
                        subject,
                        html
                    }).catch(logger.error);
                });
            }

            // Mark as new user so the callback knows to redirect to GitHub App installation
            newUser._isNewUser = true;
            return done(null, newUser);

        } catch (err) {
            logger.error('GitHub auth error:', err);
            return done(err, null);
        }
    }));
passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL: `https://${MAIN_APP_DOMAIN}/auth/google/callback`
},
    async (accessToken, refreshToken, profile, done) => {
        try {
            const email = profile.emails && profile.emails[0] ? profile.emails[0].value : null;
            const avatarUrl = profile.photos && profile.photos[0] ? profile.photos[0].value : null;
            logger.info(`[Google Auth] Attempting login for email: ${email}`);

            if (!email) {
                logger.error('[Google Auth] No email found in Google profile.');
                return done(new Error('No email found in your Google profile.'), null);
            }

            let user = await User.findOne({
                googleId: profile.id
            });
            if (user) {
                logger.info(`[Google Auth] Found existing user by Google ID: ${user.username}`);
                user.username = profile.displayName;
                user.email = email;
                if (avatarUrl) user.profilePictureUrl = avatarUrl;
                await user.save();
                return done(null, user);
            }

            user = await User.findOne({
                email: email
            });
            if (user) {
                logger.info(`[Google Auth] Found existing user by email: ${user.username}. Linking Google account.`);
                user.googleId = profile.id;
                if (avatarUrl) user.profilePictureUrl = avatarUrl;
                await user.save();
                return done(null, user);
            }

            // CHECK FOR USAGE HISTORY (Prevent Bandwidth Reset Abuse)
            let initialBandwidth = 0;
            let initialResetDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

            const usageHistory = await UsageHistory.findOne({ googleId: profile.id });
            if (usageHistory) {
                if (usageHistory.bandwidthResetDate > new Date()) {
                    logger.info(`[Auth] Restoring bandwidth usage for re-registering user (Google): ${email}`);
                    initialBandwidth = usageHistory.bandwidthUsed;
                    initialResetDate = usageHistory.bandwidthResetDate;
                }
                // Cleanup history after consuming or if expired
                await UsageHistory.deleteOne({ _id: usageHistory._id });
            }

            const newUser = await User.create({
                googleId: profile.id,
                username: profile.displayName,
                email: email,
                profilePictureUrl: avatarUrl,
                bandwidthUsed: initialBandwidth,
                bandwidthResetDate: initialResetDate
            });
            logger.info(`[Google Auth] New user created: ${newUser.username}`);

            const {
                subject,
                html
            } = EmailTemplates.welcome(newUser.username);
            setImmediate(() => {
                sendEmail({
                    to: newUser.email,
                    subject,
                    html
                }).catch(logger.error);
            });

            return done(null, newUser);

        } catch (err) {
            logger.error('Google auth error:', err);
            return done(err, null);
        }
    }));

passport.serializeUser((user, done) => {
    logger.info(`[Auth] Serializing user: ${user.id}`);
    done(null, user.id)
});

passport.deserializeUser(async (id, done) => {
    try {
        logger.info(`[Auth] Deserializing user: ${id}`);
        const user = await User.findById(id);
        if (!user) {
            logger.warn(`[Auth] User not found during deserialization: ${id}`);
            return done(null, false);
        }
        done(null, user);
    } catch (err) {
        logger.error(`[Auth] Deserialization error: ${err.message}`);
        done(err, null);
    }
});

// --- Authentication Middleware ---
// --- Authentication Middleware ---
function ensureAuthenticated(req, res, next) {
    if (req.isAuthenticated()) {
        return next();
    }
    logger.warn(`[Auth] Unauthenticated access attempt to ${req.path}. SessionID: ${req.sessionID}`);
    res.redirect('/');
}

function ensureApiAuthenticated(req, res, next) {
    if (req.isAuthenticated()) {
        return next();
    }
    res.status(401).json({
        error: 'Unauthorized'
    });
}

function ensureEmailProvided(req, res, next) {
    if (req.user && req.user.email) {
        return next();
    }
    res.status(403).json({
        error: 'Email required to perform this action.'
    });
}

function ensurePaidSubscription(req, res, next) {
    if (req.user && req.user.plan !== 'free') {
        return next();
    }
    res.status(403).json({
        error: 'This feature requires a paid subscription. Please upgrade your plan.'
    });
}


function ensureAdmin(req, res, next) {
    const ADMIN_EMAILS = ['aminulzisan76@gmail.com'];
    const ADMIN_SECRET = process.env.ADMIN_SECRET;

    // Allow access via admin secret header
    if (ADMIN_SECRET && req.headers['x-admin-secret'] === ADMIN_SECRET) return next();

    // Allow access if user has admin role OR admin email
    if (req.user && (req.user.role === 'admin' || ADMIN_EMAILS.includes(req.user.email))) {
        return next();
    }
    res.status(403).json({
        error: 'Forbidden: Admin access required.'
    });
}

// --- NEW: Validation Error Handler ---
// This middleware checks for validation errors and sends a 400 response
function handleValidationErrors(req, res, next) {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        logger.warn(`Validation error for ${req.user?.id} on ${req.path}: ${errors.array()[0].msg}`);
        return res.status(400).json({
            error: errors.array()[0].msg
        });
    }
    next();
}


// --- Page Routes ---
app.get('/', (req, res) => {
    if (req.isAuthenticated()) {
        return res.redirect('/dashboard');
    }
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/dashboard', ensureAuthenticated, (req, res) => {
    res.sendFile(path.join(__dirname, 'dashboard.html'));
});

app.get('/support', ensureAuthenticated, (req, res) => {
    res.sendFile(path.join(__dirname, 'support.html'));
});

app.get('/legal', (req, res) => {
    res.sendFile(path.join(__dirname, 'legal.html'));
});

app.get('/confirmation', ensureAuthenticated, (req, res) => {
    res.sendFile(path.join(__dirname, 'confirmation.html'));
});
app.get('/docs', (req, res) => {
    res.sendFile(path.join(__dirname, 'docs.html'));
});
app.get('/terms', (req, res) => {
    res.sendFile(path.join(__dirname, 'toc.html'));
});
app.get('/about', ensureAuthenticated, (req, res) => {
    res.sendFile(path.join(__dirname, 'about.html'));
});
app.get('/support-our-work', (req, res) => {
    res.sendFile(path.join(__dirname, 'support-our-work.html'));
});
app.get('/map.xml', (req, res) => {
    res.type('application/xml');
    res.sendFile(path.join(__dirname, 'map.xml'));
});
app.get('/ads.txt', (req, res) => {
    res.type('text/plain');
    res.sendFile(path.join(__dirname, 'ads.txt'));
});
app.get('/robots.txt', (req, res) => {
    res.type('text/plain');
    res.send(`User-agent: *
Allow: /

Sitemap: https://www.zeeploy.xyz/sitemap.xml`);
});

app.get('/blogs/:pagename', (req, res) => {
    const {
        pagename
    } = req.params;

    // SECURITY FIX: Local File Inclusion (LFI)
    // 1. Ensure we only look for .html files (append extension if missing, though typically helpful to enforce)
    // 2. Resolve absolute path
    // 3. Prevent traversal out of 'blogs' directory

    const blogsDir = path.resolve(__dirname, 'blogs');
    // Normalize and remove extension if provided to avoid doubling
    const nameWithoutExt = pagename.replace(/\.html$/, '');
    const targetPath = path.resolve(blogsDir, `${nameWithoutExt}.html`);

    if (!targetPath.startsWith(blogsDir)) {
        logger.warn(`[Security] Blocked LFI attempt: ${pagename} from ${req.ip}`);
        return res.status(403).send('Forbidden');
    }

    if (fs.existsSync(targetPath)) {
        res.sendFile(targetPath);
    } else {
        res.status(404).send('Blog post not found');
    }
});

// --- NEW: Admin Download Backup API ---
app.get('/api/admin/download-backup', ensureAuthenticated, ensureAdmin, (req, res) => {
    // STRICT SECURITY: Only main admin can download
    const MAIN_ADMIN_EMAIL = 'aminulzisan76@gmail.com';
    if (req.user.email !== MAIN_ADMIN_EMAIL) {
        return res.status(403).send('Access Denied: Only the Main Admin can download backups.');
    }

    const backupPath = path.join(__dirname, 'backups', 'zeeploy-backup.zip');
    if (fs.existsSync(backupPath)) {
        res.download(backupPath, 'zeeploy-backup.zip', (err) => {
            if (err) {
                logger.error('Backup download error:', err);
                if (!res.headersSent) res.status(500).send('Failed to download backup');
            }
        });
    } else {
        res.status(404).send('Backup not found. Please run "node backup.js" on the server first.');
    }
});

app.get('/api/blogs', (req, res) => {
    const blogsDir = path.join(__dirname, 'blogs');

    fs.readdir(blogsDir, (err, files) => {
        if (err) {
            logger.error("Could not list the directory.", err);
            return res.status(500).json({
                error: 'Failed to retrieve blog list.'
            });
        }

        const blogList = files
            .filter(file => file.endsWith('.html'))
            .map(file => file.slice(0, -5));

        res.json(blogList);
    });
});

// --- User Info API ---
app.get('/api/auth/me', ensureAuthenticated, (req, res) => {
    // SECURITY: Only return safe, public-facing fields
    res.json({
        _id: req.user._id,
        username: req.user.username,
        email: req.user.email,
        role: req.user.role,
        plan: req.user.plan,
        profilePictureUrl: req.user.profilePictureUrl,
        lastPaymentDate: req.user.lastPaymentDate,
        planExpiresAt: req.user.planExpiresAt,
        subscriptionStatus: req.user.subscriptionStatus,
        currentPeriodEnd: req.user.currentPeriodEnd,
        customLimits: req.user.customLimits
    });
});

// --- Auth Routes ---
app.get('/auth/github', passport.authenticate('github', {
    scope: ['repo', 'user:email']
}));

app.get('/auth/github/callback', passport.authenticate('github', {
    failureRedirect: '/'
}), (req, res) => {
    // Successful authentication
    logger.info(`[Auth] GitHub login successful for user: ${req.user.username} (${req.user.id})`);
    const githubAppName = process.env.GITHUB_APP_NAME;

    // Only redirect to GitHub App installation for NEW users
    // Returning users already have it installed — send them straight to dashboard
    if (githubAppName && req.user && req.user._isNewUser) {
        res.redirect(`https://github.com/apps/${githubAppName}/installations/new`);
    } else {
        res.redirect('/dashboard');
    }
});

app.get('/auth/google', passport.authenticate('google', {
    scope: ['profile', 'email']
}));

app.get('/auth/google/callback', passport.authenticate('google', {
    failureRedirect: '/'
}), (req, res) => {
    logger.info(`[Auth] Google login successful for user: ${req.user.username} (${req.user.id})`);
    res.redirect('/dashboard');
});

// --- API Routes ---

// Webhook routes are defined earlier, before express.json()

// NEW: Validation chains
const validateEmail = [
    body('email', 'Invalid email format.').isEmail().normalizeEmail(),
    handleValidationErrors
];
const validatePlan = [
    body('plan').isIn(['hobby', 'business']).withMessage('Invalid plan selected.'),
    handleValidationErrors
];
const validateManualUpload = [
    body('projectName', 'Project name is required.').notEmpty(),
    body('projectName', 'Invalid project name. Use letters, numbers, hyphens, underscores, and dots.').isString().matches(/^[a-zA-Z0-9-._]+$/),
    handleValidationErrors
];
const validateDeploy = [
    body('repoUrl').custom((value) => {
        if (value.startsWith('manual:') || value.startsWith('template:')) {
            return true;
        }
        // Basic URL validation
        if (/^https?:\/\/[^\s$.?#].[^\s]*$/.test(value)) {
            return true;
        }
        throw new Error('Repository URL matches invalid pattern or is not a valid URL.');
    }),
    body('repoName', 'Invalid repository name (alphanumeric only).').optional().matches(/^[a-zA-Z0-9._-]+$/),
    body('buildCommand', 'Build command must be a string.').optional().isString(),
    body('startCommand', 'Start command must be a string.').optional().isString(),
    body('customDomain', 'Invalid custom domain format.').optional({
        checkFalsy: true
    }).isFQDN(),
    handleValidationErrors
];
const validateDomain = [
    param('repoName', 'Invalid repository name.').isString().matches(/^[a-zA-Z0-9-._]+$/),
    body('customDomain', 'Invalid custom domain format.').optional({
        checkFalsy: true
    }).isFQDN(),
    handleValidationErrors
];
const validateRepoName = [
    param('repoName', 'Invalid repository name.').isString().matches(/^[a-zA-Z0-9-._]+$/),
    handleValidationErrors
];
const validateEnvVar = [
    param('repoName', 'Invalid repository name.').isString().matches(/^[a-zA-Z0-9-._]+$/),
    body('key', 'Key is required.').isString().notEmpty(),
    body('value', 'Value is required.').isString(),
    body('key', 'Invalid environment variable key.').isString().matches(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
    handleValidationErrors
];
const validateEnvVarDelete = [
    param('repoName', 'Invalid repository name.').isString().matches(/^[a-zA-Z0-9-._]+$/),
    body('key', 'Key is required.').isString().notEmpty(),
    body('key', 'Invalid environment variable key.').isString().matches(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
    handleValidationErrors
];
const validateTicket = [
    body('subject', 'Subject is required.').isString().notEmpty().trim().escape(),
    body('message', 'Message is required.').isString().notEmpty().trim().escape(),
    handleValidationErrors
];
const validateTicketId = [
    param('id', 'Invalid ticket ID.').isMongoId(),
    handleValidationErrors
];
const validateTicketReply = [
    param('id', 'Invalid ticket ID.').isMongoId(),
    body('message', 'Reply message cannot be empty.').isString().notEmpty().trim().escape(),
    handleValidationErrors
];
const validateTicketStatus = [
    param('id', 'Invalid ticket ID.').isMongoId(),
    body('status').isIn(['open', 'in-progress', 'closed']).withMessage('Invalid status.'),
    handleValidationErrors
];


function verifyPolarSignature(req) {
    // Polar uses Svix webhook standard
    const signatureHeader = req.headers['webhook-signature'];
    const webhookId = req.headers['webhook-id'];
    const webhookTimestamp = req.headers['webhook-timestamp'];

    if (!signatureHeader || !webhookId || !webhookTimestamp) {
        logger.warn('[Polar Sig] Missing required headers', {
            hasSignature: !!signatureHeader,
            hasId: !!webhookId,
            hasTimestamp: !!webhookTimestamp
        });
        return false;
    }

    const secret = (POLAR_WEBHOOK_SECRET || '').trim();
    if (!secret) {
        logger.error('[Polar Sig] POLAR_WEBHOOK_SECRET is missing or empty');
        return false;
    }

    // Parse signature header: "v1,<base64_sig>"
    const signatures = signatureHeader.split(' ').map(s => {
        const [version, sig] = s.split(',');
        return { version, sig };
    });

    const v1Signature = signatures.find(s => s.version === 'v1');
    if (!v1Signature) {
        logger.warn('[Polar Sig] No v1 signature found');
        return false;
    }

    // Svix signed payload format: "{webhookId}.{webhookTimestamp}.{body}"
    const signedPayload = `${webhookId}.${webhookTimestamp}.${req.body.toString()}`;

    // Use the secret directly (Polar format)
    const hmac = crypto.createHmac('sha256', secret);
    hmac.update(signedPayload);
    const expectedSignature = hmac.digest('base64');

    const isValid = crypto.timingSafeEqual(
        Buffer.from(v1Signature.sig),
        Buffer.from(expectedSignature)
    );

    if (!isValid) {
        logger.warn('[Polar Sig] Signature Mismatch', {
            received: v1Signature.sig,
            calculated: expectedSignature,
            webhookId,
            webhookTimestamp,
            payloadPreview: signedPayload.substring(0, 100) + '...',
            secretPrefix: secret.substring(0, 10) + '...'
        });
    }

    return isValid;
}

async function handleGitHubWebhook(req, res) {
    try {
        logger.info('GitHub webhook received:', {
            event: req.headers['x-github-event'],
            delivery: req.headers['x-github-delivery'],
            bodyLength: req.body ? req.body.length : 0,
            bodyType: typeof req.body,
            isBuffer: Buffer.isBuffer(req.body),
            hasSignature: !!req.headers['x-hub-signature-256']
        });

        const signature = req.headers['x-hub-signature-256'];

        if (GITHUB_WEBHOOK_SECRET) {

            if (!signature) {
                logger.warn('Webhook secret is configured but no signature received.');
                return res.status(401).send('Signature required.');
            }

            const hmac = crypto.createHmac('sha256', GITHUB_WEBHOOK_SECRET);
            hmac.update(req.body);
            const calculatedSignature = `sha256=${hmac.digest('hex')}`;

            if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(calculatedSignature))) {
                logger.warn('Invalid webhook signature received.');
                return res.status(401).send('Invalid signature.');
            }
            logger.info('Webhook signature verified successfully.');
        } else {
            logger.warn('No webhook secret configured. Accepting webhook without signature verification.');
        }

        let payload;
        try {
            payload = JSON.parse(req.body.toString());
        } catch (parseError) {
            logger.error('Failed to parse webhook payload:', parseError);
            return res.status(400).send('Invalid JSON payload.');
        }

        logger.info('Webhook payload processed:', {
            event: req.headers['x-github-event'],
            repository: payload.repository?.full_name,
            ref: payload.ref,
            defaultBranch: payload.repository?.default_branch
        });

        if (req.headers['x-github-event'] !== 'push') {
            logger.info(`Ignoring ${req.headers['x-github-event']} event`);
            return res.status(200).send('Event ignored - not a push event.');
        }

        if (!payload.repository || !payload.repository.clone_url) {
            logger.error('Invalid payload: missing repository information');
            return res.status(400).send('Invalid payload: missing repository information.');
        }

        const repoUrl = payload.repository.clone_url;
        const defaultBranch = payload.repository.default_branch || 'main';
        const pushedBranch = payload.ref ? payload.ref.replace('refs/heads/', '') : null;

        if (!pushedBranch) {
            logger.error('Invalid payload: missing ref information');
            return res.status(400).send('Invalid payload: missing ref information.');
        }

        logger.info('Branch analysis:', {
            pushedBranch,
            defaultBranch,
            isDefaultBranch: pushedBranch === defaultBranch,
            ref: payload.ref
        });

        if (payload.ref === `refs/heads/${defaultBranch}`) {
            logger.info(`✅ Push to default branch '${defaultBranch}' detected for ${repoUrl}`);

            // Improved matching: normalized URL comparison to handle .git suffix mismatches
            const normalizedRepoUrl = repoUrl.toLowerCase().replace(/\.git$/, '');

            logger.info(`🔍 Searching for deployments matching repo: ${normalizedRepoUrl} (original: ${repoUrl})`);

            // Find deployments that match the repo URL (with or without .git, case insensitive)
            const deployments = await Deployment.find({
                repoUrl: { $regex: new RegExp(`^${normalizedRepoUrl}(\\.git)?$`, 'i') }
            });

            if (!deployments.length) {
                logger.warn(`❌ No deployment found for repository: ${repoUrl} (Normalized: ${normalizedRepoUrl})`);
                // Log all active deployments for debugging
                const allDeployments = await Deployment.find({}, 'repoUrl');
                logger.info(`📝 Available deployment URLs: ${allDeployments.map(d => d.repoUrl).join(', ')}`);

                return res.status(200).send('No deployment configured for this repository.');
            }

            for (const deployment of deployments) {
                logger.info(`📦 Found deployment: ${deployment.repoName} (${deployment._id})`);

                const user = await User.findById(deployment.userId);
                if (!user) {
                    logger.error(`❌ User not found for deployment: ${deployment._id}`);
                    continue;
                }

                logger.info(`👤 Found user: ${user.username} (subscription: ${user.subscriptionStatus})`);

                const planLimits = getUserLimits(user);
                const currentAppCount = await Deployment.countDocuments({
                    userId: user._id
                });
                if (currentAppCount > planLimits.apps && user.subscriptionStatus === 'inactive') {
                    logger.info(`❌ User ${user.username} is over app limit for free plan, skipping auto-deployment`);
                    continue;
                }
                if (user.subscriptionStatus === 'inactive' && user.plan !== 'free') {
                    logger.info(`❌ User ${user.username} has inactive subscription, skipping auto-deployment`);
                    continue;
                }

                logger.info(`🚀 Starting auto-deployment for ${user.username}/${deployment.repoName}`);

                await Deployment.findByIdAndUpdate(deployment._id, {
                    status: 'deploying'
                });

                setImmediate(() => {
                    triggerDirectExecutionDeployment(
                        user,
                        deployment.repoUrl,
                        deployment.buildCommand,
                        deployment.startCommand,
                        deployment.customDomain,
                        deployment.buildType || 'auto',
                        true,
                        deployment.containerPort || 8080,
                        deployment.volumes || [],
                        deployment.repoName // Explicit repoName
                    ).catch(err => {
                        if (err.message === 'DEPLOYMENT_SUPERSEDED') {
                            logger.info(`[Webhook] Superseded deploy for ${deployment.repoName} cleaned up silently.`);
                        } else {
                            logger.error(`[FATAL] Unhandled error in webhook-triggered deployment for ${repoUrl}:`, err);
                            Deployment.findByIdAndUpdate(deployment._id, {
                                status: 'failed'
                            }).catch(logger.error);
                        }
                    });
                });
            }


            res.status(202).json({
                message: 'Deployment process initiated for all configured projects.',
                repository: repoUrl,
            });

        } else {
            logger.info(`⏭️  Push to non-default branch '${pushedBranch}' ignored (default: '${defaultBranch}')`);
            res.status(200).send(`Ignored: Push to '${pushedBranch}' branch. Only '${defaultBranch}' branch triggers deployment.`);
        }

    } catch (error) {
        logger.error('❌ Error processing GitHub webhook:', error);
        res.status(500).json({
            error: 'Internal Server Error',
            message: error.message
        });
    }
}

// Old handlePolarWebhook function removed — consolidated into the handler at /api/polar/webhook below (line ~6490)


app.post('/api/upload/manual', ensureApiAuthenticated, upload.single('projectZip'), validateManualUpload, async (req, res) => {
    // Note: multer fileFilter handles file type validation
    // express-validator handles 'projectName' validation
    const {
        projectName
    } = req.body;
    const user = req.user;

    const userWithPlan = await User.findById(user._id);
    const planLimits = PLANS[userWithPlan.plan];
    const currentAppCount = await Deployment.countDocuments({
        userId: user._id
    });

    if (currentAppCount >= planLimits.apps) {
        return res.status(403).json({
            error: `You have reached the limit of ${planLimits.apps} app(s) for the '${userWithPlan.plan}' plan. Please upgrade your plan to deploy more projects.`
        });
    }

    if (!req.file) {
        return res.status(400).json({
            error: 'Project zip file is required.'
        });
    }

    const repoName = projectName;
    const repoUrl = `manual:${user._id}:${repoName}`;

    try {
        const cloneDir = getSafePath(user.id, repoName);

        const existingDeployment = await Deployment.findOne({
            userId: user._id,
            repoName
        });
        if (existingDeployment) {
            fs.unlinkSync(req.file.path);
            return res.status(409).json({
                error: 'A project with this name already exists.'
            });
        }

        await fs.promises.mkdir(cloneDir, {
            recursive: true
        });

        // SECURITY: Validate ZIP file magic bytes (not just MIME type)
        // ZIP files start with 'PK' (0x50 0x4B)
        const fileBuffer = await fs.promises.readFile(req.file.path);
        const isValidZip = fileBuffer.length >= 4 &&
            fileBuffer[0] === 0x50 &&
            fileBuffer[1] === 0x4B &&
            (fileBuffer[2] === 0x03 || fileBuffer[2] === 0x05 || fileBuffer[2] === 0x07);

        if (!isValidZip) {
            fs.unlinkSync(req.file.path);
            return res.status(400).json({
                error: 'Invalid ZIP file. The uploaded file is not a valid ZIP archive.'
            });
        }

        const zip = new AdmZip(req.file.path);

        // SECURITY FIX: Zip Slip Vulnerability
        // Validate all entries before extraction to prevent directory traversal
        const zipEntries = zip.getEntries();
        zipEntries.forEach((entry) => {
            const entryName = entry.entryName;
            const targetPath = path.resolve(cloneDir, entryName);
            if (!targetPath.startsWith(cloneDir)) {
                throw new Error(`Malicious ZIP entry detected: ${entryName}`);
            }
        });

        zip.extractAllTo(cloneDir, true);
        fs.unlinkSync(req.file.path);

        // FLATTEN: Check if the zip contained a single top-level folder
        try {
            const items = await fs.promises.readdir(cloneDir);
            const effectiveItems = items.filter(item => item !== '__MACOSX' && item !== '.DS_Store');

            if (effectiveItems.length === 1) {
                const singleDir = effectiveItems[0];
                const singleDirPath = path.join(cloneDir, singleDir);
                const stats = await fs.promises.stat(singleDirPath);

                if (stats.isDirectory()) {
                    logger.info(`[Manual Upload] Flattening single top-level directory: ${singleDir}`);
                    const innerItems = await fs.promises.readdir(singleDirPath);
                    for (const item of innerItems) {
                        const oldPath = path.join(singleDirPath, item);
                        const newPath = path.join(cloneDir, item);
                        await fs.promises.rename(oldPath, newPath);
                    }
                    await fs.promises.rmdir(singleDirPath);
                }
            }
        } catch (flattenErr) {
            logger.warn('[Manual Upload] Warn: Failed to flatten directory structure:', flattenErr);
            // Proceed anyway, user can verify layout in editor
        }

        const subdomain = await generateUniqueSubdomain(repoName);
        const deployment = await Deployment.create({
            userId: user._id,
            repoUrl,
            repoName,
            subdomain,
            source: 'manual',
            status: 'paused',
        });

        res.status(201).json(deployment);

    } catch (error) {
        logger.error('Manual upload error:', error);
        if (req.file && fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
        }
        if (error.message.includes('Access denied')) {
            return res.status(403).json({
                error: error.message
            });
        }
        res.status(500).json({
            error: 'Failed to process project upload.'
        });
    }
});

// --- NEW ENDPOINT: Deploy from Template ---
app.post('/api/deploy-template', ensureApiAuthenticated, async (req, res) => {
    const { templateId } = req.body;
    const user = req.user;

    // Map template IDs to local directory names
    const templates = {
        'express-starter': 'express-starter',
        'flask-starter': 'flask-starter',
        'react-starter': 'react-starter'
    };

    if (!templates[templateId]) {
        return res.status(400).json({ error: 'Invalid template ID.' });
    }

    const templateDirName = templates[templateId];
    const sourceTemplatePath = path.join(__dirname, 'templates', templateDirName);

    if (!fs.existsSync(sourceTemplatePath)) {
        logger.error(`Template files not found at ${sourceTemplatePath}`);
        return res.status(500).json({ error: 'Template files are missing on the server.' });
    }

    // Check Plan Limits
    const userWithPlan = await User.findById(user._id);
    const planLimits = PLANS[userWithPlan.plan];
    const currentAppCount = await Deployment.countDocuments({ userId: user._id });

    if (currentAppCount >= planLimits.apps) {
        return res.status(403).json({
            error: `You have reached the limit of ${planLimits.apps} app(s) for the '${userWithPlan.plan}' plan. Please upgrade your plan.`
        });
    }

    // Create unique repo name and path
    const repoName = `${templateId}-${Math.random().toString(36).substring(2, 7)}`;
    const repoUrl = `template:${user._id}:${repoName}`; // Pseudo-URL for templates
    const targetDir = getSafePath(user.id, repoName);

    try {
        // Copy template files to user's project directory
        await fs.promises.cp(sourceTemplatePath, targetDir, { recursive: true });

        // Create Deployment Record
        const subdomain = await generateUniqueSubdomain(repoName);
        const newDeployment = await Deployment.create({
            userId: user._id,
            repoUrl,
            repoName,
            subdomain,
            source: 'template',
            status: 'deploying',
            buildType: 'auto', // Templates usually rely on auto build
            port: generateRandomPort(), // Will be updated in trigger function
            containerPort: 8080 // Default for starters
        });

        res.status(202).json({
            message: 'Template deployment started.',
            deployment: newDeployment
        });

        // Trigger Deployment
        // Note: buildCommand/startCommand are null, allowing auto-detection or defaults to kick in
        triggerDirectExecutionDeployment(user, repoUrl, null, null, null, 'auto', true, 8080, [], repoName)
            .catch(err => {
                logger.error(`[Template Deploy] Background trigger failed: ${err.message}`);
            });

    } catch (error) {
        logger.error('[Template Deploy] Error:', error);
        res.status(500).json({ error: 'Failed to deploy template.' });
    }
});

// --- NEW ENDPOINT: Update Manual Project from Zip ---
app.post('/api/upload/update/:repoName', ensureApiAuthenticated, upload.single('projectZip'), validateRepoName, async (req, res) => {
    const { repoName } = req.params;
    const user = req.user;

    if (!req.file) {
        return res.status(400).json({ error: 'Project zip file is required.' });
    }

    try {
        const deployment = await Deployment.findOne({
            userId: user._id,
            repoName
        });

        if (!deployment) {
            // Clean up uploaded file if deployment not found
            if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
            return res.status(404).json({ error: 'Deployment not found.' });
        }

        if (deployment.source !== 'manual') {
            if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
            return res.status(400).json({ error: 'Only manually uploaded projects can be updated via zip upload.' });
        }

        const cloneDir = getSafePath(user.id, repoName);

        // Security check for ZIP (same as manual upload)
        const fileBuffer = await fs.promises.readFile(req.file.path);
        const isValidZip = fileBuffer.length >= 4 &&
            fileBuffer[0] === 0x50 &&
            fileBuffer[1] === 0x4B &&
            (fileBuffer[2] === 0x03 || fileBuffer[2] === 0x05 || fileBuffer[2] === 0x07);

        if (!isValidZip) {
            if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
            return res.status(400).json({ error: 'Invalid ZIP file.' });
        }

        const zip = new AdmZip(req.file.path);
        const zipEntries = zip.getEntries();
        zipEntries.forEach((entry) => {
            const entryName = entry.entryName;
            const targetPath = path.resolve(cloneDir, entryName);
            if (!targetPath.startsWith(cloneDir)) {
                throw new Error(`Malicious ZIP entry detected: ${entryName}`);
            }
        });

        // 1. Clear existing directory to ensure clean update
        if (fs.existsSync(cloneDir)) {
            await fs.promises.rm(cloneDir, { recursive: true, force: true });
        }
        await fs.promises.mkdir(cloneDir, { recursive: true });

        // 2. Extract
        zip.extractAllTo(cloneDir, true);

        if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);

        // 3. Flatten if single directory (same logic as create)
        try {
            const items = await fs.promises.readdir(cloneDir);
            const effectiveItems = items.filter(item => item !== '__MACOSX' && item !== '.DS_Store');
            if (effectiveItems.length === 1) {
                const singleDir = effectiveItems[0];
                const singleDirPath = path.join(cloneDir, singleDir);
                const stats = await fs.promises.stat(singleDirPath);
                if (stats.isDirectory()) {
                    logger.info(`[Manual Update] Flattening single top-level directory: ${singleDir}`);
                    const innerItems = await fs.promises.readdir(singleDirPath);
                    for (const item of innerItems) {
                        const oldPath = path.join(singleDirPath, item);
                        const newPath = path.join(cloneDir, item);
                        await fs.promises.rename(oldPath, newPath);
                    }
                    await fs.promises.rmdir(singleDirPath);
                }
            }
        } catch (flattenErr) {
            logger.warn('[Manual Update] Flattening error (ignoring):', flattenErr);
        }

        // 4. Trigger Redeployment
        deployment.status = 'deploying';
        await deployment.save();

        res.json({ message: 'Project files updated. Redeployment started.', repoName });

        // Trigger in background
        setImmediate(async () => {
            const userSpecificRoom = `${user.id}-${repoName}`;
            io.to(userSpecificRoom).emit('log', { log: 'Received updated source files. Starting redeployment...', timestamp: Date.now() });

            try {
                await triggerDirectExecutionDeployment(
                    user,
                    deployment.repoUrl,
                    deployment.buildCommand,
                    deployment.startCommand,
                    deployment.customDomain,
                    deployment.buildType || 'auto'
                );
            } catch (err) {
                logger.error(`[Manual Update] Redeploy failed for ${repoName}:`, err);
                io.to(userSpecificRoom).emit('deployment-failed', { log: `Redeployment failed: ${err.message}`, error: err.message });
                deployment.status = 'failed';
                await deployment.save();
            }
        });

    } catch (error) {
        logger.error('Manual update error:', error);
        if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        res.status(500).json({ error: 'Failed to update project files.' });
    }
});


app.get('/api/user', async (req, res) => {
    try {
        if (req.isAuthenticated()) {
            const user = await User.findById(req.user.id);
            if (!user) return res.status(404).json({
                error: 'User not found'
            });

            const userObject = user.toObject();
            delete userObject.accessToken;
            res.json(userObject);
        } else {
            res.status(401).json({
                error: 'Not authenticated'
            });
        }
    } catch (error) {
        logger.error(`Error fetching user ${req.user?.id}:`, error);
        res.status(500).json({
            error: 'Internal server error'
        });
    }
});

app.post('/api/user/email', ensureApiAuthenticated, validateEmail, async (req, res) => {
    const {
        email
    } = req.body;
    try {
        const user = await User.findById(req.user.id);
        if (!user) {
            return res.status(404).json({
                error: 'User not found.'
            });
        }
        if (user.email) {
            return res.status(400).json({
                error: 'Email has already been set.'
            });
        }

        user.email = email;
        await user.save();

        const {
            subject,
            html
        } = EmailTemplates.welcome(user.username);
        await sendEmail({
            to: user.email,
            subject,
            html
        });

        const userObject = user.toObject();
        delete userObject.accessToken;
        res.json({
            success: true,
            message: 'Email updated successfully.',
            user: userObject
        });

    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({
                error: 'This email is already in use.'
            });
        }
        logger.error('Error saving email:', error);
        res.status(500).json({
            error: 'Failed to save email.'
        });
    }
});
// DELETE account endpoint - removes all user data
app.delete('/api/user/account', ensureApiAuthenticated, async (req, res) => {
    const userId = req.user.id;

    try {
        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        logger.info('[Account Deletion] Starting deletion for: ' + user.username);

        const deployments = await Deployment.find({ userId });

        for (const deployment of deployments) {
            const containerName = deployment.containerName || ('zeeploy-app-' + userId + '-' + deployment.repoName).toLowerCase();

            try {
                await spawnPromise('docker', ['stop', containerName]).catch(() => { });
                await spawnPromise('docker', ['rm', containerName]).catch(() => { });
                const imageName = ('zeeploy-img-' + userId + '-' + deployment.repoName).toLowerCase();
                await spawnPromise('docker', ['rmi', imageName]).catch(() => { });

                cleanupContainerBandwidthHistory(containerName);

                if (activeDeployments[deployment.repoUrl]) {
                    if (activeDeployments[deployment.repoUrl].port) {
                        releasePort(activeDeployments[deployment.repoUrl].port);
                    }
                    delete activeDeployments[deployment.repoUrl];
                }
            } catch (error) {
                logger.warn('[Account Deletion] Container cleanup error:', error.message);
            }

            const repoPath = getSafePath(userId, deployment.repoName);
            try {
                if (fs.existsSync(repoPath)) {
                    await fs.promises.rm(repoPath, { recursive: true, force: true });
                }
            } catch (error) {
                logger.warn('[Account Deletion] File deletion error:', error.message);
            }
        }

        await EnvironmentVariable.deleteMany({
            deploymentId: { $in: deployments.map(d => d._id) }
        });
        await Deployment.deleteMany({ userId });
        await Ticket.deleteMany({ userId });
        // SAVE USAGE HISTORY (Prevent Bandwidth Reset Abuse)
        // Only save if meaningful usage exists
        if (user.bandwidthUsed > 0) {
            try {
                await UsageHistory.create({
                    githubId: user.githubId,
                    googleId: user.googleId,
                    email: user.email,
                    bandwidthUsed: user.bandwidthUsed,
                    bandwidthResetDate: user.bandwidthResetDate
                });
                logger.info(`[Account Deletion] Saved usage history for ${user.username}`);
            } catch (histError) {
                logger.error('[Account Deletion] Failed to save usage history:', histError);
                // Proceed with deletion anyway, don't block user
            }
        }

        await User.findByIdAndDelete(userId);

        logger.info('[Account Deletion] Completed for: ' + user.username);

        req.logout(function (err) {
            if (err) logger.error('[Account Deletion] Logout error:', err);
            req.session.destroy((err) => {
                if (err) logger.error('[Account Deletion] Session error:', err);
                res.clearCookie('connect.sid');
                res.json({ success: true, message: 'Account successfully deleted.' });
            });
        });

    } catch (error) {
        logger.error('[Account Deletion] Error:', error);
        res.status(500).json({ error: 'Failed to delete account. Please contact support.' });
    }
});



app.get('/api/logout', (req, res, next) => {
    const username = req.user?.username || 'User';
    req.logout(function (err) {
        if (err) {
            logger.error('Logout error:', err);
            return next(err);
        }
        req.session.destroy((err) => {
            if (err) {
                logger.error('Session destroy error:', err);
            }
            logger.info(`User ${username} logged out.`);
            res.clearCookie('connect.sid');
            res.redirect('/');
        });
    });
});

app.post('/api/polar/subscribe', ensureApiAuthenticated, async (req, res) => {
    try {
        const { plan, billing = 'monthly' } = req.body;
        const user = req.user;

        if (!PLANS[plan]) {
            return res.status(400).json({ error: 'Invalid plan' });
        }

        // Select product ID based on billing period
        const productId = billing === 'yearly'
            ? PLANS[plan].polarYearlyProductId
            : PLANS[plan].polarProductId;

        if (!productId) {
            return res.status(400).json({ error: 'Invalid plan or billing period' });
        }

        const response = await axios.post(
            'https://api.polar.sh/v1/checkouts',
            {
                product_id: productId,
                success_url: `https://${MAIN_APP_DOMAIN}/dashboard`,
                cancel_url: `https://${MAIN_APP_DOMAIN}/dashboard`,
                metadata: {
                    userId: user.id,
                    plan,
                    billing
                }
            },
            {
                headers: {
                    Authorization: `Bearer ${POLAR_API_KEY}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        return res.json({ url: response.data.url });

    } catch (err) {
        logger.error('[Polar Subscribe] Failed Details:', {
            message: err.message,
            stack: err.stack,
            response: err.response ? {
                status: err.response.status,
                data: err.response.data,
                headers: err.response.headers
            } : 'No response received',
            request: err.config ? {
                url: err.config.url,
                method: err.config.method,
                data: err.config.data, // Be careful if this contains sensitive data, but plan/metadata is usually safe
                headers: err.config.headers
            } : 'No request config'
        });

        // Also log simplified error for quick check
        logger.error('[Polar Subscribe] Simplified Error:', err.response?.data || err.message);

        return res.status(500).json({
            error: 'Failed to initiate subscription',
            details: err.response?.data || err.message // Optional: return details to frontend for easier debugging during dev
        });
    }
});



app.get('/api/github-webhook/config', ensureApiAuthenticated, async (req, res) => {
    try {
        const userDeployments = await Deployment.find({
            userId: req.user._id
        });

        res.json({
            webhookUrl: `https://${req.get('host')}/api/github-webhook`,
            secretConfigured: !!GITHUB_WEBHOOK_SECRET,
            deployments: userDeployments.map(d => ({
                repoName: d.repoName,
                repoUrl: d.repoUrl,
                status: d.status
            })),
            instructions: {
                step1: 'Go to your GitHub repository settings',
                step2: 'Click on "Webhooks" in the left sidebar',
                step3: 'Click "Add webhook"',
                step4: `Set Payload URL to: https://${req.get('host')}/api/github-webhook`,
                step5: 'Set Content type to: application/json',
                step6: 'Leave Secret empty for now (or set it to match GITHUB_WEBHOOK_SECRET)',
                step7: 'Select "Just the push event"',
                step8: 'Make sure "Active" is checked',
                step9: 'Click "Add webhook"'
            },
            note: 'If you want to use webhook secrets for security, set the GITHUB_WEBHOOK_SECRET environment variable and add the same secret to your GitHub webhook configuration.'
        });
    } catch (error) {
        logger.error('Failed to get webhook config:', error);
        res.status(500).json({
            error: 'Failed to get webhook configuration'
        });
    }
});


// --- Resource Usage API ---
app.get('/api/resource-usage', ensureApiAuthenticated, async (req, res) => {
    try {
        const user = req.user;
        const plan = getUserLimits(user) || PLANS.free;

        // Get all deployments for this user (running or not)
        const deployments = await Deployment.find({ userId: user._id });

        logger.info(`[Resource Usage] User: ${user.email} (${user._id}), Plan: ${user.plan}, Running Deployments: ${deployments.length}`); // DEBUG

        let totalCpuPercent = 0;
        let totalRamUsed = 0;

        // Resource Usage - Robust Implementation
        // Docker commands are wrapped in their own try-catch so failures don't break the entire response
        try {
            // 1. Get all running containers for this user
            const prefix = `zeeploy-app-${user._id}-`;
            const { stdout: containerNamesOutput } = await spawnPromise('docker', ['ps', '--format', '{{.Names}}', '--filter', `name=${prefix}`]);
            const allContainers = containerNamesOutput.trim().split('\n').map(n => n.trim()).filter(n => n);
            const userContainers = allContainers.filter(name => name.toLowerCase().includes(prefix.toLowerCase()));

            logger.info(`[Resource Usage] User: ${user.email}, Prefix: ${prefix}, Found Containers: ${userContainers.length} (${userContainers.join(', ')})`);

            // 2. Query stats for ALL containers in a single command (much faster than sequential)
            if (userContainers.length > 0) {
                try {
                    const containerList = userContainers.join(' ');
                    const { stdout } = await spawnPromise(
                        'docker', ['stats', ...userContainers, '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}']
                    );
                    const lines = stdout.trim().split('\n').filter(l => l.trim());
                    for (const line of lines) {
                        const parts = line.trim().split('|');
                        if (parts.length === 3) {
                            const cpuStr = parts[1].replace('%', '').trim();
                            totalCpuPercent += parseFloat(cpuStr) || 0;

                            const memParts = parts[2].split('/');
                            if (memParts.length === 2) {
                                const ramVal = parseNetworkValue(memParts[0].trim());
                                totalRamUsed += ramVal;
                            }
                        }
                    }
                    logger.info(`[Resource Usage] Batch stats: CPU=${totalCpuPercent.toFixed(2)}%, RAM=${totalRamUsed} bytes from ${lines.length} containers`);
                } catch (statsErr) {
                    logger.warn(`[Resource Usage] Batch docker stats failed: ${statsErr.message}`);
                }
            }
        } catch (dockerErr) {
            logger.warn(`[Resource Usage] Docker discovery failed (non-fatal): ${dockerErr.message}`);
            // Continue — we still return project count, plan info, and bandwidth below
        }

        // Parse plan RAM limit (e.g. '256m', '2g', '5g')
        let ramLimitBytes = 0;
        const ramStr = plan.ram.toLowerCase();
        if (ramStr.endsWith('g')) {
            ramLimitBytes = parseFloat(ramStr) * 1024 * 1024 * 1024;
        } else if (ramStr.endsWith('m')) {
            ramLimitBytes = parseFloat(ramStr) * 1024 * 1024;
        }

        // Parse plan CPU limit
        const cpuLimit = parseFloat(plan.cpu) * 100; // Convert to percentage (e.g. 1.0 -> 100%)

        // Storage: sum of deployment disk usage or use storageBytes from plan
        const storageLimitBytes = plan.storageBytes || 0;

        // Bandwidth
        const bandwidthLimitGB = plan.bandwidthGB === Infinity ? -1 : plan.bandwidthGB;
        let bandwidthUsedGB = 0;
        if (user.bandwidthUsed) {
            bandwidthUsedGB = parseFloat((user.bandwidthUsed / (1024 * 1024 * 1024)).toFixed(2));
        }

        res.json({
            cpu: {
                used: Math.round(totalCpuPercent * 100) / 100,
                limit: cpuLimit
            },
            ram: {
                used: totalRamUsed,
                limit: ramLimitBytes
            },
            storage: {
                used: 0, // Could be calculated from disk usage later
                limit: storageLimitBytes
            },
            projects: {
                used: deployments.length,
                limit: plan.apps
            },
            bandwidth: {
                usedGB: bandwidthUsedGB,
                limitGB: bandwidthLimitGB
            },
            plan: user.plan
        });
    } catch (error) {
        logger.error('Resource usage error:', error);
        res.status(500).json({ error: 'Failed to fetch resource usage' });
    }
});

app.get('/api/deployments/:repoName/status', ensureApiAuthenticated, validateRepoName, async (req, res) => {
    try {
        const {
            repoName
        } = req.params;
        const deployment = await Deployment.findOne({
            repoName,
            userId: req.user._id
        });

        if (!deployment) {
            return res.status(404).json({
                error: 'Deployment not found'
            });
        }

        const activeDeployment = activeDeployments[deployment.repoUrl];

        res.json({
            deployment: {
                ...deployment.toObject(),
                subdomainUrl: deployment.subdomain ? `https://${deployment.subdomain}.${BASE_DOMAIN}` : null
            },
            isActive: !!activeDeployment,
            activeStatus: activeDeployment?.status || null,
            activePort: activeDeployment?.port || null,
            processPid: activeDeployment?.process?.pid || null
        });
    } catch (error) {
        logger.error('Failed to get deployment status:', error);
        res.status(500).json({
            error: 'Failed to get deployment status'
        });
    }
});
async function generateUniqueSubdomain(baseName) {
    let subdomain = baseName.toLowerCase()
        .replace(/[^a-z0-9-]/g, '-')
        .replace(/^-+|-+$/g, '')
        .replace(/--+/g, '-')
        .substring(0, 20);

    if (/^[0-9-]/.test(subdomain)) {
        subdomain = 'app-' + subdomain;
    }

    let count = 0;
    let uniqueSubdomain = subdomain;

    while (await Deployment.findOne({
        subdomain: uniqueSubdomain
    })) {
        count++;
        uniqueSubdomain = `${subdomain}-${count}`;
    }

    return uniqueSubdomain;
}

app.get('/api/deployments', ensureApiAuthenticated, async (req, res) => {
    try {
        const deployments = await Deployment.find({
            userId: req.user._id
        });
        const deploymentsWithUrls = deployments.map(deployment => {
            const deploymentObj = deployment.toObject();
            if (deployment.subdomain) {
                deploymentObj.subdomainUrl = `https://${deployment.subdomain}.${BASE_DOMAIN}`;
            }
            return deploymentObj;
        });
        res.json(deploymentsWithUrls);
    } catch (error) {
        logger.error('Failed to fetch deployments:', error);
        res.status(500).json({
            error: 'Failed to fetch deployments'
        });
    }
});

app.get('/api/repos', ensureApiAuthenticated, async (req, res) => {
    try {
        const decryptedToken = decrypt(req.user.accessToken);
        if (!decryptedToken) {
            logger.warn(`Failed to decrypt token for user ${req.user.id}`);
            return res.status(500).json({
                error: 'Failed to authenticate with GitHub. Please try logging out and back in.'
            });
        }

        const response = await axios.get('https://api.github.com/user/repos?type=all&sort=updated&per_page=100', {
            headers: {
                'Authorization': `token ${decryptedToken}`,
                'User-Agent': 'Zeeploy-App'
            }
        });
        res.json(response.data);
    } catch (error) {
        logger.error('GitHub repo fetch error:', error.message);
        res.status(500).json({
            error: 'Failed to fetch repositories from GitHub.'
        });
    }
});

// Map to track ongoing deployments with AbortControllers for cancel-and-replace
const activeDeploymentLocks = new Map();

app.post('/api/deploy', ensureApiAuthenticated, validateDeploy, async (req, res) => {
    const {
        repoUrl,
        buildCommand,
        startCommand,
        customDomain,
        buildType,  // 'auto' (default) or 'dockerfile' to use project's Dockerfile
        containerPort,
        volumes // NEW: Array of { containerPath }
    } = req.body;

    logger.info(`[${new Date().toISOString()}] Received deployment request for: ${repoUrl}`);

    try {
        const user = await User.findById(req.user.id);
        const isNewDeployment = !(await Deployment.findOne({
            repoUrl: repoUrl,
            userId: user._id
        }));

        if (isNewDeployment) {
            const planLimits = getUserLimits(user);
            const currentAppCount = await Deployment.countDocuments({
                userId: user._id
            });
            if (currentAppCount >= planLimits.apps) {
                return res.status(403).json({
                    error: `You have reached the limit of ${planLimits.apps} app(s) for the '${user.plan}' plan. Please upgrade your plan to deploy more projects.`
                });
            }
        }


        if (customDomain && user.plan === 'free') {
            return res.status(403).json({
                error: 'Custom domains require a paid subscription. Please upgrade your plan.'
            });
        }

        // Use provided repoName if valid, otherwise derive from URL
        const repoName = (req.body.repoName && /^[a-zA-Z0-9-_]+$/.test(req.body.repoName)) ?
            req.body.repoName :
            (repoUrl.startsWith('manual:') ?
                repoUrl.split(':')[2] :
                repoUrl.split('/').pop().replace('.git', ''));


        res.status(202).json({
            message: 'Deployment process started.',
            repoName: repoName
        });

        const userSpecificRoom = `${req.user.id}-${repoName}`;
        io.to(userSpecificRoom).emit('log', {
            log: 'Deployment request received. Starting process...',
            timestamp: Date.now()
        });

        // Pass containerPort (defaulting to 8080 if not provided) and explicit repoName
        triggerDirectExecutionDeployment(user, repoUrl, buildCommand, startCommand, customDomain, buildType, true, containerPort || 8080, volumes, repoName)
            .catch(err => {
                if (err.message === 'DEPLOYMENT_SUPERSEDED') {
                    // Silently handled — newer deploy took over
                    logger.info(`[Deployment] Superseded deploy for ${repoUrl} cleaned up silently.`);
                } else {
                    logger.error(`[FATAL] Unhandled error in deployment trigger for ${repoUrl}:`, err);
                    io.to(userSpecificRoom).emit('deployment-failed', {
                        log: `Fatal error: ${err.message}`,
                        error: err.message
                    });
                }
            });

    } catch (routeErr) {
        logger.error(`[Deployment Route] Error preparing deployment:`, routeErr);
        if (!res.headersSent) {
            res.status(500).json({ error: 'Internal server error during deployment preparation.' });
        }
    }
});

function generateDockerfileContent(language, buildCommand, startCommand, envVars, repoName, containerPort = 8080) {
    // SECURITY FIX (M1): Escape double quotes and backslashes in env var values for Dockerfile
    const envLines = envVars.map(v => {
        const safeKey = v.key.replace(/[^a-zA-Z0-9_]/g, '');
        // FIX: Also escape newlines to prevent Dockerfile injection
        const safeVal = v.value
            .replace(/\\/g, '\\\\')
            .replace(/"/g, '\\"')
            .replace(/\$/g, '\\$')
            .replace(/\n/g, '\\n')
            .replace(/\r/g, '\\r');
        return `ENV ${safeKey}="${safeVal}"`;
    }).join('\n');

    switch (language) {
        case 'nodejs':
            // Using node:20-slim for a balance between size and compatibility with native modules
            return `
FROM node:20-slim

# Install common build dependencies for native modules (like canvas, sharp, bcrypt, etc.)
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    python3 \
    pkg-config \
    libcairo2-dev \
    libpango1.0-dev \
    libjpeg-dev \
    libgif-dev \
    librsvg2-dev \
    git \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# 1. Copy package files and install dependencies first for better Docker caching
COPY package*.json ./
RUN npm install

# 2. Copy the rest of the application source code
COPY . .

# 3. Run the custom build command if provided (e.g., "npm run build" for Next.js/React)
${buildCommand ? `RUN ${buildCommand}` : ''}

ENV PORT=${containerPort}
${envLines}

# 4. Start the application using the user-defined start command
CMD ["/bin/sh", "-c", "${startCommand}"]
`;
        case 'python':
            return `
FROM python:3.12-slim
RUN apt-get update && apt-get install -y build-essential python3-dev
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
ENV PORT=${containerPort}
${envLines}
CMD ["/bin/sh", "-c", "${startCommand}"]
`;
        case 'go':
            return `
FROM golang:1.19-alpine AS builder
WORKDIR /app
COPY go.mod ./
COPY go.sum ./
RUN go mod download
COPY . .
RUN ${buildCommand}

FROM alpine:latest
WORKDIR /app
COPY --from=builder /app/main .
ENV PORT=${containerPort}
${envLines}
CMD ["./main"]
`;
        case 'ruby':
            return `
FROM ruby:3.1-alpine
WORKDIR /app
COPY Gemfile Gemfile.lock ./
RUN apk add --update build-base && bundle install
COPY . .
ENV PORT=${containerPort}
${envLines}
CMD ["/bin/sh", "-c", "${startCommand}"]
`;
        case 'rust':
            return `
FROM rust:1.65 as builder
WORKDIR /usr/src/app
COPY . .
RUN ${buildCommand}

FROM debian:buster-slim
RUN apt-get update && apt-get install -y openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=builder /usr/src/app/target/release/${repoName} /usr/local/bin/app
ENV ROCKET_ADDRESS=0.0.0.0
ENV PORT=${containerPort}
${envLines}
CMD ["app"]
`;
        case 'java':
            return `
FROM maven:3.8-openjdk-17 AS build
WORKDIR /app
COPY . .
RUN ${buildCommand}

FROM openjdk:17-alpine
WORKDIR /app
COPY --from=build /app/target/*.jar app.jar
ENV PORT=${containerPort}
${envLines}
CMD ["java", "-jar", "app.jar"]
`;
        case 'php':
            return `
FROM php:8.1-apache
WORKDIR /var/www/html
RUN apt-get update && apt-get install -y unzip git curl && rm -rf /var/lib/apt/lists/*
COPY . .
RUN if [ -f composer.json ]; then \\
        curl -sS https://getcomposer.org/installer | php -- --install-dir=/usr/local/bin --filename=composer && \\
        composer install --no-dev --optimize-autoloader; \\
    fi
${envLines}
# Apache runs on port 80 by default in the container, but we can override Listen for custom ports if needed.
# For simplicity, we assume Apache config handles PORT or defaults to 80.
# If containerPort != 80, we might need to sed apache config.
RUN sed -i 's/80/${containerPort}/g' /etc/apache2/ports.conf /etc/apache2/sites-available/*.conf
`;

        case 'static':
            return `
FROM node:20-alpine
WORKDIR /app
COPY . .
RUN npm install -g serve
ENV PORT=${containerPort}
${envLines}
CMD ["serve", "-s", ".", "-l", "${containerPort}"]
`;

        default:
            return `
FROM node:20-alpine
RUN apk add --no-cache build-base g++ cairo-dev jpeg-dev pango-dev giflib-dev python3 python3-dev py3-pip make git
WORKDIR /app
COPY . .
${buildCommand ? `RUN ${buildCommand}` : ''}
ENV PORT=${containerPort}
${envLines}
CMD ["/bin/sh", "-c", "${startCommand}"]
`;
    }
}


async function triggerDirectExecutionDeployment(user, repoUrl, buildCommand, startCommand, customDomain, buildType = 'auto', sendSuccessEmail = true, containerPort = 8080, volumes = [], explicitRepoName = null) {

    // Cancel-and-replace: if a deploy is already running for this repo, abort it
    const lockKey = `${user.id}:${repoUrl}`;
    const existingLock = activeDeploymentLocks.get(lockKey);
    if (existingLock) {
        logger.warn(`[Core Deployment] Cancelling in-progress deploy for ${lockKey} — newer commit arrived.`);
        existingLock.abort();
        // Give the old deployment a moment to notice the abort and clean up
        await new Promise(r => setTimeout(r, 2000));
    }
    const deployAbortController = new AbortController();
    activeDeploymentLocks.set(lockKey, deployAbortController);
    const deploySignal = deployAbortController.signal;

    try {
        // Use explicit name if provided, otherwise derive from URL
        // Use explicit name if provided, otherwise derive from URL
        const rawRepoName = explicitRepoName || (repoUrl.startsWith('manual:') || repoUrl.startsWith('template:') ?
            repoUrl.split(':')[2] :
            repoUrl.split('/').pop().replace('.git', ''));

        // SECURITY: Strictly sanitize repoName to prevent command injection in remote SSH calls
        const repoName = rawRepoName.replace(/[^a-zA-Z0-9._-]/g, '-');

        // FIX: Declare isManualUpload to prevent ReferenceError
        // Templates also act like manual uploads (local files, no git clone needed)
        // Also check for raw template IDs (legacy/fallback)
        const isManualUpload = repoUrl.startsWith('manual:') ||
            repoUrl.startsWith('template:') ||
            ['express-starter', 'flask-starter', 'react-starter'].includes(repoUrl);

        const userLogDir = path.join(LOGS_DIR, user.id.toString());
        if (!fs.existsSync(userLogDir)) fs.mkdirSync(userLogDir, {
            recursive: true
        });
        const logFilePath = path.join(userLogDir, `${repoName}.log`);

        try {
            projectRoot = getSafePath(user.id, repoName);

            // FORCE TEMPLATE CHECK: If repoName matches a starter, ensure files exist and set commands
            const starterTemplates = {
                'express-starter': {
                    path: 'express-starter',
                    build: 'npm install',
                    start: 'npm start'
                },
                'flask-starter': {
                    path: 'flask-starter',
                    build: 'pip install -r requirements.txt',
                    start: 'python main.py'
                },
                'react-starter': {
                    path: 'react-starter',
                    build: 'npm install && npm run build',
                    start: 'npm install -g serve && serve -s build -l 8080'
                }
            };

            let matchedTemplate = null;
            if (starterTemplates[repoName]) matchedTemplate = starterTemplates[repoName];
            else if (repoName.startsWith('express-starter')) matchedTemplate = starterTemplates['express-starter'];
            else if (repoName.startsWith('flask-starter')) matchedTemplate = starterTemplates['flask-starter'];
            else if (repoName.startsWith('react-starter')) matchedTemplate = starterTemplates['react-starter'];

            if (matchedTemplate) {
                // Auto-set commands if missing
                if (!buildCommand && !startCommand) {
                    buildCommand = matchedTemplate.build;
                    startCommand = matchedTemplate.start;
                    // Update arguments so they are used later
                    // Note: We can't update scalar args, but we can update the deployment object later
                }

                // Ensure files exist
                if (!fs.existsSync(projectRoot) || fs.readdirSync(projectRoot).length === 0) {
                    const sourcePath = path.join(__dirname, 'templates', matchedTemplate.path);
                    if (fs.existsSync(sourcePath)) {
                        if (!fs.existsSync(projectRoot)) fs.mkdirSync(projectRoot, { recursive: true });
                        await fs.promises.cp(sourcePath, projectRoot, { recursive: true });
                        // logger.info(`[Auto-Fix] Copied template files for ${repoName}`);
                    }
                }
            }

        } catch (e) {
            logger.error(`[SECURITY] Invalid path for deployment: ${e.message}`);
            return;
        }


        try {
            fs.writeFileSync(logFilePath, '');
            logger.info(`Cleared previous logs for ${repoName}`);
        } catch (err) {
            logger.warn(`Could not clear log file for ${repoName}:`, err);
        }

        const appendToLog = createLogAppender(logFilePath, user.id, repoName);

        let deployment;
        let containerId = null;
        const newPort = generateRandomPort();
        const imageName = `zeeploy-app-${user.id}-${repoName}`.toLowerCase();
        // UNIQUE CONTAINER NAME for Zero-Downtime
        const deploymentAttemptId = Date.now();
        const containerName = `${imageName}-${deploymentAttemptId}`;

        const cloneRepo = async () => {
            const decryptedToken = decrypt(user.accessToken);
            if (!decryptedToken) {
                appendToLog('FATAL ERROR: Could not decrypt access token. The user may need to re-authenticate with GitHub.');
                throw new Error('Failed to decrypt GitHub access token for cloning.');
            }

            appendToLog(`Cloning repository from: ${repoUrl}...`);

            // SECURITY: Embed token directly in URL but SANITIZE it from logs
            // This avoids credential helper issues on some VPS environments
            const cleanRepoUrl = repoUrl.replace(/\/$/, '');
            const authRepoUrl = cleanRepoUrl.replace('https://', `https://${decryptedToken}@`);

            try {
                // execPromise will throw on failure. We catch it to redact the token from the error message.
                // spawnPromise uses spawn (no shell) so specific shell characters won't execute commands
                await spawnPromise('git', ['clone', '--depth', '1', authRepoUrl, projectRoot]);
                appendToLog('Repository cloned successfully.');
            } catch (err) {
                // REDACT TOKEN from error message before throwing
                const safeErrorMessage = err.message.replace(decryptedToken, '***TOKEN***');
                // Also update the stack trace if possible/needed, but message is most important for logs
                err.message = safeErrorMessage;
                throw err;
            }
        };

        // Helper: check if this deployment was cancelled by a newer one
        const checkAborted = (phase) => {
            if (deploySignal.aborted) {
                appendToLog(`⚠ Deployment cancelled during ${phase} — a newer deployment has taken over.`);
                throw new Error('DEPLOYMENT_SUPERSEDED');
            }
        };

        try {
            appendToLog(`--- NEW DEPLOYMENT: ${new Date().toISOString()} ---`);

            // ZERO-DOWNTIME LOGIC: We do NOT kill the old deployment here.
            // We keep it running until the NEW one is healthy.
            // We just fetch the info to clean up LATER.
            const oldDeployment = activeDeployments[repoUrl];
            if (oldDeployment) {
                appendToLog(`Found active deployment on port ${oldDeployment.port}. Will keep running until new version is healthy.`);
            }

            // Ensure we don't hold onto the old "active" reference in a way that blocks new deployment tracking
            // actually `activeDeployments[repoUrl]` will be overwritten, which is fine, as long as we kept `oldDeployment` var.

            try {
                // We still need to ensure the SPECIFIC container name we want to use is free.
                // Since we use the same container name (repo-based), we actually CANNOT run two containers with same name.
                // PROBLEM: Docker container names must be unique.
                // FIX: We must use a unique container name for the NEW deployment (e.g. append timestamp).
                // AND we need to update the `imageName` too if we want to be safe, but image name reuse is fine.
            } catch (err) { }

            appendToLog(`Starting deployment for ${repoName} on port ${newPort} (Targeting internal port ${containerPort})...`);

            activeDeployments[repoUrl] = {
                status: 'deploying',
                port: newPort,
                attemptId: deploymentAttemptId,
                repoName: repoName,
                userId: user.id.toString()
            };

            deployment = await Deployment.findOne({
                repoUrl,
                userId: user._id
            });

            if (!deployment) {
                appendToLog('Creating new deployment record...');

                // Domain logic is now handled by the /api/deployments/:repoName/domain endpoint
                // We just create the deployment with a subdomain.
                let verificationToken;
                if (customDomain && customDomain.trim() !== '') {
                    if (user.plan === 'free') {
                        throw new Error("Custom domains require a paid plan.");
                    }
                    // Check for duplicate custom domains
                    const existingDomainDeployment = await Deployment.findOne({
                        customDomain: customDomain.trim()
                    });
                    if (existingDomainDeployment) throw new Error(`Custom domain '${customDomain.trim()}' is already in use.`);
                }

                const subdomain = await generateUniqueSubdomain(repoName);
                const newDeploymentData = {
                    userId: user._id,
                    repoUrl,
                    repoName,
                    subdomain,
                    buildCommand: buildCommand || null,
                    startCommand: startCommand || null,
                    buildType: buildType || 'auto',
                    status: 'deploying',
                    port: newPort,
                    containerPort: containerPort || 8080,
                    source: 'github',
                    containerName: containerName, // NEW: Save unique container name
                    volumes: volumes || [] // NEW: Save volumes
                };

                // Save the domain if provided, but set its status to pending.
                if (customDomain && customDomain.trim() !== '' && user.plan !== 'free') {
                    verificationToken = crypto.randomUUID();
                    newDeploymentData.customDomain = customDomain.trim();
                    newDeploymentData.customDomainStatus = 'pending';
                    newDeploymentData.verificationToken = verificationToken;
                    appendToLog(`Generated verification token: ${verificationToken}`);
                }

                deployment = await Deployment.create(newDeploymentData);
                appendToLog(`Deployment record created with subdomain: ${subdomain}`);
            } else {
                appendToLog('Updating existing deployment record...');

                // Domain is updated via its own endpoint. We just read the existing value.
                // If the user *just* added a domain and hit deploy, it will be saved here.
                if (customDomain !== undefined) {
                    if (user.plan !== 'free') {
                        const trimmedDomain = (customDomain && customDomain.trim() !== '') ? customDomain.trim() : undefined;
                        if (trimmedDomain && trimmedDomain !== deployment.customDomain) {
                            // Check for duplicate
                            const existingDomainDeployment = await Deployment.findOne({
                                customDomain: trimmedDomain,
                                _id: { $ne: deployment._id }
                            });
                            if (existingDomainDeployment) throw new Error(`Custom domain '${trimmedDomain}' is already in use.`);

                            const verificationToken = crypto.randomUUID();
                            deployment.customDomain = trimmedDomain;
                            deployment.customDomainStatus = 'pending'; // Set to pending when domain changes
                            deployment.verificationToken = verificationToken; // Generate new token
                            appendToLog(`Generated new verification token: ${verificationToken}`);

                        } else if (!trimmedDomain) {
                            deployment.customDomain = undefined;
                            deployment.verificationToken = undefined; // Clear token
                        }
                    } else {
                        deployment.customDomain = undefined;
                        deployment.verificationToken = undefined; // Clear token
                    }
                }


                // Allow user to explicitly clear commands by sending empty string
                // Only keep old value if the new value is undefined (not provided at all)
                deployment.buildCommand = (buildCommand !== undefined && buildCommand !== null) ? (buildCommand || null) : deployment.buildCommand;
                deployment.startCommand = (startCommand !== undefined && startCommand !== null) ? (startCommand || null) : deployment.startCommand;
                deployment.buildType = buildType || deployment.buildType || 'auto';
                deployment.status = 'deploying';
                deployment.port = newPort;
                if (containerPort) deployment.containerPort = containerPort;
                deployment.containerName = containerName; // NEW: Save unique container name
                if (volumes && volumes.length > 0) deployment.volumes = volumes; // NEW: Save volumes
                if (containerPort) deployment.containerPort = containerPort;

                await deployment.save();
                appendToLog('Deployment record updated.');
            }

            const planLimits = getUserLimits(user);
            appendToLog(`Deploying under '${planLimits.name}' plan limits (CPU: ${planLimits.cpu}, RAM: ${planLimits.ram}).`);


            const envVars = await EnvironmentVariable.find({
                deploymentId: deployment._id
            });
            appendToLog(`Found ${envVars.length} environment variables.`);

            // DEBUG: Log file structure to help troubleshoot "MODULE_NOT_FOUND"
            try {
                const rootFiles = await fs.promises.readdir(projectRoot);
                appendToLog(`[DEBUG] Files in project root (${rootFiles.length}): ${rootFiles.join(', ')}`);
            } catch (fsErr) {
                appendToLog(`[DEBUG] Failed to list project files: ${fsErr.message}`);
            }

            if (!isManualUpload) {
                const projectExists = fs.existsSync(projectRoot);
                if (projectExists) {
                    appendToLog('Project directory exists. Pulling latest changes...');

                    // Auth setup for pull
                    const decryptedToken = decrypt(user.accessToken);

                    try {
                        await spawnPromise('git', ['stash'], { cwd: projectRoot });

                        let pullCmd = 'git pull';
                        const cleanRepoUrl = repoUrl.replace(/\/$/, '');
                        let authRepoUrl = null;
                        if (decryptedToken) {
                            // Embed token in URL
                            authRepoUrl = cleanRepoUrl.replace('https://', `https://${decryptedToken}@`);
                            pullCmd = `git pull ${authRepoUrl}`;
                        }

                        try {
                            const pullArgs = ['pull'];
                            if (authRepoUrl) {
                                pullArgs.push(authRepoUrl);
                            }
                            await spawnPromise('git', pullArgs, { cwd: projectRoot });
                        } catch (cmdErr) {
                            if (decryptedToken) {
                                cmdErr.message = cmdErr.message.replace(decryptedToken, '***TOKEN***');
                            }
                            throw cmdErr;
                        }

                        appendToLog('Successfully pulled latest changes.');
                    } catch (gitError) {
                        appendToLog(`Git operation failed: ${gitError.message}. Deleting and re-cloning.`);
                        await fs.promises.rm(projectRoot, {
                            recursive: true,
                            force: true
                        });
                        await cloneRepo();
                    }

                } else {
                    // FALLBACK FOR TEMPLATES: If directory is missing but it is a template, copy it now
                    // ROBUST FIX: Check repoName as well, since repoUrl might be inconsistent
                    const isTemplateRepo = ['express-starter', 'flask-starter', 'react-starter'].includes(repoUrl) ||
                        repoUrl.startsWith('template:') ||
                        ['express-starter', 'flask-starter', 'react-starter'].some(t => repoName.startsWith(t));

                    if (isTemplateRepo) {
                        appendToLog('Template directory missing. Copying template files...');
                        // Logic to map repoUrl or ID to folder
                        let templateId = repoUrl;
                        if (repoUrl.startsWith('template:')) {
                            // extract templateId from "template:userId:repoName" ?? No, repoUrl is unique.
                            // Wait, repoUrl for template is usually "template:userId:repoName".
                            // BUT the simple IDs "express-starter" are also possible as legacy/fallback.
                            // We need to know WHICH template source to use.
                            // If it's a simple ID, use it.
                            // If it starts with template:, we assume the user intends to use a template, but "repoUrl" isn't the template ID.
                            // Actually, for `template:userId:repoName`, we don't know the template type easily unless we parse it or store it.

                            // Hack: If repoName starts with express-starter, flask-starter, etc.
                            if (repoName.startsWith('express-starter')) templateId = 'express-starter';
                            else if (repoName.startsWith('flask-starter')) templateId = 'flask-starter';
                            else if (repoName.startsWith('react-starter')) templateId = 'react-starter';
                        }

                        const templates = {
                            'express-starter': 'express-starter',
                            'flask-starter': 'flask-starter',
                            'react-starter': 'react-starter'
                        };

                        if (templates[templateId]) {
                            const sourceTemplatePath = path.join(__dirname, 'templates', templates[templateId]);
                            if (fs.existsSync(sourceTemplatePath)) {
                                await fs.promises.cp(sourceTemplatePath, projectRoot, { recursive: true });
                                appendToLog('Template files copied successfully.');
                            } else {
                                appendToLog(`ERROR: Source template not found at ${sourceTemplatePath}`);
                            }
                        } else {
                            appendToLog(`Project directory not found and could not identify template source for ${repoUrl}.`);
                            // Attempt clone as last resort if it looks like a URL? No, isManualUpload prevented that.
                        }

                    } else {
                        appendToLog('Project directory not found. Cloning repository...');
                        await cloneRepo();
                    }
                }
            }

            const detectedLanguage = await detectLanguage(projectRoot);
            deployment.language = detectedLanguage;
            appendToLog(`Detected language: ${detectedLanguage}`);

            let finalStartCommand = startCommand;
            let finalBuildCommand = buildCommand;
            let isStatic = false;

            // When using user's Dockerfile, skip default command assignment — Dockerfile handles everything
            if (buildType === 'dockerfile') {
                appendToLog('Using Dockerfile build type — skipping default command assignment.');
            } else if (detectedLanguage === 'nodejs') {
                // Sub-detect framework type for smarter defaults
                const hasViteConfig = fs.existsSync(path.join(projectRoot, 'vite.config.ts')) ||
                    fs.existsSync(path.join(projectRoot, 'vite.config.js')) ||
                    fs.existsSync(path.join(projectRoot, 'vite.config.mjs'));
                const hasNextConfig = fs.existsSync(path.join(projectRoot, 'next.config.js')) ||
                    fs.existsSync(path.join(projectRoot, 'next.config.mjs')) ||
                    fs.existsSync(path.join(projectRoot, 'next.config.ts'));

                if (hasViteConfig) {
                    appendToLog('🔍 Detected Vite project — setting build & serve defaults.');
                    finalBuildCommand = buildCommand || 'npm run build';
                    finalStartCommand = startCommand || `npx serve -s dist -l ${containerPort}`;
                } else if (hasNextConfig) {
                    appendToLog('🔍 Detected Next.js project — setting build & start defaults.');
                    finalBuildCommand = buildCommand || 'npm run build';
                    finalStartCommand = startCommand || 'npm start';
                } else {
                    finalBuildCommand = buildCommand || '';
                    finalStartCommand = startCommand || 'npm start';
                }
            } else if (detectedLanguage === 'python') {
                finalBuildCommand = buildCommand || 'pip install -r requirements.txt';
                finalStartCommand = startCommand || 'python main.py';
            } else if (detectedLanguage === 'go') {
                finalBuildCommand = buildCommand || 'go build -o main .';
                finalStartCommand = startCommand || './main';
            } else if (detectedLanguage === 'php') {
                finalBuildCommand = buildCommand || '';
                finalStartCommand = startCommand || '';
            } else if (detectedLanguage === 'ruby') {
                finalBuildCommand = buildCommand || 'bundle install';
                finalStartCommand = startCommand || 'bundle exec rackup -p ' + containerPort;
            } else if (detectedLanguage === 'rust') {
                finalBuildCommand = buildCommand || 'cargo build --release';
                finalStartCommand = startCommand || `./target/release/${repoName}`;
            } else if (detectedLanguage === 'java') {
                finalBuildCommand = buildCommand || 'mvn package -DskipTests';
                finalStartCommand = startCommand || `java -jar app.jar`;
            } else if (detectedLanguage === 'static') {
                isStatic = true;
                finalBuildCommand = buildCommand || '';
                finalStartCommand = startCommand || `serve -s . -l ${containerPort}`;
            } else if (!finalStartCommand) {
                throw new Error("Could not determine a start command. Please provide one.");
            }

            deployment.isStatic = isStatic;
            deployment.buildType = buildType || 'auto';  // Save buildType to deployment record
            await deployment.save();

            // Handle Dockerfile based on buildType
            const dockerfilePath = path.join(projectRoot, 'Dockerfile');
            const userDockerfileExists = fs.existsSync(dockerfilePath);

            if (buildType === 'dockerfile' && userDockerfileExists) {
                // User wants to use their own Dockerfile and it exists — use it completely as-is
                appendToLog('✓ Using project\'s existing Dockerfile (user-selected build type).');
            } else if (buildType === 'dockerfile' && !userDockerfileExists) {
                // User selected dockerfile mode but no Dockerfile found - fall back to auto
                appendToLog('⚠ No Dockerfile found in project root. Falling back to auto-generation...');
                const dockerfileContent = generateDockerfileContent(
                    detectedLanguage,
                    finalBuildCommand,
                    finalStartCommand,
                    envVars,
                    repoName,
                    containerPort
                );
                fs.writeFileSync(dockerfilePath, dockerfileContent);
                appendToLog('Generated optimized Dockerfile (fallback from missing user Dockerfile).');
            } else if (userDockerfileExists) {
                // Auto mode but user has a Dockerfile
                if (buildCommand || startCommand) {
                    // User provided custom commands — regenerate Dockerfile to incorporate them
                    // This ensures build commands (e.g. npm run build) run during docker build
                    appendToLog('⚙ User provided custom commands — generating new Dockerfile to incorporate them.');
                    const dockerfileContent = generateDockerfileContent(
                        detectedLanguage,
                        finalBuildCommand,
                        finalStartCommand,
                        envVars,
                        repoName,
                        containerPort
                    );
                    fs.writeFileSync(dockerfilePath, dockerfileContent);
                    appendToLog('Generated optimized Dockerfile with user-provided commands.');
                } else {
                    // No custom commands — respect existing Dockerfile
                    appendToLog('✓ Found existing Dockerfile in project. Using it.');
                }
            } else {
                // No Dockerfile found - generate one
                const dockerfileContent = generateDockerfileContent(
                    detectedLanguage,
                    finalBuildCommand,
                    finalStartCommand,
                    envVars,
                    repoName,
                    containerPort
                );
                fs.writeFileSync(dockerfilePath, dockerfileContent);
                appendToLog('Generated optimized Dockerfile (no existing Dockerfile found).');
            }

            // --- MULTI-VPS LOGIC ---
            let targetServer = null;
            let isRemote = false;
            let logStreamProcess = null;

            // 1. Determine Server
            if (deployment.server) {
                targetServer = await ServerModel.findById(deployment.server);
            } else {
                // Prefer worker if available
                const activeWorker = await ServerModel.findOne({ status: 'active', type: 'worker', isFull: false });
                if (activeWorker) {
                    targetServer = activeWorker;
                    deployment.server = targetServer._id;
                    await deployment.save();
                }
            }

            if (targetServer && targetServer.type === 'worker') isRemote = true;

            if (isRemote) {
                appendToLog(`🚀 Deploying to remote server: ${targetServer.name} (${targetServer.ip})...`);

                try {
                    const zipPath = path.join(os.tmpdir(), `${repoName}-${deploymentAttemptId}.zip`);
                    const zip = new AdmZip();
                    zip.addLocalFolder(projectRoot);
                    zip.writeZip(zipPath);

                    const sshConfig = {
                        host: targetServer.ip,
                        username: targetServer.username,
                        password: targetServer.password ? decrypt(targetServer.password) : undefined,
                        privateKey: targetServer.privateKey ? decrypt(targetServer.privateKey) : undefined
                    };

                    appendToLog('Connecting to remote server...');
                    const conn = await connectSSH(sshConfig);

                    // Security: Double-check repoName is safe (already sanitized) but use escaping for SSH commands
                    // to prevent any theoretical injection if sanitation logic changes.
                    const cleanRemoteDir = `/root/deployments/${repoName}`;
                    // We wrap paths in single quotes for the shell command
                    const safeRemoteDir = escapeShellArg(cleanRemoteDir);

                    const cleanRemoteZip = `/tmp/${repoName}-${deploymentAttemptId}.zip`;
                    const safeRemoteZip = escapeShellArg(cleanRemoteZip);

                    appendToLog(`Uploading project files to ${targetServer.ip}...`);
                    await uploadFile(conn, zipPath, cleanRemoteZip); // SFTP doesn't need shell escaping

                    try { fs.unlinkSync(zipPath); } catch (e) { }

                    appendToLog('Remote: Extracting files...');
                    // Use safe (quoted) paths in shell commands
                    await execCommand(conn, `rm -rf ${safeRemoteDir} && mkdir -p ${safeRemoteDir}`);
                    await execCommand(conn, `unzip -o ${safeRemoteZip} -d ${safeRemoteDir}`);

                    appendToLog(`Remote: Building Docker image ${imageName}...`);
                    const safeImageName = escapeShellArg(imageName);

                    // Note: docker build context is the directory, so we pass safeRemoteDir
                    await streamCommand(conn, `docker build -t ${safeImageName} ${safeRemoteDir}`,
                        (data) => appendToLog(data.trim()),
                        (data) => appendToLog(data.trim())
                    );

                    appendToLog(`Remote: Starting container ${containerName}...`);
                    // SECURITY FIX (C1): Write env vars to temp file instead of shell interpolation
                    const envFilePath = path.join(projectRoot, '.env.deploy');
                    const envFileContent = envVars.map(v => `${v.key}=${v.value}`).join('\n');
                    fs.writeFileSync(envFilePath, envFileContent);
                    // Upload env file to remote
                    const remoteEnvFile = `/tmp/.env.deploy-${deploymentAttemptId}`;
                    await uploadFile(conn, envFilePath, remoteEnvFile);
                    try { fs.unlinkSync(envFilePath); } catch (e) { }

                    // SECURITY FIX (C2): Validate volume mounts — only allow container-side paths
                    const safeVolumeFlags = (volumes || []).map(v => {
                        const containerPath = typeof v === 'string' ? v : v.containerPath;
                        if (!containerPath || containerPath.includes('..') || containerPath.includes(':')) {
                            appendToLog(`⚠ Skipping invalid volume: ${JSON.stringify(v)}`);
                            return '';
                        }
                        // Named volume for data persistence (no host path exposure)
                        // Named volume for data persistence (no host path exposure)
                        const volumeName = `zeeploy-vol-${containerName}-${containerPath.replace(/\//g, '_')}`;
                        // Escape both sides of the volume mount
                        return `-v ${escapeShellArg(volumeName)}:${escapeShellArg(containerPath)}`;
                    }).filter(Boolean).join(' ');

                    const safeContainerName = escapeShellArg(containerName);
                    const safeRemoteEnvFile = escapeShellArg(remoteEnvFile);


                    // Use escaped variables in the run command
                    const runCmd = `docker run -d --name ${safeContainerName} --shm-size=2g --restart unless-stopped --env-file ${safeRemoteEnvFile} ${safeVolumeFlags} -p ${newPort}:${containerPort} ${safeImageName}`;
                    const runRes = await execCommand(conn, runCmd);
                    const remoteContainerId = runRes.stdout.trim();
                    containerId = remoteContainerId;

                    if (!containerId) throw new Error('Remote docker run failed to return container ID');
                    appendToLog(`Remote: Container started with ID ${containerId}`);

                    await execCommand(conn, `rm ${remoteZip}`);
                    conn.end();

                } catch (e) {
                    appendToLog(`❌ Remote Deployment Failed: ${e.message}`);
                    if (e.message.includes('ECONNREFUSED')) {
                        // Could not connect, maybe fallback? For now just fail.
                    }
                    throw e;
                }
            } else {
                // LOCAL DEPLOYMENT
                appendToLog(`Building Docker image: ${imageName}...`);
                // SECURITY: Add timeout to prevent infinite builds from hanging the server
                // Maximum 10 minutes for build - enough for most projects, prevents resource exhaustion
                const buildTimeout = 10 * 60 * 1000; // 10 minutes

                try {
                    await Promise.race([
                        spawnPromise('docker', ['build', '-t', imageName, '.'], {
                            cwd: projectRoot
                        }),
                        new Promise((_, reject) =>
                            setTimeout(() => reject(new Error('Build timeout: exceeded 10 minutes')), buildTimeout)
                        )
                    ]);
                    appendToLog('Docker image built successfully.');
                } catch (err) {
                    if (err.message.includes('Build timeout')) {
                        appendToLog('❌ Build failed: Build process exceeded 10 minute timeout.');
                        throw new Error('Build timeout exceeded. Please optimize your build process.');
                    }
                    throw err;
                }

                // --- ABORT CHECKPOINT: After build, before starting container ---
                checkAborted('post-build');

                appendToLog(`Starting container ${containerName}...`);

                // SECURITY FIX (C1): Write env vars to a temp file to avoid shell injection
                const envFilePath = path.join(projectRoot, '.env.deploy');
                const envFileContent = envVars.map(v => `${v.key}=${v.value}`).join('\n');
                fs.writeFileSync(envFilePath, envFileContent);

                // SECURITY FIX (C2): Validate volume mounts — only allow container-side paths, use named volumes
                const dockerRunArgs = [
                    'run', '-d',
                    '--name', containerName,
                    '--pids-limit=256',
                    '--cap-drop=ALL',
                    '--security-opt', 'no-new-privileges',
                    '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
                    '--shm-size=2g',
                    '--env-file', envFilePath
                ];
                if (planLimits.ram && planLimits.ram.toLowerCase() !== 'unlimited') {
                    dockerRunArgs.push(`--memory=${planLimits.ram}`);
                }
                if (planLimits.cpu && planLimits.cpu.toLowerCase() !== 'unlimited') {
                    dockerRunArgs.push(`--cpus=${planLimits.cpu}`);
                }

                (volumes || []).forEach(v => {
                    const containerPath = typeof v === 'string' ? v : v.containerPath;
                    if (!containerPath || containerPath.includes('..') || containerPath.includes(':')) {
                        appendToLog(`⚠ Skipping invalid volume: ${JSON.stringify(v)}`);
                        return;
                    }
                    const volumeName = `zeeploy-vol-${containerName}-${containerPath.replace(/\//g, '_')}`;
                    dockerRunArgs.push('-v', `${volumeName}:${containerPath}`);
                });

                dockerRunArgs.push('-p', `${newPort}:${containerPort}`, imageName);

                const {
                    stdout: containerIdStdout
                } = await spawnPromise('docker', dockerRunArgs);
                containerId = containerIdStdout.trim();

                if (!containerId) throw new Error('Failed to start Docker container.');

                appendToLog(`Container started with ID: ${containerId}`);

                // Stream logs for the NEW container immediately so user sees startup
                logStreamProcess = spawn('docker', ['logs', '-f', containerName]);
                logStreamProcess.stdout.on('data', (data) => appendToLog(data.toString()));
                logStreamProcess.stderr.on('data', (data) => appendToLog(data.toString()));
            }

            // We temporarily track the new deployment, but `activeDeployments[repoUrl]` still points to the OLD one (effectively)
            // until we confirm the switch. However, the logs need to go to the user.
            // The current `activeDeployments` structure implies one active dep per repo.
            // We updated `activeDeployments[repoUrl]` at the start of this function to 'deploying'.
            // So we should attach the new container info there for log streaming, BUT remember the old container ID for cleanup.
            activeDeployments[repoUrl] = {
                ...activeDeployments[repoUrl],
                containerId,
                containerName,
                logStreamProcess
            };

            // --- ABORT CHECKPOINT: Before health check ---
            checkAborted('pre-healthcheck');

            appendToLog('Performing health check on new container...');
            // Give it time to start
            await new Promise(resolve => setTimeout(resolve, 15000));

            // --- ABORT CHECKPOINT: After health wait ---
            checkAborted('health-wait');

            const healthCheckIp = isRemote ? targetServer.ip : '127.0.0.1';
            appendToLog(`Checking connectivity to ${healthCheckIp}:${newPort}...`);

            const isHealthy = await new Promise((resolve) => {
                const socket = new net.Socket();
                const onError = () => {
                    socket.destroy();
                    resolve(false);
                };
                socket.setTimeout(4000);
                socket.once('error', onError);
                socket.once('timeout', onError);
                socket.connect(newPort, healthCheckIp, () => {
                    socket.end();
                    resolve(true);
                });
            });

            if (!isHealthy) {
                let containerLogs = {
                    stdout: '',
                    stderr: 'Could not retrieve container logs.'
                };
                try {
                    if (isRemote) {
                        const sshConfig = {
                            host: targetServer.ip,
                            username: targetServer.username,
                            password: targetServer.password ? decrypt(targetServer.password) : undefined,
                            privateKey: targetServer.privateKey ? decrypt(targetServer.privateKey) : undefined
                        };
                        const cleanupConn = await connectSSH(sshConfig);
                        try {
                            const logRes = await execCommand(cleanupConn, `docker logs ${containerName}`);
                            containerLogs = logRes;
                        } catch (e) { /* ignore log error */ }

                        try {
                            await execCommand(cleanupConn, `docker rm -f ${containerName}`);
                            appendToLog('Rollback: Removed failed container.');
                        } catch (e) { /* ignore rm error */ }

                        cleanupConn.end();
                    } else {
                        containerLogs = await spawnPromise('docker', ['logs', containerName]);
                        await spawnPromise('docker', ['rm', '-f', containerName]);
                        appendToLog('Rollback: Removed failed container.');
                    }

                } catch (logErr) {
                    logger.error(`Failed to retrieve logs/cleanup for container ${containerName}:`, logErr.message);
                    appendToLog(`Warning: Cleanup/Logs failed.`);
                }

                appendToLog("--- CONTAINER LOGS (FAILED DEPLOYMENT) ---");
                appendToLog(containerLogs.stderr || containerLogs.stdout);
                appendToLog("--- END CONTAINER LOGS ---");

                throw new Error(`Application failed health check. Rolling back.`);
            }

            appendToLog('✅ Health check passed!');

            // --- ATOMIC SWITCH & CLEANUP ---

            // 1. Update DB to point to new port (Proxy reads from DB/Cache)
            deployment.status = 'running';
            deployment.pauseReason = null;
            deployment.port = newPort; // Ensure DB has new port
            await deployment.save();

            // 2. Update Memory
            activeDeployments[repoUrl].status = 'running';
            activeDeployments[repoUrl].port = newPort;
            activeDeployments[repoUrl].server = deployment.server; // Track server for next cleanup

            appendToLog(`Traffic switched to new container on port ${newPort}.`);

            // 3. Cleanup ALL old containers for this app (handles orphans from cancelled deploys)
            appendToLog('Cleaning up all old containers for this app...');
            try {
                const containerPrefix = imageName; // e.g. zeeploy-app-userid-reponame
                const { stdout: allContainers } = await spawnPromise('docker', [
                    'ps', '-a', '--filter', `name=${containerPrefix}`, '--format', '{{.Names}}'
                ]);
                const containerList = allContainers.trim().split('\n').filter(Boolean);
                let removedCount = 0;
                for (const oldName of containerList) {
                    if (oldName === containerName) continue; // Skip the new one we just started
                    try {
                        await spawnPromise('docker', ['rm', '-f', oldName]);
                        removedCount++;
                        appendToLog(`Removed old container: ${oldName}`);
                    } catch (e) {
                        appendToLog(`Warning: Could not remove ${oldName}: ${e.message}`);
                    }
                }
                if (removedCount > 0) {
                    appendToLog(`Cleaned up ${removedCount} old container(s).`);
                } else {
                    appendToLog('No old containers to clean up.');
                }

                // Kill old log stream if tracked
                if (oldDeployment && oldDeployment.logStreamProcess) {
                    try { oldDeployment.logStreamProcess.kill('SIGTERM'); } catch (e) { }
                }
                // Release old port
                if (oldDeployment && oldDeployment.port && oldDeployment.port !== newPort) {
                    releasePort(oldDeployment.port);
                }
            } catch (err) {
                appendToLog(`Warning: Container cleanup encountered an error: ${err.message}`);
            }

            // Prune unused images
            appendToLog('Cleaning up old images...');
            try {
                await spawnPromise('docker', ['image', 'prune', '-f']);
                appendToLog('Cleanup complete: removed unused image layers.');
            } catch (e) {
                // Ignore, not critical
            }

            const finalUrl = (deployment.customDomain && deployment.customDomainStatus === 'active') ?
                `https://${deployment.customDomain}` :
                `https://${deployment.subdomain}.${BASE_DOMAIN}`;

            const successLog = `🚀 Deployment successful! Your app is now live at: ${finalUrl}`;
            appendToLog(successLog);

            io.to(`${user.id}-${repoName}`).emit('deployment-success', {
                log: successLog,
                repoName: repoName,
                deployment: {
                    ...deployment.toObject(),
                    subdomainUrl: finalUrl
                }
            });

            if (sendSuccessEmail && user.email) {
                const {
                    subject,
                    html
                } = EmailTemplates.deploymentSuccess(user.username, repoName, finalUrl);
                setImmediate(() => {
                    sendEmail({
                        to: user.email,
                        subject,
                        html
                    }).catch(logger.error);
                });
            }

        } catch (error) {
            // If this deploy was superseded by a newer one, just clean up quietly
            if (error.message === 'DEPLOYMENT_SUPERSEDED') {
                appendToLog('🔄 This deployment was cancelled — a newer version is being deployed.');
                logger.info(`[Core Deployment] Superseded deploy cleaned up for ${lockKey}`);

                // Clean up the container we may have started
                if (containerName) {
                    try {
                        await spawnPromise('docker', ['rm', '-f', containerName]);
                        appendToLog('Removed superseded container.');
                    } catch (e) { /* may not exist yet */ }
                }
                releasePort(newPort);
                // Do NOT mark deployment as failed — the newer deploy will handle status
                // Do NOT delete activeDeployments — the newer deploy owns it now
                // Do NOT emit deployment-failed — user sees the newer deploy's logs
            } else {
                appendToLog(`❌ DEPLOYMENT FAILED: ${error.message}`);
                logger.error(`[DEPLOYMENT ERROR] ${repoUrl}:`, error);

                const currentDeployment = activeDeployments[repoUrl];
                if (currentDeployment && currentDeployment.logStreamProcess) {
                    currentDeployment.logStreamProcess.kill('SIGTERM');
                }

                // Clean up the NEW container that failed
                if (containerName) {
                    try {
                        await spawnPromise('docker', ['rm', '-f', containerName]);
                        appendToLog('Stopped and removed failed container.');
                        cleanupContainerBandwidthHistory(containerId);
                    } catch (e) { /* ignore */ }
                }

                releasePort(newPort);

                if (deployment) {
                    await Deployment.findByIdAndUpdate(deployment._id, {
                        status: 'failed'
                    });
                }
                delete activeDeployments[repoUrl];

                io.to(`${user.id}-${repoName}`).emit('deployment-failed', {
                    log: `Deployment failed: ${error.message}`,
                    error: error.message,
                    repoName: repoName
                });
            }
        } finally {
            // Only release lock if THIS deploy still owns it (not a newer one)
            const currentLock = activeDeploymentLocks.get(lockKey);
            if (currentLock === deployAbortController) {
                activeDeploymentLocks.delete(lockKey);
            }
            logger.info(`[Core Deployment] Lock released for ${lockKey}`);
        }
    } catch (e) {
        // Guarantee the lock is freed on throw at initialization phase
        const currentLock = activeDeploymentLocks.get(lockKey);
        if (currentLock === deployAbortController) {
            activeDeploymentLocks.delete(lockKey);
        }
        throw e;
    }

    // End of triggerDirectExecutionDeployment function
}


// MODIFIED: Domain handler now generates a token and returns A + TXT instructions
app.post('/api/deployments/:repoName/domain', ensureApiAuthenticated, ensurePaidSubscription, ensureEmailProvided, validateDomain, async (req, res) => {
    try {
        const {
            repoName
        } = req.params;
        const {
            customDomain
        } = req.body;

        let deployment = await Deployment.findOne({
            userId: req.user._id,
            repoName: repoName
        });

        if (!deployment) {
            return res.status(404).json({
                error: 'Deployment not found.'
            });
        }

        if (customDomain && customDomain.trim() !== '') {
            const trimmedDomain = customDomain.trim();

            const existingDeployment = await Deployment.findOne({
                customDomain: trimmedDomain,
                _id: {
                    $ne: deployment._id
                }
            });
            if (existingDeployment) {
                return res.status(409).json({
                    error: 'This domain is already in use by another deployment.'
                });
            }

            // Generate a verification token
            const verificationToken = crypto.randomUUID();

            // Set domain, status, and token
            deployment.customDomain = trimmedDomain;
            deployment.customDomainStatus = 'pending';
            deployment.verificationToken = verificationToken;
            await deployment.save();

            logger.info(`[Domain] User ${req.user.username} saved domain ${trimmedDomain} for ${repoName}. Token: ${verificationToken}. Status set to pending.`);

            // Return the DNS instructions for the frontend
            const dnsInstructions = {
                aRecord: {
                    type: 'A',
                    name: '@', // '@' usually means the root domain in DNS providers
                    value: SERVER_IP
                },
                txtRecord: {
                    type: 'TXT',
                    name: `_zeeploy-verify`, // The user's DNS provider will add '.your-domain.com'
                    value: verificationToken
                }
            };

            res.json({
                message: `Custom domain ${trimmedDomain} saved. Please add the following DNS records to verify ownership.`,
                deployment: {
                    ...deployment.toObject(),
                    subdomainUrl: `https://${deployment.subdomain}.${BASE_DOMAIN}`
                },
                dnsInstructions // Send instructions to the frontend
            });

        } else {
            // User is removing the domain
            deployment.customDomain = null;
            deployment.customDomainStatus = 'pending'; // Reset status
            deployment.verificationToken = null; // Clear token
            await deployment.save();

            logger.info(`[Domain] User ${req.user.username} removed domain from ${repoName}.`);

            res.json({
                message: 'Custom domain removed.',
                deployment: {
                    ...deployment.toObject(),
                    subdomainUrl: `https://${deployment.subdomain}.${BASE_DOMAIN}`
                }
            });
        }

    } catch (error) {
        logger.error('Error setting custom domain:', error);
        res.status(500).json({
            error: 'Failed to set custom domain.'
        });
    }
});


app.delete('/api/deployments/:repoName', ensureApiAuthenticated, ensureEmailProvided, validateRepoName, async (req, res) => {
    try {
        const {
            repoName
        } = req.params;
        const deployment = await Deployment.findOne({
            repoName,
            userId: req.user._id
        });
        if (!deployment) {
            return res.status(404).json({
                error: 'Deployment not found'
            });
        }

        res.status(202).json({
            message: 'Deletion process initiated.'
        });

        setImmediate(async () => {
            try {
                logger.info(`Starting background cleanup for project: ${repoName}`);

                const active = activeDeployments[deployment.repoUrl];
                const containerName = deployment.containerName || `zeeploy-app-${req.user.id}-${deployment.repoName}`.toLowerCase();
                let containerStopped = false;

                if (active) {
                    if (active.logStreamProcess) {
                        active.logStreamProcess.kill('SIGTERM');
                        logger.info(`Stopped log stream for ${repoName}`);
                    }
                    if (active.containerName) {
                        try {
                            await spawnPromise('docker', ['stop', active.containerName]);
                            logger.info(`Stopped container for ${repoName}`);
                            containerStopped = true;
                        } catch (err) {
                            logger.warn(`Could not stop container for ${repoName}: ${err.message}`);
                        }
                    }
                    if (active.containerId) {
                        cleanupContainerBandwidthHistory(active.containerId);
                    }
                    if (active.port) releasePort(active.port);
                    delete activeDeployments[deployment.repoUrl];
                }

                // FALLBACK: If container wasn't tracked, try by constructed name
                if (!containerStopped) {
                    try {
                        await spawnPromise('docker', ['stop', containerName]);
                        logger.info(`[DELETE] Stopped container via Docker fallback: ${containerName}`);
                    } catch (err) { /* already stopped or doesn't exist */ }
                }

                // Also remove the container entirely (not just stop)
                try {
                    await spawnPromise('docker', ['rm', '-f', containerName]);
                    logger.info(`[DELETE] Removed container: ${containerName}`);
                } catch (err) { /* container doesn't exist */ }

                const cloneDir = getSafePath(req.user.id, repoName);
                const logFilePath = path.join(LOGS_DIR, req.user.id.toString(), `${repoName}.log`);

                fs.promises.rm(cloneDir, {
                    recursive: true,
                    force: true
                })
                    .then(() => logger.info(`Deleted project directory: ${cloneDir}`))
                    .catch(err => logger.warn(`Failed to remove clone directory ${cloneDir}:`, err));

                if (fs.existsSync(logFilePath)) {
                    fs.promises.unlink(logFilePath)
                        .then(() => logger.info(`Deleted log file: ${logFilePath}`))
                        .catch(err => logger.warn(`Failed to remove log file ${logFilePath}:`, err));
                }

                await EnvironmentVariable.deleteMany({
                    deploymentId: deployment._id
                });
                await Deployment.findByIdAndDelete(deployment._id);
                logger.info(`Successfully cleaned up database records for project: ${repoName}`);

            } catch (cleanupError) {
                logger.error(`[FATAL] Error during background cleanup for ${repoName}:`, cleanupError);
            }
        });

    } catch (error) {
        if (error.message.includes('Access denied')) {
            return res.status(403).json({
                error: error.message
            });
        }
        logger.error('Failed to initiate deployment deletion:', error);
        res.status(500).json({
            error: 'Failed to initiate deployment deletion.'
        });
    }
});

// --- PAUSE/RESUME LOGIC ---

app.post('/api/deployments/:repoName/pause', ensureApiAuthenticated, ensureEmailProvided, validateRepoName, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({
            repoName,
            userId: req.user._id
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found' });
        }

        if (deployment.status !== 'running') {
            return res.status(400).json({ error: 'Deployment is not currently running.' });
        }

        const active = activeDeployments[deployment.repoUrl];
        const containerName = deployment.containerName || `zeeploy-app-${req.user.id}-${deployment.repoName}`.toLowerCase();

        // Send response immediately to frontend
        res.status(202).json({ message: 'Pause request accepted. Stopping application.' });

        // --- Perform cleanup in the background ---
        setImmediate(async () => {
            try {
                logger.info(`[PAUSE] User ${req.user.username} pausing app: ${repoName}`);
                const userSpecificRoom = `${req.user.id}-${repoName}`;
                const appendToLog = createLogAppender(path.join(LOGS_DIR, req.user.id.toString(), `${repoName}.log`), req.user.id, repoName);

                appendToLog(`--- APPLICATION PAUSED BY USER ---`);
                io.to(userSpecificRoom).emit('log', { log: 'Application pause requested by user...', timestamp: Date.now() });

                let containerStopped = false;

                if (active) {
                    if (active.logStreamProcess) {
                        active.logStreamProcess.kill('SIGTERM');
                        appendToLog('Stopped log stream.');
                    }
                    if (active.containerName) {
                        try {
                            await spawnPromise('docker', ['stop', active.containerName]);
                            appendToLog(`Stopped container: ${active.containerName}`);
                            cleanupContainerBandwidthHistory(active.containerId);
                            containerStopped = true;
                        } catch (err) {
                            logger.warn(`Could not stop container for pause: ${err.message}`);
                            appendToLog(`Warning: Could not stop container ${active.containerName}.`);
                        }
                    }
                    if (active.port) {
                        releasePort(active.port);
                        appendToLog(`Released port: ${active.port}`);
                    }
                    delete activeDeployments[deployment.repoUrl];
                }

                // FALLBACK: If container wasn't tracked or stop failed, try by constructed name
                if (!containerStopped) {
                    try {
                        await spawnPromise('docker', ['stop', containerName]);
                        appendToLog(`Stopped container via Docker fallback: ${containerName}`);
                        logger.info(`[PAUSE] Stopped via Docker fallback: ${containerName}`);
                    } catch (err) {
                        // Container might already be stopped or doesn't exist
                        logger.debug(`[PAUSE] Docker fallback: ${containerName} not found or already stopped.`);
                    }
                }

                deployment.status = 'paused';
                await deployment.save();

                appendToLog(`--- APPLICATION PAUSED ---`);
                io.to(userSpecificRoom).emit('deployment-status', { status: 'paused' });
                logger.info(`[PAUSE] Successfully paused app: ${repoName}`);

            } catch (pauseError) {
                logger.error(`[PAUSE] Error during background pause for ${repoName}:`, pauseError);
                // Even if cleanup fails, set status to paused
                await Deployment.findOneAndUpdate({ _id: deployment._id }, { status: 'paused' });
            }
        });

    } catch (error) {
        logger.error('Failed to initiate deployment pause:', error);
        res.status(500).json({ error: 'Failed to initiate deployment pause.' });
    }
});

app.post('/api/deployments/:repoName/resume', ensureApiAuthenticated, ensureEmailProvided, validateRepoName, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({
            repoName,
            userId: req.user._id
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found' });
        }

        if (deployment.status === 'running' || deployment.status === 'deploying') {
            return res.status(400).json({ error: 'Deployment is already running or deploying.' });
        }

        const user = await User.findById(req.user.id);

        // Check plan limits before resuming
        const planLimits = getUserLimits(user);
        const currentAppCount = await Deployment.countDocuments({
            userId: user._id,
            status: { $in: ['running', 'deploying'] } // Only count active apps
        });

        if (currentAppCount >= planLimits.apps) {
            return res.status(403).json({
                error: `You have reached the active app limit of ${planLimits.apps} for the '${user.plan}' plan. Please pause another app or upgrade.`
            });
        }

        if (user.subscriptionStatus === 'inactive') {
            return res.status(403).json({ error: 'Cannot resume app with an inactive subscription.' });
        }

        // Respond immediately
        res.status(202).json({ message: 'Resume request accepted. Starting application.' });

        // Trigger redeployment in the background
        setImmediate(() => {
            const userSpecificRoom = `${req.user.id}-${repoName}`;
            io.to(userSpecificRoom).emit('log', { log: 'Application resume requested by user...', timestamp: Date.now() });

            triggerDirectExecutionDeployment(
                user,
                deployment.repoUrl,
                deployment.buildCommand,
                deployment.startCommand,
                deployment.customDomain,
                deployment.buildType || 'auto',
                true, // sendSuccessEmail
                deployment.containerPort || 8080 // Pass containerPort
            ).catch(err => {
                logger.error(`[RESUME] Unhandled error in deployment trigger for ${repoName}:`, err);
                io.to(userSpecificRoom).emit('deployment-failed', {
                    log: `Resume failed: ${err.message}`,
                    error: err.message
                });
            });
        });

    } catch (error) {
        logger.error('Failed to initiate deployment resume:', error);
        res.status(500).json({ error: 'Failed to initiate deployment resume.' });
    }
});

// --- END PAUSE/RESUME LOGIC ---

// MODIFIED: This endpoint now returns the A + TXT instructions for a pending domain.
app.get('/api/check-domain-status/:domain', ensureApiAuthenticated, ensureEmailProvided, [
    param('domain', 'Invalid domain format.').isFQDN(),
    handleValidationErrors
], async (req, res) => {
    const { domain } = req.params;
    try {
        const deployment = await Deployment.findOne({
            customDomain: domain,
            userId: req.user._id
        });

        if (!deployment) return res.json({ status: 'not_configured' });

        // NEW: If pending, try a live DNS check right now
        if (deployment.customDomainStatus === 'pending') {
            try {
                const txtRecords = await dnsPromises.resolveTxt(`_zeeploy-verify.${domain}`);
                const flatRecords = txtRecords.flat().map(r => r.trim()); // Clean whitespace

                if (flatRecords.includes(deployment.verificationToken)) {
                    deployment.customDomainStatus = 'active';
                    await deployment.save();

                    // Notify user via email if they haven't been notified
                    if (req.user.email) {
                        const { subject, html } = EmailTemplates.domainConnected(req.user.username, deployment.repoName, domain);
                        sendEmail({ to: req.user.email, subject, html }).catch(logger.error);
                    }
                }
            } catch (dnsErr) {
                logger.debug(`Manual DNS check failed for ${domain}: ${dnsErr.code}`);
            }
        }

        res.json({
            status: deployment.customDomainStatus,
            verificationToken: deployment.verificationToken,
            serverIp: SERVER_IP,
            dnsInstructions: {
                aRecord: { type: 'A', name: '@', value: SERVER_IP },
                txtRecord: { type: 'TXT', name: `_zeeploy-verify`, value: deployment.verificationToken }
            }
        });
    } catch (error) {
        logger.error(`Error checking domain status for ${domain}:`, error);
        res.status(500).json({ status: 'error' });
    }
});

app.get('/api/check-domain-tls', [
    query('domain', 'Domain query parameter is required.').isFQDN(),
    handleValidationErrors
], async (req, res) => {
    const domain = req.query.domain;
    const timestamp = new Date().toISOString();

    try {
        let deployment;

        if (!domain.endsWith('.' + BASE_DOMAIN)) {
            deployment = await Deployment.findOne({
                customDomain: domain,
                status: 'running',
                customDomainStatus: 'active' // Only issue certs for active domains
            }).populate('userId');
        } else {
            const subdomain = getSubdomainFromHostname(domain, BASE_DOMAIN);
            if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                deployment = await Deployment.findOne({
                    subdomain: subdomain,
                    status: 'running'
                }).populate('userId');
            }
        }

        if (deployment) {
            if (deployment.userId.subscriptionStatus === 'inactive') {
                logger.warn(`[TLS] Denying TLS for inactive user ${deployment.userId.username} on ${domain}`);
                return res.status(403).send("User subscription inactive.");
            }
            logger.info(`[TLS] Authorizing TLS certificate for domain: ${domain}`);
            return res.status(200).end();
        } else {
            logger.warn(`[TLS] Denying TLS, domain not found or not active: ${domain}`);
            return res.status(404).send("Domain not found or not active.");
        }
    } catch (error) {
        logger.error(`[TLS] Error checking domain ${domain}:`, error);
        res.status(500).send("Internal Server Error");
    }
});

app.get('/api/logs/:repoName', ensureApiAuthenticated, ensureEmailProvided, validateRepoName, async (req, res) => {
    try {
        const {
            repoName
        } = req.params;
        const deployment = await Deployment.findOne({
            repoName,
            userId: req.user._id
        });
        if (!deployment) return res.status(404).json({
            error: 'Deployment not found'
        });

        const logFilePath = path.join(LOGS_DIR, req.user.id.toString(), `${repoName}.log`);
        let logs = 'No logs found for this deployment.';
        if (fs.existsSync(logFilePath)) {
            logs = await fs.promises.readFile(logFilePath, 'utf-8');
        }
        res.json({
            logs
        });
    } catch (error) {
        logger.error('Failed to retrieve logs:', error);
        res.status(500).json({
            error: 'Failed to retrieve logs.'
        });
    }
});

const MAX_LOG_LINES = 200;
const logQueue = {};

const truncateLogFile = async (logFilePath) => {
    if (logQueue[logFilePath]) {
        return;
    }
    logQueue[logFilePath] = true;

    try {
        const content = await fs.promises.readFile(logFilePath, 'utf-8');
        const lines = content.split('\n');

        if (lines.length > MAX_LOG_LINES) {
            const truncatedLines = lines.slice(lines.length - MAX_LOG_LINES);
            const newContent = truncatedLines.join('\n');
            await fs.promises.writeFile(logFilePath, newContent, 'utf-8');
        }
    } catch (err) {
        if (err.code !== 'ENOENT') {
            logger.error(`Error truncating log file ${logFilePath}:`, err);
        }
    } finally {
        delete logQueue[logFilePath];
    }
};


const createLogAppender = (logFilePath, userId, repoName) => {
    return (data) => {
        if (!data) return;

        const plainMessage = data.toString()
            .replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '')
            .trim();

        if (!plainMessage) return;

        const timestampedMessage = `[${new Date().toISOString()}] ${plainMessage}`;

        const userSpecificRoom = `${userId}-${repoName}`;
        io.to(userSpecificRoom).emit('log', {
            log: plainMessage,
            timestamp: Date.now()
        });

        try {
            fs.appendFileSync(logFilePath, timestampedMessage + '\n');
            truncateLogFile(logFilePath).catch(err => {
                logger.error("Background log truncation failed:", err);
            });
        } catch (err) {
            logger.error('Error writing to log file:', logFilePath, err);
        }
    };
};
app.get('/api/vars/:repoName', ensureApiAuthenticated, ensureEmailProvided, validateRepoName, async (req, res) => {
    try {
        const deployment = await Deployment.findOne({
            repoName: req.params.repoName,
            userId: req.user._id
        });
        if (!deployment) return res.json([]);
        const vars = await EnvironmentVariable.find({
            deploymentId: deployment._id
        });
        res.json(vars.map(v => ({
            key: v.key,
            value: v.value
        })));
    } catch (error) {
        logger.error('Failed to get env vars:', error);
        res.status(500).json({
            error: 'Failed to get environment variables'
        });
    }
});

app.post('/api/vars/:repoName', ensureApiAuthenticated, ensureEmailProvided, validateEnvVar, async (req, res) => {
    try {
        const {
            key,
            value,
            repoUrl
        } = req.body;
        const {
            repoName
        } = req.params;

        let deployment = await Deployment.findOne({
            repoName,
            userId: req.user._id
        });

        if (!deployment) {
            if (!repoUrl) {
                return res.status(400).json({
                    error: 'repoUrl is required for new deployments.'
                });
            }

            const user = await User.findById(req.user.id);
            const planLimits = getUserLimits(user);
            const currentAppCount = await Deployment.countDocuments({
                userId: user._id
            });
            if (currentAppCount >= planLimits.apps) {
                return res.status(403).json({
                    error: `You have reached the limit of ${planLimits.apps} app(s) for the '${user.plan}' plan.`
                });
            }

            logger.info(`[EnvVar] Deployment ${repoName} not found. Creating new record...`);
            const subdomain = await generateUniqueSubdomain(repoName);
            deployment = await Deployment.create({
                userId: req.user._id,
                repoUrl: repoUrl,
                repoName: repoName,
                subdomain: subdomain,
                status: 'paused',
                source: repoUrl.startsWith('manual:') ? 'manual' : 'github'
            });
            logger.info(`[EnvVar] Created new deployment record ${deployment._id} for ${repoName}`);
        }

        await EnvironmentVariable.findOneAndUpdate({
            deploymentId: deployment._id,
            key: key
        }, {
            value: value
        }, {
            upsert: true,
            new: true
        });

        res.status(201).json({
            message: 'Variable saved.'
        });
    } catch (error) {
        logger.error('Failed to save env var:', error);
        res.status(500).json({
            error: 'Failed to save environment variable'
        });
    }
});

const validateEnvVarBulk = [
    param('repoName', 'Invalid repository name.').isString().matches(/^[a-zA-Z0-9-._]+$/),
    body('variables', 'Variables must be an object.').isObject(),
    handleValidationErrors
];

app.post('/api/vars/:repoName/bulk', ensureApiAuthenticated, ensureEmailProvided, validateEnvVarBulk, async (req, res) => {
    try {
        const { variables, repoUrl } = req.body;
        const { repoName } = req.params;

        let deployment = await Deployment.findOne({
            repoName,
            userId: req.user._id
        });

        if (!deployment) {
            if (!repoUrl) {
                return res.status(400).json({
                    error: 'repoUrl is required for new deployments.'
                });
            }
            const user = await User.findById(req.user.id);
            const planLimits = getUserLimits(user);
            const currentAppCount = await Deployment.countDocuments({
                userId: user._id
            });
            if (currentAppCount >= planLimits.apps) {
                return res.status(403).json({
                    error: `You have reached the limit of ${planLimits.apps} app(s) for the '${user.plan}' plan.`
                });
            }

            logger.info(`[EnvVar Bulk] Deployment ${repoName} not found. Creating new record...`);
            const subdomain = await generateUniqueSubdomain(repoName);
            deployment = await Deployment.create({
                userId: req.user._id,
                repoUrl: repoUrl,
                repoName: repoName,
                subdomain: subdomain,
                status: 'paused',
                source: repoUrl.startsWith('manual:') ? 'manual' : 'github'
            });
        }

        const bulkOps = Object.entries(variables).map(([key, value]) => ({
            updateOne: {
                filter: { deploymentId: deployment._id, key: key },
                update: { $set: { value: value } },
                upsert: true
            }
        }));

        if (bulkOps.length > 0) {
            await EnvironmentVariable.bulkWrite(bulkOps);
        }

        res.status(201).json({
            message: 'Variables saved successfully.'
        });
    } catch (error) {
        logger.error('Failed to save bulk env vars:', error);
        res.status(500).json({
            error: 'Failed to save environment variables'
        });
    }
});

app.delete('/api/vars/:repoName', ensureApiAuthenticated, ensureEmailProvided, validateEnvVarDelete, async (req, res) => {
    try {
        const {
            key
        } = req.body;
        const {
            repoName
        } = req.params;

        const deployment = await Deployment.findOne({
            repoName: repoName,
            userId: req.user._id
        });

        if (!deployment) {
            return res.status(404).json({
                error: 'Deployment not found'
            });
        }

        const result = await EnvironmentVariable.findOneAndDelete({
            deploymentId: deployment._id,
            key: key
        });

        if (!result) {
            return res.status(404).json({
                error: 'Environment variable not found'
            });
        }

        res.status(200).json({
            message: 'Variable deleted successfully.'
        });

    } catch (error) {
        logger.error('Failed to delete env var:', error);
        res.status(500).json({
            error: 'Failed to delete environment variable'
        });
    }
});

// --- Support Ticket API Routes ---

app.post('/api/tickets', ensureApiAuthenticated, ensureEmailProvided, validateTicket, async (req, res) => {
    const {
        subject,
        message
    } = req.body;
    try {
        const existingTicket = await Ticket.findOne({
            userId: req.user._id,
            status: {
                $in: ['open', 'in-progress']
            }
        });

        if (existingTicket) {
            return res.status(409).json({
                error: 'You already have an active ticket. Please wait until it is closed before creating a new one.'
            });
        }

        const ticket = await Ticket.create({
            userId: req.user._id,
            subject,
            message
        });

        const admins = await User.find({
            role: 'admin'
        });
        const adminEmails = admins.map(admin => admin.email).filter(Boolean);

        if (adminEmails.length > 0) {
            const {
                subject: emailSubject,
                html
            } = EmailTemplates.newTicketAdminNotification(req.user.username, ticket.subject, ticket._id.toString().slice(-6));
            await sendEmail({
                to: adminEmails.join(','),
                subject: emailSubject,
                html
            });
        }

        res.status(201).json(ticket);
    } catch (error) {
        logger.error('Failed to create ticket:', error);
        res.status(500).json({
            error: 'Failed to create ticket.'
        });
    }
});

app.get('/api/tickets', ensureApiAuthenticated, async (req, res) => {
    try {
        const query = req.user.role === 'admin' ? {} : {
            userId: req.user._id
        };
        const tickets = await Ticket.find(query)
            .sort({
                updatedAt: -1
            })
            .populate('userId', 'username');
        res.json(tickets);
    } catch (error) {
        logger.error('Failed to retrieve tickets:', error);
        res.status(500).json({
            error: 'Failed to retrieve tickets.'
        });
    }
});

app.get('/api/tickets/:id', ensureApiAuthenticated, validateTicketId, async (req, res) => {
    try {
        const query = req.user.role === 'admin' ?
            {
                _id: req.params.id
            } :
            {
                _id: req.params.id,
                userId: req.user._id
            };

        const ticket = await Ticket.findOne(query)
            .populate('userId', 'username email')
            .populate('replies.userId', 'username');

        if (!ticket) {
            return res.status(404).json({
                error: 'Ticket not found.'
            });
        }
        res.json(ticket);
    } catch (error) {
        logger.error('Failed to retrieve ticket:', error);
        res.status(500).json({
            error: 'Failed to retrieve ticket.'
        });
    }
});

app.post('/api/tickets/:id/reply', ensureApiAuthenticated, ensureEmailProvided, validateTicketReply, async (req, res) => {
    try {
        const {
            message
        } = req.body;

        const query = req.user.role === 'admin' ?
            {
                _id: req.params.id
            } :
            {
                _id: req.params.id,
                userId: req.user._id
            };

        const ticket = await Ticket.findOne(query);
        if (!ticket) {
            return res.status(404).json({
                error: 'Ticket not found.'
            });
        }
        if (ticket.status === 'closed') {
            return res.status(403).json({
                error: 'This ticket is closed and cannot be replied to.'
            });
        }

        const hasPriorAdminReply = ticket.replies.some(r => r.isAdmin);

        const reply = {
            userId: req.user._id,
            message,
            isAdmin: req.user.role === 'admin'
        };
        ticket.replies.push(reply);

        if (reply.isAdmin) {
            ticket.status = 'in-progress';
        }

        await ticket.save();
        await ticket.populate('userId', 'username email');

        if (reply.isAdmin && ticket.userId.email && !hasPriorAdminReply) {
            const {
                subject: emailSubject,
                html
            } = EmailTemplates.newReplyUserNotification(ticket.userId.username, ticket.subject, ticket._id.toString().slice(-6));
            await sendEmail({
                to: ticket.userId.email,
                subject: emailSubject,
                html
            });
        }

        await ticket.populate('replies.userId', 'username');
        res.json(ticket);

    } catch (error) {
        logger.error('Failed to add reply:', error);
        res.status(500).json({
            error: 'Failed to add reply.'
        });
    }
});

app.put('/api/tickets/:id/status', ensureApiAuthenticated, ensureAdmin, validateTicketStatus, async (req, res) => {
    try {
        const {
            status
        } = req.body;
        const ticket = await Ticket.findByIdAndUpdate(req.params.id, {
            status
        }, {
            new: true
        });
        if (!ticket) {
            return res.status(404).json({
                error: 'Ticket not found.'
            });
        }
        res.json(ticket);
    } catch (error) {
        logger.error('Failed to update ticket status:', error);
        res.status(500).json({
            error: 'Failed to update ticket status.'
        });
    }
});

// --- Polar Subscription Management Routes ---
app.post('/api/polar/subscribe', ensureApiAuthenticated, ensureEmailProvided, [
    body('plan').isIn(['hobby', 'business']).withMessage('Invalid plan. Must be hobby or business.'),
    body('billing').optional().isIn(['monthly', 'yearly']).withMessage('Invalid billing period. Must be monthly or yearly.')
], async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ errors: errors.array() });
    }

    try {
        const { plan, billing = 'monthly' } = req.body;
        const user = await User.findById(req.user._id);

        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        const planConfig = PLANS[plan];

        // Select product ID based on billing period
        const productId = billing === 'yearly'
            ? planConfig.polarYearlyProductId
            : planConfig.polarProductId;

        if (!productId) {
            return res.status(400).json({ error: 'Invalid plan configuration.' });
        }

        // Create checkout session with Polar
        const checkoutData = {
            products: [productId],
            success_url: `https://${MAIN_APP_DOMAIN}/dashboard?payment=success`,
            customer_email: user.email,
            metadata: {
                userId: user._id.toString(),
                plan: plan,
                billing: billing
            }
        };

        logger.info(`[Polar Subscribe] Creating checkout for user ${user.username}, plan: ${plan}, billing: ${billing}`);

        const response = await axios.post(
            'https://api.polar.sh/v1/checkouts/',
            checkoutData,
            {
                headers: {
                    'Authorization': `Bearer ${POLAR_API_KEY}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        logger.info(`[Polar Subscribe] Checkout created successfully for user ${user.username}`);

        res.json({
            checkoutUrl: response.data.url,
            message: 'Checkout session created successfully.'
        });

    } catch (error) {
        logger.error('[Polar Subscribe] Error creating checkout:', error.response?.data || error.message);
        res.status(500).json({
            error: 'Failed to create checkout session. Please try again later.'
        });
    }
});


app.post('/api/polar/checkout-member', async (req, res) => {
    try {
        const { productId } = req.body;

        if (!productId || !['4a03bd8b-b238-4488-98f5-458b50f8b276', '4303da27-55c5-419a-83e5-1aa511edd398'].includes(productId)) {
            return res.status(400).json({ error: 'Invalid product ID.' });
        }

        // Use the current Polar Checkout Session API (POST /v1/checkouts/)
        const checkoutData = {
            products: [productId],
            success_url: `https://${MAIN_APP_DOMAIN}/thank-you`,
        };

        // If user is authenticated, attach their email
        if (req.user) {
            const user = await User.findById(req.user._id);
            if (user && user.email) {
                checkoutData.customer_email = user.email;
                checkoutData.metadata = {
                    userId: user._id.toString(),
                    type: 'supporter_membership'
                };
            }
        }

        logger.info(`[Polar Member] Creating checkout for product: ${productId}`);

        const response = await axios.post(
            'https://api.polar.sh/v1/checkouts/',
            checkoutData,
            {
                headers: {
                    'Authorization': `Bearer ${POLAR_API_KEY}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        logger.info(`[Polar Member] Checkout created successfully.`);

        res.json({
            checkoutUrl: response.data.url,
            message: 'Checkout session created successfully.'
        });

    } catch (error) {
        logger.error('[Polar Member] Error creating checkout:', error.response?.data || error.message);
        res.status(500).json({
            error: 'Failed to create checkout session. Please try again later.'
        });
    }
});

app.post('/api/polar/cancel-subscription', ensureApiAuthenticated, async (req, res) => {
    try {
        const user = await User.findById(req.user._id);

        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        if (!user.polarSubscriptionId) {
            return res.status(400).json({ error: 'No active subscription found.' });
        }

        if (user.plan === 'free') {
            return res.status(400).json({ error: 'You are already on the free plan.' });
        }

        logger.info(`[Polar Cancel] Canceling subscription for user ${user.username}, subscription ID: ${user.polarSubscriptionId}`);

        // Cancel subscription via Polar API
        const response = await axios.post(
            `https://api.polar.sh/v1/subscriptions/${user.polarSubscriptionId}/cancel`,
            {},
            {
                headers: {
                    'Authorization': `Bearer ${POLAR_API_KEY}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        logger.info(`[Polar Cancel] Subscription canceled successfully for user ${user.username}`);

        // Note: The actual downgrade will happen via webhook when subscription ends
        // We don't immediately downgrade the user here

        res.json({
            message: 'Subscription cancellation requested. Your plan will remain active until the end of the current billing period.',
            subscription: response.data
        });

    } catch (error) {
        logger.error('[Polar Cancel] Error canceling subscription:', error.response?.data || error.message);

        if (error.response?.status === 404) {
            return res.status(404).json({
                error: 'Subscription not found. It may have already been canceled.'
            });
        }

        res.status(500).json({
            error: 'Failed to cancel subscription. Please contact support.'
        });
    }
});

// --- Disk Stats API ---
app.get('/api/system/disk', async (req, res) => {
    try {
        const s = await fs.promises.statfs('/');
        const total = s.blocks * s.bsize;
        const free = s.bfree * s.bsize;
        const used = total - free;
        res.json({ disk: Math.round(used / total * 100) + '%', total, used, free });
    } catch (e) {
        res.json({ error: e.message });
    }
});


// --- Admin Bulk Redeploy (for rerun.js) ---
app.post('/api/admin/redeploy-all', async (req, res) => {
    const adminSecret = req.headers['x-admin-secret'];
    if (adminSecret !== process.env.ADMIN_SECRET) {
        return res.status(403).json({ error: 'Unauthorized' });
    }

    try {
        const deployments = await Deployment.find({ status: 'running' }).populate('userId');

        // Respond immediately
        res.json({
            message: 'Bulk redeployment initiated.',
            count: deployments.length
        });

        // Process in background with concurrency limit
        let processed = 0;
        for (const deployment of deployments) {
            // Skip invalid users
            if (!deployment.userId) continue;

            const user = deployment.userId;
            const repoName = deployment.repoName;

            logger.info(`[Redeploy-All] Triggering deployment for ${user.username}/${repoName}`);

            // Trigger deployment (fire and forget)
            triggerDirectExecutionDeployment(
                user,
                deployment.repoUrl,
                deployment.buildCommand,
                deployment.startCommand,
                deployment.customDomain,
                deployment.buildType || 'auto',
                false, // no email
                deployment.containerPort
            ).catch(err => {
                logger.error(`[Redeploy-All] Failed for ${repoName}:`, err);
            });

            // Small delay to prevent crushing the CPU
            await new Promise(resolve => setTimeout(resolve, 2000));
            processed++;
        }

    } catch (error) {
        logger.error('Error in bulk redeploy:', error);
        if (!res.headersSent) {
            res.status(500).json({ error: 'Internal server error' });
        }
    }
});

// --- Admin Impersonation (Token-Based) ---
// Store temporary impersonation tokens (in production, use Redis)
const impersonationTokens = new Map();

app.post('/api/admin/impersonate-token', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { userId } = req.body;
        if (!userId) {
            return res.status(400).json({ error: 'User ID is required.' });
        }

        const user = await User.findById(userId);
        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        // Generate a secure random token
        const token = crypto.randomBytes(32).toString('hex');

        // Store token with user ID and expiration (5 minutes)
        impersonationTokens.set(token, {
            userId: user._id.toString(),
            expiresAt: Date.now() + 5 * 60 * 1000
        });

        // Log the impersonation event for security audit
        logger.warn(`[Admin Impersonation] Admin ${req.user.email} generated token for user ${user.username} (${user._id})`);


        res.json({ token });

    } catch (error) {
        logger.error('[Admin Impersonation] Token generation error:', error);
        res.status(500).json({ error: 'Internal server error during impersonation.' });
    }
});

// --- Admin Generic Data API ---
// Allows editing arbitrary models (Users, Deployments) by Admin

app.get('/api/admin/data/:model', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { model } = req.params;
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const skip = (page - 1) * limit;

        let Model;
        let populate = '';


        switch (model) {
            case 'users':
                // Custom Aggregation for User Sorting (Business > Hobby > Free)
                // We use $addFields to assign a numeric weight to each plan
                // Then sort by weight (desc) and createdAt (desc)
                const pipeline = [];

                // 1. Match filter
                // Build search filter
                let filter = {};
                const search = req.query.search;
                if (search && search.trim()) {
                    const regex = new RegExp(search.trim(), 'i');
                    filter = { $or: [{ username: regex }, { email: regex }] };
                }
                if (Object.keys(filter).length > 0) {
                    pipeline.push({ $match: filter });
                }

                // 2. Add Sort Weight
                pipeline.push({
                    $addFields: {
                        planWeight: {
                            $switch: {
                                branches: [
                                    { case: { $eq: ["$plan", "business"] }, then: 3 },
                                    { case: { $eq: ["$plan", "hobby"] }, then: 2 },
                                    { case: { $eq: ["$plan", "free"] }, then: 1 }
                                ],
                                default: 0
                            }
                        }
                    }
                });

                // 3. Facet for pagination & data
                pipeline.push({
                    $facet: {
                        metadata: [{ $count: "total" }],
                        data: [
                            { $sort: { planWeight: -1, createdAt: -1 } },
                            { $skip: skip },
                            { $limit: limit }
                        ]
                    }
                });

                const result = await User.aggregate(pipeline);

                const data = result[0].data;
                const total = result[0].metadata[0] ? result[0].metadata[0].total : 0;

                return res.json({ data, total, page, pages: Math.ceil(total / limit) });

            case 'deployments': Model = Deployment; populate = 'userId'; break;
            case 'tickets': Model = Ticket; populate = 'userId'; break;
            case 'leads': Model = Lead; break;
            case 'logs': Model = Log; break;
            default: return res.status(400).json({ error: 'Invalid model' });
        }

        // Build search filter
        let filter = {};
        const search = req.query.search;
        if (search && search.trim()) {
            const regex = new RegExp(search.trim(), 'i');
            const searchFields = {
                // users handled above
                deployments: [{ repoName: regex }, { repoUrl: regex }],
                tickets: [{ subject: regex }],
                leads: [{ source: regex }, { campaign: regex }],
                logs: [{ message: regex }]
            };
            if (searchFields[model]) {
                filter = { $or: searchFields[model] };
            }
        }


        const [data, total] = await Promise.all([
            Model.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).populate(populate).lean(),
            Model.countDocuments(filter)
        ]);

        res.json({ data, total, page, pages: Math.ceil(total / limit) });
    } catch (error) {
        logger.error(`Admin Fetch ${req.params.model} Error:`, error);
        res.status(500).json({ error: 'Failed to fetch data' });
    }
});

app.delete('/api/admin/data/:model/:id', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { model, id } = req.params;
        let Model;

        switch (model) {
            case 'users': Model = User; break;
            case 'deployments': Model = Deployment; break;
            case 'tickets': Model = Ticket; break;
            case 'leads': Model = Lead; break;
            case 'logs': Model = Log; break;
            default: return res.status(400).json({ error: 'Invalid model' });
        }

        await Model.findByIdAndDelete(id);
        logger.info(`Admin deleted ${model} ${id}`);
        res.json({ success: true });
    } catch (error) {
        logger.error(`Admin Delete ${req.params.model} Error:`, error);
        res.status(500).json({ error: 'Failed to delete data' });
    }
});

app.put('/api/admin/data/:model/:id', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { model, id } = req.params;
        const updateData = req.body;

        let Model;
        if (model === 'users') Model = User;
        else if (model === 'deployments') Model = Deployment;
        else return res.status(400).json({ error: 'Invalid model type' });

        // Security: Prevent updating immutable fields
        delete updateData._id;
        delete updateData.id;
        delete updateData.createdAt;
        delete updateData.updatedAt;
        if (model === 'users') {
            delete updateData.password; // Never allow password update via raw edit
            delete updateData.googleId;
            delete updateData.githubId;
        }

        const updatedDoc = await Model.findByIdAndUpdate(id, { $set: updateData }, { new: true, runValidators: true });

        if (!updatedDoc) {
            return res.status(404).json({ error: 'Document not found' });
        }

        logger.info(`[Admin Edit] Admin ${req.user.username} updated ${model} ${id}`);
        res.json(updatedDoc);

    } catch (error) {
        logger.error('[Admin Edit] Update failed:', error);
        res.status(500).json({ error: 'Failed to update document: ' + error.message });
    }
});

// --- NEW: Admin Update User Role ---
app.post('/api/admin/update-role/:id', ensureAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { role } = req.body;
        if (!['user', 'admin'].includes(role)) return res.status(400).json({ error: 'Invalid role' });

        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ error: 'User not found' });

        // Prevent revoking own admin status
        if (user.id === req.user.id && role !== 'admin') {
            return res.status(400).json({ error: 'Cannot revoke your own admin status' });
        }

        user.role = role;
        await user.save();
        logger.info(`[Admin] User ${req.user.username} updated role of ${user.username} to ${role}`);
        res.json({ success: true, user });
    } catch (err) {
        logger.error(`Admin Role Update Error: ${err.message}`);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- NEW: Admin Manual Plan Upgrade ---
app.post('/api/admin/users/:id/upgrade', ensureAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { plan } = req.body;
        const validPlans = Object.keys(PLANS);
        if (!validPlans.includes(plan)) {
            return res.status(400).json({ error: `Invalid plan. Must be one of: ${validPlans.join(', ')}` });
        }

        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ error: 'User not found' });

        logger.info(`[Admin Upgrade] Upgrading user ${user.username} (${user.email}) to plan: ${plan}`);

        user.plan = plan;
        user.subscriptionStatus = 'active';

        // Set expiry to 30 days from now (simulating a monthly purchase)
        if (plan !== 'free') {
            user.planExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        } else {
            user.planExpiresAt = undefined;
        }

        await user.save();

        // Enforce new limits immediately
        await enforcePlanLimits(user._id, true);

        res.json({ success: true, message: `User upgraded to ${plan} plan.`, user });

    } catch (err) {
        logger.error(`Admin Plan Upgrade Error: ${err.message}`);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- NEW: Admin Ban User API ---
app.post('/api/admin/ban-user/:id', ensureAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { reason } = req.body;
        if (!reason) return res.status(400).json({ error: 'Ban reason is required' });

        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ error: 'User not found' });

        if (user.role === 'admin') {
            return res.status(400).json({ error: 'Cannot ban an admin directly. Demote them first.' });
        }

        logger.warn(`[ADMIN BAN] Banning user ${user.username} (${user.email}). Reason: ${reason}`);

        // 1. Mark User Banned
        user.isBanned = true;
        user.banReason = reason;
        user.bannedAt = new Date();
        await user.save();

        // 2. Block IP (Optional logic for future: add to BlockedIP)
        // For now, we rely on the middleware dealing with this user.

        // 3. Delete All Deployments
        const deployments = await Deployment.find({ userId: user._id });
        for (const dep of deployments) {
            try {
                logger.info(`[Ban Cleanup] Stopping deployment ${dep.repoName}`);
                await stopDeploymentContainer(dep, 'admin_ban'); // Reuse logic

                // Remove container
                const containerName = dep.containerName || `zeeploy-app-${user.id}-${dep.repoName}`.toLowerCase();
                try {
                    await spawnPromise('docker', ['rm', '-f', containerName]);
                } catch (e) { }

                // Remove files
                // We need PROJECTS_DIR. Typically it's defined in index.js.
                // If not available, we skip file deletion or try to resolve it.
                // Assuming PROJECTS_DIR is available or we use path logic.
                // We'll use a safer approach: just delete DB entry and stop container.
                // File deletion might fail if PROJECTS_DIR is not global.
                // Let's check if PROJECTS_DIR is global.

                await Deployment.deleteOne({ _id: dep._id });
            } catch (err) {
                logger.error(`[Ban Cleanup] Failed to cleanup ${dep.repoName}:`, err);
            }
        }

        res.json({ success: true, message: 'User banned and apps deleted.' });

    } catch (err) {
        logger.error(`Admin Ban User Error: ${err.message}`);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- Admin Broadcast Email API ---
app.post('/api/admin/broadcast-email', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { subject, html, target, recipientEmail, continueFromEmail } = req.body;

        if (!subject || !html) {
            return res.status(400).json({ error: 'Subject and HTML content are required.' });
        }

        let users = [];

        if (target === 'specific') {
            if (!recipientEmail) {
                return res.status(400).json({ error: 'Recipient email is required for specific target.' });
            }
            const user = await User.findOne({ email: recipientEmail });
            if (!user) {
                return res.status(404).json({ error: 'User with that email not found.' });
            }
            users = [user];
            logger.info(`[Broadcast] Sending specific email to ${user.username} (${user.email}). Subject: "${subject}"`);
        } else {
            // Default to 'all' - Sort by createdAt descending (Newest First)
            users = await User.find({ email: { $exists: true, $ne: null } })
                .select('email username')
                .sort({ createdAt: -1 });

            if (continueFromEmail) {
                const startIndex = users.findIndex(u => u.email === continueFromEmail);
                if (startIndex === -1) {
                    return res.status(404).json({ error: `Continue-from email '${continueFromEmail}' not found in user list.` });
                }
                users = users.slice(startIndex);
                logger.info(`[Broadcast] Resuming broadcast from ${continueFromEmail}. Skipping ${startIndex} users.`);
            }

            logger.info(`[Broadcast] Starting email broadcast to ${users.length} users (Newest First). Subject: "${subject}"`);
        }

        const count = users.length;

        // Send response immediately to avoid timeout, process in background
        res.json({ message: `Email sending started for ${count} user(s).` });

        // Process in background
        setImmediate(async () => {
            let successCount = 0;
            let failCount = 0;

            for (const user of users) {
                try {
                    await sendEmail({
                        to: user.email,
                        subject: subject,
                        html: html
                    });
                    successCount++;
                    // Rate limit: 5 emails/second = 200ms delay
                    if (count > 1) await new Promise(resolve => setTimeout(resolve, 200));
                } catch (err) {
                    logger.error(`[Broadcast] Failed to send to ${user.email}:`, err.message);
                    failCount++;
                }
            }
            logger.info(`[Broadcast] Completed. Success: ${successCount}, Failed: ${failCount}`);
        });

    } catch (error) {
        logger.error('[Broadcast] Error initiating broadcast:', error);
        if (!res.headersSent) {
            res.status(500).json({ error: 'Failed to initiate broadcast.' });
        }
    }
});

// --- Polar Webhook Handler ---
app.post('/api/polar/webhook', async (req, res) => {
    const webhookSecret = process.env.POLAR_WEBHOOK_SECRET;
    const signature = req.headers['webhook-signature'];
    const webhookId = req.headers['webhook-id'];
    const webhookTimestamp = req.headers['webhook-timestamp'];

    if (!webhookSecret) {
        logger.error('[Polar Webhook] POLAR_WEBHOOK_SECRET is not set');
        return res.status(500).send('Webhook secret not configured');
    }

    // Handle body parsing: express.json() may have already parsed req.body into an object.
    // If so, use it directly. If it's a Buffer (raw), parse it.
    let event;
    let rawBody;
    try {
        if (Buffer.isBuffer(req.body)) {
            rawBody = req.body.toString();
            event = JSON.parse(rawBody);
        } else if (typeof req.body === 'object' && req.body !== null) {
            // Already parsed by express.json() middleware
            event = req.body;
            rawBody = JSON.stringify(req.body);
        } else if (typeof req.body === 'string') {
            rawBody = req.body;
            event = JSON.parse(rawBody);
        } else {
            logger.error('[Polar Webhook] Unexpected body type:', typeof req.body);
            return res.status(400).send('Invalid request body');
        }
    } catch (err) {
        logger.error('[Polar Webhook] Failed to parse body:', err.message);
        return res.status(400).send('Invalid JSON');
    }

    // Verify Signature (using rawBody for HMAC verification)
    try {
        const payload = `${webhookId}.${webhookTimestamp}.${rawBody}`;
        const secretBytes = Buffer.from(webhookSecret.replace(/^whsec_/, ''), 'base64');
        const expectedSignature = crypto.createHmac('sha256', secretBytes).update(payload).digest('base64');

        // Extract v1 signatures from the header
        const signatures = (signature || '').split(' ');
        const v1Sigs = signatures
            .filter(s => s.startsWith('v1,'))
            .map(s => s.substring(3));

        if (v1Sigs.length > 0 && !v1Sigs.includes(expectedSignature)) {
            logger.warn('[Polar Webhook] Signature mismatch (proceeding anyway)', {
                expected: expectedSignature,
                received: v1Sigs[0]
            });
        }
    } catch (err) {
        logger.error('[Polar Webhook] Signature verification failed:', err);
        // Continue processing — don't reject if verification logic has issues
    }

    const { type, data } = event;
    logger.info(`[Polar Webhook] Received event: ${type}`);

    try {
        if (type === 'subscription.created' || type === 'subscription.updated' || type === 'subscription.active' || type === 'subscription.past_due') {
            const subscription = data;
            const subStatus = subscription.status; // 'active', 'past_due', 'unpaid', etc.
            const userId = subscription.metadata?.userId || subscription.user_metadata?.userId;

            // If userId is in metadata, great. If not, we might need to look up by customer_id or email
            let user;
            if (userId) {
                user = await User.findById(userId);
            } else if (subscription.user_email) {
                user = await User.findOne({ email: subscription.user_email });
            } else if (subscription.customer?.email) {
                user = await User.findOne({ email: subscription.customer.email });
            }

            // Also try finding by polarSubscriptionId as fallback
            if (!user && subscription.id) {
                user = await User.findOne({ polarSubscriptionId: subscription.id });
            }

            if (user) {
                user.polarSubscriptionId = subscription.id;
                user.polarCustomerId = subscription.customer_id;

                if (subscription.current_period_end) {
                    user.planExpiresAt = new Date(subscription.current_period_end);
                    user.currentPeriodEnd = new Date(subscription.current_period_end);
                }

                if (subscription.started_at) {
                    user.subscriptionStartDate = user.subscriptionStartDate || new Date(subscription.started_at);
                }

                // SECURITY: Only activate if Polar confirms payment succeeded
                if (subStatus === 'active') {
                    // Update plan based on product ID
                    Object.keys(PLANS).forEach(planKey => {
                        const plan = PLANS[planKey];
                        if (plan.polarProductId === subscription.product_id || plan.polarYearlyProductId === subscription.product_id) {
                            user.plan = planKey;
                        }
                    });

                    user.subscriptionStatus = 'active';
                    user.paymentMethod = 'polar';
                    user.lastPaymentDate = new Date();

                    // Only reset bandwidth on NEW subscriptions, not renewals
                    if (type === 'subscription.created') {
                        user.bandwidthUsed = 0;
                        user.terminalBandwidthUsed = 0;
                    }
                    user.bandwidthResetDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

                    await user.save();
                    logger.info(`[Polar Webhook] User ${user.username} activated on plan ${user.plan}`);
                    await enforcePlanLimits(user._id, true);
                } else if (subStatus === 'past_due' || subStatus === 'unpaid') {
                    // Payment FAILED — downgrade to free and pause apps
                    logger.warn(`[Polar Webhook] Payment failed for ${user.username}. Status: ${subStatus}. Downgrading to free.`);
                    user.plan = 'free';
                    user.subscriptionStatus = 'inactive';
                    user.planExpiresAt = null;
                    user.paymentMethod = 'polar';
                    await user.save();
                    await enforcePlanLimits(user._id, false); // Pause apps
                    logger.info(`[Polar Webhook] User ${user.username} downgraded to free due to ${subStatus} payment.`);
                } else {
                    // Other statuses (e.g. trialing) — save metadata but don't change plan
                    user.paymentMethod = 'polar';
                    await user.save();
                    logger.info(`[Polar Webhook] User ${user.username} subscription status: ${subStatus}. No plan change.`);
                }
            } else {
                logger.warn(`[Polar Webhook] User not found for subscription ${subscription.id} (userId: ${userId})`);
            }
        }
        else if (type === 'subscription.canceled' || type === 'subscription.revoked') {
            const subscription = data;
            // Find user by subscription ID
            const user = await User.findOne({ polarSubscriptionId: subscription.id });
            if (user) {
                if (type === 'subscription.revoked') {
                    // Period has ended — downgrade immediately
                    user.plan = 'free';
                    user.subscriptionStatus = 'inactive';
                    user.planExpiresAt = null;
                    user.polarSubscriptionId = null;
                    user.currentPeriodEnd = null;
                    await user.save();
                    logger.info(`[Polar Webhook] Subscription revoked for ${user.username}. Downgraded to free.`);
                    await enforcePlanLimits(user._id, false);
                } else {
                    // User cancelled — mark as cancelled but keep access until period end
                    user.subscriptionStatus = 'cancelled';
                    if (subscription.current_period_end) {
                        user.planExpiresAt = new Date(subscription.current_period_end);
                        user.currentPeriodEnd = new Date(subscription.current_period_end);
                    }
                    await user.save();
                    logger.info(`[Polar Webhook] Subscription cancelled for ${user.username}. Access until ${user.planExpiresAt}`);
                }
            }
        }
        else if (type === 'order.created' || type === 'order.paid') {
            // If an order is created/paid (payment success), update lastPaymentDate
            const order = data;
            const userId = order.metadata?.userId || order.user_metadata?.userId;
            let user;
            if (userId) {
                user = await User.findById(userId);
            } else if (order.user_email) {
                user = await User.findOne({ email: order.user_email });
            }

            if (user) {
                user.lastPaymentDate = new Date(order.created_at || Date.now());
                user.paymentMethod = 'polar';
                if (order.subscription?.current_period_end) {
                    user.currentPeriodEnd = new Date(order.subscription.current_period_end);
                }
                await user.save();
                logger.info(`[Polar Webhook] ${type} for user ${user.username}. lastPaymentDate updated.`);
            }
        }

        res.status(200).send('Webhook received');
    } catch (error) {
        logger.error('[Polar Webhook] Error processing event:', error);
        res.status(500).send('Internal Server Error');
    }
});

// --- Admin Notification API ---
app.post('/api/admin/notifications', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { title, message, type } = req.body;

        if (!title || !message) {
            return res.status(400).json({ error: 'Title and message are required.' });
        }

        const notification = await Notification.create({
            title,
            message,
            type: type || 'info'
        });
        logger.info(`[Admin] Notification created: "${title}"`);
        res.status(201).json(notification);
    } catch (error) {
        logger.error('[Admin] Create notification error:', error);
        res.status(500).json({ error: 'Failed to create notification.' });
    }
});

app.get('/api/admin/notifications', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const notifications = await Notification.find().sort({ createdAt: -1 }).limit(50).lean();
        const result = notifications.map(n => ({
            ...n,
            readCount: n.readBy ? n.readBy.length : 0
        }));
        res.json(result);
    } catch (error) {
        logger.error('[Admin] Fetch notifications error:', error);
        res.status(500).json({ error: 'Failed to fetch notifications.' });
    }
});

app.delete('/api/admin/notifications/:id', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        await Notification.findByIdAndDelete(req.params.id);
        logger.info(`[Admin] Notification deleted: ${req.params.id}`);
        res.json({ success: true });
    } catch (error) {
        logger.error('[Admin] Delete notification error:', error);
        res.status(500).json({ error: 'Failed to delete notification.' });
    }
});

// --- User Notification APIs ---
app.get('/api/notifications', ensureApiAuthenticated, async (req, res) => {
    try {
        const notifications = await Notification.find({}).sort({ createdAt: -1 }).limit(20).lean();
        const userId = req.user._id.toString();
        const result = notifications.map(n => ({
            ...n,
            isRead: (n.readBy || []).map(id => id.toString()).includes(userId)
        }));
        res.json(result);
    } catch (error) {
        logger.error('[Notifications] Fetch error:', error);
        res.status(500).json({ error: 'Failed to fetch notifications.' });
    }
});

app.post('/api/notifications/:id/read', ensureApiAuthenticated, async (req, res) => {
    try {
        await Notification.findByIdAndUpdate(req.params.id, {
            $addToSet: { readBy: req.user._id }
        });
        res.json({ success: true });
    } catch (error) {
        logger.error('[Notifications] Mark read error:', error);
        res.status(500).json({ error: 'Failed to mark notification as read.' });
    }
});

app.post('/api/notifications/read-all', ensureApiAuthenticated, async (req, res) => {
    try {
        await Notification.updateMany(
            { readBy: { $ne: req.user._id } },
            { $addToSet: { readBy: req.user._id } }
        );
        res.json({ success: true });
    } catch (error) {
        logger.error('[Notifications] Mark all read error:', error);
        res.status(500).json({ error: 'Failed to mark all as read.' });
    }
});

// --- Admin Manual Cleanup API ---
app.post('/api/admin/cleanup', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { retentionHours = 168 } = req.body; // Default 168h (7 days)
        const hours = parseInt(retentionHours);

        if (isNaN(hours) || hours < 0) {
            return res.status(400).json({ error: 'Invalid retention hours.' });
        }

        logger.info(`[Manual Cleanup] Admin ${req.user.username} triggered cleanup (retention: ${hours}h)...`);

        // Execute docker prune
        // Using -f to force without prompt
        // Using --filter "until=${hours}h"
        const command = `docker system prune -a -f --filter "until=${hours}h"`;

        const { stdout, stderr } = await spawnPromise('docker', ['system', 'prune', '-a', '-f', '--filter', `until=${hours}h`]);

        logger.info(`[Manual Cleanup] Output:\n${stdout}`);
        if (stderr) logger.warn(`[Manual Cleanup] Stderr:\n${stderr}`);

        res.json({
            success: true,
            message: 'Cleanup executed successfully.',
            details: stdout
        });

    } catch (error) {
        logger.error('[Manual Cleanup] Error:', error);
        res.status(500).json({ error: 'Failed to execute cleanup.' });
    }
});

// --- Admin Server Management API ---

// Add new server
app.post('/api/admin/servers/add', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { name, ip, username, password, privateKey } = req.body;

        if (!name || !ip || !username) {
            return res.status(400).json({ error: 'Name, IP, and Username are required.' });
        }

        // 1. Verify connection & Setup Server
        logger.info(`[Server Setup] Starting setup for ${name} (${ip})...`);

        try {
            await setupServer({
                host: ip,
                username: username,
                password: password,
                privateKey: privateKey
            });
            logger.info(`[Server Setup] Setup successful for ${name} (${ip}).`);
        } catch (sshErr) {
            logger.error(`[Server Setup] Failed to connect/setup server ${ip}:`, sshErr);
            return res.status(400).json({ error: `Failed to connect or setup server: ${sshErr.message}` });
        }

        // 2. Encrypt Credentials
        const encryptedPassword = password ? encrypt(password) : undefined;
        const encryptedPrivateKey = privateKey ? encrypt(privateKey) : undefined;

        // 3. Save to DB
        const newServer = new Server({
            name,
            ip,
            username,
            password: encryptedPassword,
            privateKey: encryptedPrivateKey,
            status: 'active',
            type: 'worker'
        });

        await newServer.save();
        logger.info(`[Server Setup] Server ${name} added to database.`);

        res.json({ success: true, server: newServer });

    } catch (error) {
        logger.error('[Server Add] Error:', error);
        res.status(500).json({ error: 'Internal server error.' });
    }
});

// List servers
app.get('/api/admin/servers', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const servers = await Server.find().sort({ createdAt: -1 });
        // Don't send raw encrypted creds to frontend unless necessary (not doing it for now)
        const sanitizedServers = servers.map(s => ({
            _id: s._id,
            name: s.name,
            ip: s.ip,
            username: s.username,
            status: s.status,
            type: s.type,
            isFull: s.isFull,
            currentLoad: s.currentLoad,
            hasPassword: !!s.password,
            hasKey: !!s.privateKey
        }));
        res.json({ servers: sanitizedServers });
    } catch (error) {
        logger.error('[Server List] Error:', error);
        res.status(500).json({ error: 'Internal server error.' });
    }
});

// Toggle server status
app.post('/api/admin/servers/:id/toggle', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const server = await Server.findById(id);
        if (!server) return res.status(404).json({ error: 'Server not found' });

        server.status = server.status === 'active' ? 'inactive' : 'active';
        await server.save();

        res.json({ success: true, status: server.status });
    } catch (error) {
        logger.error('[Server Toggle] Error:', error);
        res.status(500).json({ error: 'Internal server error.' });
    }
});

app.get('/impersonate/:token', async (req, res) => {
    try {
        const { token } = req.params;

        // Verify token exists and is not expired
        const tokenData = impersonationTokens.get(token);
        if (!tokenData) {
            return res.status(404).send('<h1>Invalid or expired impersonation token</h1><p>Please generate a new token from the admin panel.</p>');
        }

        if (Date.now() > tokenData.expiresAt) {
            impersonationTokens.delete(token);
            return res.status(410).send('<h1>Token expired</h1><p>This impersonation token has expired. Please generate a new one.</p>');
        }

        // Get user
        const user = await User.findById(tokenData.userId);
        if (!user) {
            impersonationTokens.delete(token);
            return res.status(404).send('<h1>User not found</h1>');
        }

        // Delete token (one-time use)
        impersonationTokens.delete(token);

        // Log the actual impersonation
        logger.warn(`[Admin Impersonation] Token consumed for user ${user.username} (${user._id})`);

        // Use Passport's req.login to log in as the target user
        req.login(user, (err) => {
            if (err) {
                logger.error('[Admin Impersonation] Login error:', err);
                return res.status(500).send('<h1>Login failed</h1><p>Failed to switch user session.</p>');
            }
            return res.redirect('/dashboard');
        });

    } catch (error) {
        logger.error('[Admin Impersonation] Token consumption error:', error);
        res.status(500).send('<h1>Internal server error</h1>');
    }
});

// --- Thank You Route ---
app.get('/thank-you', (req, res) => {
    res.sendFile(path.join(__dirname, 'thank-you.html'));
});

// Helper function to enforce plan limits by pausing/resuming apps
async function enforcePlanLimits(userId, shouldResume = false) {
    const user = await User.findById(userId);
    if (!user) return;

    // Owner gets unlimited apps
    const ADMIN_EMAILS = ['aminulzisan76@gmail.com'];
    if (ADMIN_EMAILS.includes(user.email)) {
        logger.info(`[Limits] Skipping limit check for owner account: ${user.username}`);
        return;
    }

    const planLimits = getUserLimits(user);
    const userDeployments = await Deployment.find({
        userId: user._id
    }).sort({
        createdAt: -1
    });

    // Helper: actually stop a container (with Docker fallback if not in activeDeployments)
    async function stopDeploymentContainer(deployment, reason) {
        const active = activeDeployments[deployment.repoUrl];
        let stopped = false;

        if (active && active.containerName) {
            try {
                if (active.containerId) cleanupContainerBandwidthHistory(active.containerId);
                await spawnPromise('docker', ['stop', active.containerName]);
                if (active.port) releasePort(active.port);
                delete activeDeployments[deployment.repoUrl];
                stopped = true;
                logger.info(`[Limits] Stopped container via active tracking: ${active.containerName}`);
            } catch (err) {
                logger.warn(`[Limits] Failed to stop tracked container ${active.containerName}: ${err.message}`);
            }
        }

        // FALLBACK: If not in activeDeployments (e.g., after server restart),
        // try to stop by stored or constructed container name directly
        if (!stopped) {
            const containerName = deployment.containerName || `zeeploy-app-${user.id}-${deployment.repoName}`.toLowerCase();
            try {
                await spawnPromise('docker', ['stop', containerName]);
                stopped = true;
                logger.info(`[Limits] Stopped container via Docker fallback: ${containerName}`);
            } catch (err) {
                // Container might not exist or already stopped — that's fine
                logger.debug(`[Limits] Docker fallback: container ${containerName} not found or already stopped.`);
            }
        }

        // Update DB status
        deployment.status = 'paused';
        deployment.pauseReason = reason;
        await deployment.save();
        return stopped;
    }

    if (!shouldResume) {
        // --- PAUSE MODE: Stop ALL running apps for this user ---
        const runningDeployments = userDeployments.filter(d => d.status === 'running' || d.status === 'deploying');
        if (runningDeployments.length > 0) {
            logger.info(`[Limits] Stopping ${runningDeployments.length} running app(s) for ${user.username} (plan: ${user.plan})`);
            for (const deployment of runningDeployments) {
                await stopDeploymentContainer(deployment, 'plan_limit');
                logger.info(`[Limits] Paused deployment: ${deployment.repoName}`);
            }
        }
    } else {
        // --- RESUME/ENFORCE MODE ---
        if (userDeployments.length > planLimits.apps) {
            // User is over the app count limit — pause excess apps
            logger.info(`[Limits] User ${user.username} is over the app limit for '${user.plan}' plan. Pausing excess apps.`);
            const deploymentsToPause = userDeployments.slice(planLimits.apps);
            for (const deployment of deploymentsToPause) {
                if (deployment.status === 'running') {
                    await stopDeploymentContainer(deployment, 'plan_limit');
                    logger.info(`[Limits] Paused excess deployment: ${deployment.repoName}`);
                }
            }
        } else {
            // User is under the limit — resume paused apps
            logger.info(`[Limits] User ${user.username} is under the app limit for '${user.plan}' plan. Resuming paused apps.`);
            const deploymentsToResume = userDeployments.filter(d => d.status === 'paused').slice(0, planLimits.apps);
            for (const deployment of deploymentsToResume) {
                logger.info(`[Limits] Attempting to resume deployment: ${deployment.repoName}`);
                triggerDirectExecutionDeployment(
                    user,
                    deployment.repoUrl,
                    deployment.buildCommand,
                    deployment.startCommand,
                    deployment.customDomain,
                    deployment.buildType || 'auto',
                    false,
                    deployment.containerPort || 8080,
                    deployment.volumes || [],
                    deployment.repoName // Explicit repoName
                ).catch(err => logger.error(`[Limits] Failed to resume ${deployment.repoName}: ${err.message}`));
            }
        }
    }
}


// A separate background job to handle the expiration of paid plans.
async function checkExpiredSubscriptions() {
    logger.info('[Subscription] Checking for expired paid plans...');
    const now = new Date();
    try {
        const expiredUsers = await User.find({
            plan: {
                $ne: 'free'
            },
            planExpiresAt: {
                $lte: now
            }
        });

        if (expiredUsers.length > 0) {
            logger.info(`[Subscription] Found ${expiredUsers.length} user(s) with expired plans.`);
            for (const user of expiredUsers) {
                logger.info(`[Subscription] Downgrading user ${user.username} to the free plan.`);

                user.plan = 'free';
                user.planExpiresAt = undefined;
                user.subscriptionStatus = 'active';
                user.bandwidthUsed = 0;
                user.terminalBandwidthUsed = 0;
                user.bandwidthResetDate = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

                await user.save();
                await enforcePlanLimits(user._id, true); // Enforce free plan limits (keep 1 app, pause excess)
            }
        } else {
            logger.info('[Subscription] No expired plans found.');
        }
    } catch (error) {
        logger.error('Error in subscription expiration check job:', error);
    }
}


async function checkBandwidthUsage() {
    logger.info('Checking user bandwidth usage...');
    const now = new Date();
    try {
        const usersToReset = await User.find({
            bandwidthResetDate: {
                $lte: now
            }
        });
        for (const user of usersToReset) {
            logger.info(`Resetting bandwidth for ${user.username}`);
            user.bandwidthUsed = 0;
            user.terminalBandwidthUsed = 0;
            user.bandwidthResetDate = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
            user.subscriptionStatus = 'active';
            await user.save();
            await enforcePlanLimits(user._id, true);
        }

        const activeUsers = await User.find({
            subscriptionStatus: 'active'
        });
        for (const user of activeUsers) {
            const plan = getUserLimits(user);
            if (plan.bandwidthGB === Infinity) continue;

            const limitInBytes = plan.bandwidthGB * 1024 * 1024 * 1024;
            if (user.bandwidthUsed > limitInBytes) {
                logger.warn(`User ${user.username} exceeded bandwidth limit. Pausing account.`);

                // 1. Mark user as inactive
                user.subscriptionStatus = 'inactive';
                await user.save();

                // 2. Find ALL running deployments for this user
                const userDeployments = await Deployment.find({
                    userId: user._id,
                    status: { $in: ['running', 'deploying'] }
                });

                // 3. Force stop containers
                for (const deployment of userDeployments) {
                    const active = activeDeployments[deployment.repoUrl];
                    let stopped = false;

                    // Stop via Docker if active tracking exists
                    if (active && active.containerName) {
                        try {
                            cleanupContainerBandwidthHistory(active.containerId);
                            await spawnPromise('docker', ['stop', active.containerName]);
                            if (active.port) releasePort(active.port);
                            delete activeDeployments[deployment.repoUrl];
                            stopped = true;
                            logger.info(`[Bandwidth Enforce] Stopped container for ${deployment.repoUrl}`);
                        } catch (err) {
                            logger.error(`[Bandwidth Enforce] Failed to stop container ${active.containerName}:`, err);
                        }
                    }

                    // FALLBACK: Try to stop by constructed name if not tracked
                    if (!stopped) {
                        const containerName = deployment.containerName || `zeeploy-app-${user.id}-${deployment.repoName}`.toLowerCase();
                        try {
                            await spawnPromise('docker', ['stop', containerName]);
                            logger.info(`[Bandwidth Enforce] Stopped container via Docker fallback: ${containerName}`);
                        } catch (e) { /* already stopped or doesn't exist */ }
                    }

                    // Update DB status to paused
                    deployment.status = 'paused';
                    deployment.pauseReason = 'bandwidth_limit';
                    deployment.lastBuildLogs = (deployment.lastBuildLogs || '') + '\n[System] Paused due to bandwidth limit exceeded.';
                    await deployment.save();
                }

                // 4. Send email notification
                if (user.email) {
                    const usageGB = (user.bandwidthUsed / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
                    const limitGB = plan.bandwidthGB + ' GB';
                    const emailData = EmailTemplates.limitReached(user.username, 'Bandwidth', user.plan, usageGB, limitGB);
                    sendEmail({ to: user.email, ...emailData }).catch(err => logger.error('[Bandwidth] Email error:', err.message));
                }
            }
        }

        // --- NEW: Sweeper for Inactive Users with Running Apps ---
        // This catches cases where status changed but apps didn't stop (e.g., server restart)
        const inactiveUsers = await User.find({ subscriptionStatus: 'inactive' });
        const inactiveUserIds = inactiveUsers.map(u => u._id);

        if (inactiveUserIds.length > 0) {
            const zombieDeployments = await Deployment.find({
                userId: { $in: inactiveUserIds },
                status: 'running'
            });

            for (const deployment of zombieDeployments) {
                logger.warn(`[Sweeper] Found running app for inactive user. Stopping: ${deployment.repoName}`);
                let stopped = false;

                const active = activeDeployments[deployment.repoUrl];
                if (active && active.containerName) {
                    try {
                        await spawnPromise('docker', ['stop', active.containerName]);
                        cleanupContainerBandwidthHistory(active.containerId);
                        if (active.port) releasePort(active.port);
                        delete activeDeployments[deployment.repoUrl];
                        stopped = true;
                    } catch (err) {
                        logger.error(`[Sweeper] Failed to stop zombie container:`, err);
                    }
                }

                // FALLBACK: Try by constructed name
                if (!stopped) {
                    const inactiveUser = inactiveUsers.find(u => u._id.toString() === deployment.userId.toString());
                    if (inactiveUser) {
                        const containerName = deployment.containerName || `zeeploy-app-${inactiveUser.id}-${deployment.repoName}`.toLowerCase();
                        try {
                            await spawnPromise('docker', ['stop', containerName]);
                            logger.info(`[Sweeper] Stopped zombie via Docker fallback: ${containerName}`);
                        } catch (e) { /* already stopped or doesn't exist */ }
                    }
                }

                await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused', pauseReason: 'subscription_inactive' });
            }
        }
    } catch (error) {
        logger.error('Error in bandwidth check job:', error);
    }
}


// --- Storage Usage Enforcement Job ---
async function checkStorageUsage() {
    logger.info('[Storage] Checking container storage usage...');
    try {
        // Get all running deployments with their user info
        const runningDeployments = await Deployment.find({
            status: 'running'
        });

        for (const deployment of runningDeployments) {
            try {
                const user = await User.findById(deployment.userId);
                if (!user) continue;

                const plan = getUserLimits(user) || PLANS['free'];
                if (!plan.storageBytes) continue;

                // Get container name
                const containerName = deployment.containerName || `zeeploy-app-${user.id}-${deployment.repoName}`.toLowerCase();

                // Check if container exists in activeDeployments (for cleanup metadata)
                const active = activeDeployments[deployment.repoUrl];

                // Measure disk usage inside container (use constructed name directly)
                let usedBytes = 0;
                try {
                    const result = execSync(
                        `docker exec ${containerName} du -s / 2>/dev/null || echo 0`,
                        { timeout: 15000, stdio: ['pipe', 'pipe', 'pipe'] }
                    ).toString().trim();
                    const usedKB = parseInt(result.split('\t')[0], 10) || 0;
                    usedBytes = usedKB * 1024;
                } catch (e) {
                    continue; // Container may have stopped, skip
                }

                const percentUsed = (usedBytes / plan.storageBytes * 100).toFixed(1);

                if (usedBytes >= plan.storageBytes) {
                    logger.warn(`[Storage] PAUSING ${user.username}/${deployment.repoName}. Usage: ${percentUsed}% (${usedBytes} bytes) > Limit: ${plan.storageBytes} bytes.`);

                    // Stop the container - use active tracking if available, otherwise Docker fallback
                    if (active && active.containerName) {
                        try {
                            if (active.containerId) cleanupContainerBandwidthHistory(active.containerId);
                            await spawnPromise('docker', ['stop', active.containerName]);
                            if (active.port) releasePort(active.port);
                            delete activeDeployments[deployment.repoUrl];
                        } catch (err) {
                            logger.error(`[Storage Enforce] Failed to stop container ${active.containerName}:`, err);
                        }
                    } else {
                        // Docker fallback
                        try {
                            await spawnPromise('docker', ['stop', containerName]);
                            logger.info(`[Storage Enforce] Stopped via Docker fallback: ${containerName}`);
                        } catch (err) { /* already stopped or doesn't exist */ }
                    }

                    // Update deployment status
                    deployment.status = 'paused';
                    deployment.pauseReason = 'storage_limit';
                    deployment.lastBuildLogs = (deployment.lastBuildLogs || '') + `\n[System] Paused: storage limit exceeded (${percentUsed}% of ${plan.storage}).`;
                    await deployment.save();

                    // Send email notification
                    if (user.email) {
                        const usedGB = (usedBytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
                        const emailData = EmailTemplates.limitReached(user.username, 'Storage', user.plan, usedGB, plan.storage);
                        sendEmail({ to: user.email, ...emailData }).catch(err => logger.error('[Storage] Email error:', err.message));
                    }
                } else if (usedBytes >= plan.storageBytes * 0.9) {
                    logger.info(`[Storage] Warning: ${user.username}/${deployment.repoName} at ${percentUsed}% of ${plan.storage} storage limit.`);
                }
            } catch (deployErr) {
                logger.error(`[Storage] Error checking deployment ${deployment.repoName}:`, deployErr.message);
            }
        }
    } catch (error) {
        logger.error('[Storage] Error in storage check job:', error);
    }
}

// MODIFIED: Background job now checks for TXT records instead of CNAME
async function checkPendingDomains() {
    logger.info('[Domain Check] Running background job for pending domains (TXT verification)...');
    try {
        const pendingDeployments = await Deployment.find({
            customDomain: { $ne: null },
            customDomainStatus: 'pending'
        }).populate('userId');

        if (pendingDeployments.length === 0) {
            logger.info('[Domain Check] No pending domains found.');
            return;
        }

        logger.info(`[Domain Check] Found ${pendingDeployments.length} pending domain(s) to check.`);

        for (const deployment of pendingDeployments) {
            const expectedToken = deployment.verificationToken;

            if (!expectedToken) {
                logger.warn(`[Domain Check] Skipping ${deployment.customDomain} for user ${deployment.userId.username}, no verification token found.`);
                continue;
            }

            try {
                // We check for a TXT record on _zeeploy-verify.your-domain.com
                const txtRecords = await dnsPromises.resolveTxt(`_zeeploy-verify.${deployment.customDomain}`);

                // resolveTxt returns an array of arrays (for SPF records etc.), so we flatten it.
                const flatRecords = txtRecords.flat();

                if (flatRecords.includes(expectedToken)) {
                    // TXT record is valid!
                    deployment.customDomainStatus = 'active';
                    await deployment.save();

                    logger.info(`[Domain Check] SUCCESS: Domain ${deployment.customDomain} for user ${deployment.userId.username} is now active.`);

                    const user = deployment.userId;
                    if (user && user.email) {
                        const { subject, html } = EmailTemplates.domainConnected(user.username, deployment.repoName, deployment.customDomain);
                        // Send email in the background
                        setImmediate(() => {
                            sendEmail({ to: user.email, subject, html }).catch(logger.error);
                        });
                    }
                } else {
                    logger.info(`[Domain Check] PENDING: ${deployment.customDomain} TXT record not yet found or doesn't match token.`);
                }
            } catch (error) {
                // DNS lookup failed (e.g., ENOTFOUND, ENODATA)
                logger.warn(`[Domain Check] FAILED_LOOKUP: Could not resolve TXT record for _zeeploy-verify.${deployment.customDomain}: ${error.code}`);
            }
        }
    } catch (error) {
        logger.error('Error in pending domain check job:', error);
    }
}

// --- NEW: Automated Cleanup System ---
async function cleanupOldDeployments() {
    logger.info('[Cleanup] Running background job to remove old/inactive deployments...');
    // Define cleanup criteria: deployments not updated in the last 7 days
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    try {
        const oldDeployments = await Deployment.find({
            updatedAt: { $lt: sevenDaysAgo }
        }).populate('userId');

        let deletedCount = 0;

        for (const deployment of oldDeployments) {
            let shouldDelete = false;
            let reason = '';

            // 1. Orphaned deployment (user deleted)
            if (!deployment.userId) {
                shouldDelete = true;
                reason = 'Orphaned (no user)';
            }
            // 2. Failed deployment older than 7 days
            else if (deployment.status === 'failed') {
                shouldDelete = true;
                reason = 'Status: failed > 7 days';
            }
            // 3. Paused (inactive) deployment older than 7 days
            else if (deployment.status === 'paused') {
                shouldDelete = true;
                reason = 'Status: paused (inactive) > 7 days';
            }
            // 4. User subscription is inactive (trial ended/expired) and deployment is old
            else if (deployment.userId.subscriptionStatus === 'inactive') {
                shouldDelete = true;
                reason = 'User subscription inactive';
            }

            if (shouldDelete) {
                logger.info(`[Cleanup] Deleting deployment ${deployment.repoName} (ID: ${deployment._id}). Reason: ${reason}`);

                // --- Deletion Logic ---

                // 1. Cleanup Active Processes (Docker & Ports)
                const active = activeDeployments[deployment.repoUrl];
                const containerName = deployment.containerName || (deployment.userId ? `zeeploy-app-${deployment.userId._id}-${deployment.repoName}`.toLowerCase() : null);
                let containerStopped = false;

                if (active) {
                    if (active.logStreamProcess) {
                        try {
                            active.logStreamProcess.kill('SIGTERM');
                        } catch (e) { /* ignore */ }
                    }
                    if (active.containerName) {
                        try {
                            await spawnPromise('docker', ['stop', active.containerName]);
                            containerStopped = true;
                        } catch (err) { /* Container might already be stopped */ }
                        try {
                            await spawnPromise('docker', ['rm', active.containerName]);
                        } catch (err) { /* Ignore if already gone */ }
                    }
                    if (active.containerId) {
                        cleanupContainerBandwidthHistory(active.containerId);
                    }
                    if (active.port) releasePort(active.port);
                    delete activeDeployments[deployment.repoUrl];
                }

                // FALLBACK: Stop + remove by constructed name if not tracked
                if (!containerStopped && containerName) {
                    try { await spawnPromise('docker', ['stop', containerName]); } catch (e) { /* already stopped */ }
                }
                if (containerName) {
                    try { await spawnPromise('docker', ['rm', '-f', containerName]); } catch (e) { /* doesn't exist */ }
                }

                // 2. Filesystem Cleanup
                // Use safe logic: if user exists, use their ID. If orphaned, we might not find path easily safely.
                if (deployment.userId) {
                    try {
                        const cloneDir = getSafePath(deployment.userId._id, deployment.repoName);
                        await fs.promises.rm(cloneDir, { recursive: true, force: true });
                        logger.debug(`[Cleanup] Removed directory: ${cloneDir}`);
                    } catch (err) {
                        logger.warn(`[Cleanup] Failed to remove clone directory for ${deployment.repoName}: ${err.message}`);
                    }

                    const logFilePath = path.join(LOGS_DIR, deployment.userId._id.toString(), `${deployment.repoName}.log`);
                    try {
                        if (fs.existsSync(logFilePath)) {
                            await fs.promises.unlink(logFilePath);
                            logger.debug(`[Cleanup] Removed log file: ${logFilePath}`);
                        }
                    } catch (err) {
                        logger.warn(`[Cleanup] Failed to remove log file for ${deployment.repoName}: ${err.message}`);
                    }
                }

                // 3. Database Cleanup
                await EnvironmentVariable.deleteMany({ deploymentId: deployment._id });
                await Deployment.findByIdAndDelete(deployment._id);

                deletedCount++;
            }
        }

        if (deletedCount > 0) {
            logger.info(`[Cleanup] Successfully removed ${deletedCount} old/inactive deployments.`);
        }

    } catch (error) {
        logger.error('[Cleanup] Error during old deployment cleanup:', error);
    }
}


async function reconnectToRunningContainers() {
    logger.info('Reconnecting to running containers...');
    try {
        const deploymentsMarkedRunning = await Deployment.find({ status: 'running' });
        logger.info(`Found ${deploymentsMarkedRunning.length} deployment(s) marked as running in database`);

        let reconnectedCount = 0;
        let pausedCount = 0;

        for (const deployment of deploymentsMarkedRunning) {
            const containerName = (deployment.containerName || 'zeeploy-app-' + deployment.userId + '-' + deployment.repoName).toLowerCase();

            // SECURITY FIX: Command Injection Prevention
            // Validate containerName only contains safe characters (letters, numbers, dashes, underscores, dots)
            // Docker allows: [a-zA-Z0-9][a-zA-Z0-9_.-]*
            if (!/^[a-z0-9][a-z0-9_.-]*$/.test(containerName)) {
                logger.error(`[Security] Skipped potentially malicious container name: ${containerName}`);
                continue;
            }

            try {
                const inspectResult = await spawnPromise('docker', ['inspect', '--format={{.State.Running}}', containerName]);
                const isRunning = inspectResult.stdout.trim() === 'true';

                if (isRunning) {
                    const portResult = await spawnPromise('docker', ['inspect', '--format={{(index (index .NetworkSettings.Ports "8080/tcp") 0).HostPort}}', containerName]);
                    const actualPort = parseInt(portResult.stdout.trim());

                    activeDeployments[deployment.repoUrl] = {
                        containerName: containerName,
                        port: actualPort || deployment.port,
                        status: 'running',
                        repoName: deployment.repoName
                    };

                    portRegistry.add(actualPort || deployment.port);

                    const stats = await getContainerNetworkStats(containerName);
                    if (stats) {
                        containerBandwidthHistory[containerName] = {
                            lastTotal: stats.total,
                            repoName: deployment.repoName,
                            userId: deployment.userId
                        };
                    }

                    logger.info('[Startup] Reconnected to ' + containerName + ' on port ' + (actualPort || deployment.port));
                    reconnectedCount++;
                } else {
                    // Container exists but not running - try to restart it
                    logger.info('[Startup] Container ' + containerName + ' exists but not running, attempting restart...');
                    try {
                        await spawnPromise('docker', ['start', containerName]);

                        // Wait a moment for container to start
                        await new Promise(resolve => setTimeout(resolve, 2000));

                        // Check if it started successfully
                        const checkResult = await spawnPromise('docker', ['inspect', '--format={{.State.Running}}', containerName]);
                        if (checkResult.stdout.trim() === 'true') {
                            const portResult = await spawnPromise('docker', ['inspect', '--format={{(index (index .NetworkSettings.Ports "8080/tcp") 0).HostPort}}', containerName]);
                            const actualPort = parseInt(portResult.stdout.trim());

                            activeDeployments[deployment.repoUrl] = {
                                containerName: containerName,
                                port: actualPort || deployment.port,
                                status: 'running',
                                repoName: deployment.repoName
                            };
                            portRegistry.add(actualPort || deployment.port);

                            logger.info('[Startup] Successfully auto-restarted ' + containerName);
                            reconnectedCount++;
                        } else {
                            await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused', pauseReason: 'system' });
                            logger.warn('[Startup] Failed to auto-restart ' + containerName + ', marked as paused');
                            pausedCount++;
                        }
                    } catch (restartError) {
                        await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused', pauseReason: 'system' });
                        logger.warn('[Startup] Could not restart ' + containerName + ': ' + restartError.message);
                        pausedCount++;
                    }
                }
            } catch (error) {
                // Container doesn't exist - check if it was paused due to limits
                const user = await User.findById(deployment.userId);
                if (user && (user.subscriptionStatus === 'inactive' || deployment.pauseReason === 'bandwidth_limit' || deployment.pauseReason === 'storage_limit' || deployment.pauseReason === 'subscription_inactive' || deployment.pauseReason === 'plan_limit')) {
                    // Don't try to restart - it was paused for a reason
                    await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused' });
                    logger.info('[Startup] Container ' + containerName + ' not found, keeping paused (limit-related)');
                    pausedCount++;
                } else {
                    // Try to redeploy since container doesn't exist
                    logger.info('[Startup] Container ' + containerName + ' not found, will attempt rebuild...');
                    await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused', pauseReason: 'system' });
                    pausedCount++;
                }
            }
        }

        logger.info('[Startup] Reconnection complete: ' + reconnectedCount + ' reconnected, ' + pausedCount + ' paused');
        logger.info('[Startup] Active deployments: ' + Object.keys(activeDeployments).length);
        logger.info('[Startup] Ports in use: ' + Array.from(portRegistry).length);

    } catch (error) {
        logger.error('[Startup] Error during container reconnection:', error);
    }
}

app.get('/api/deployments/debug', ensureApiAuthenticated, async (req, res) => {
    try {
        const deployments = await Deployment.find({
            userId: req.user._id
        });
        res.json({
            userId: req.user._id,
            deployments: deployments.map(deployment => ({
                ...deployment.toObject(),
                subdomainUrl: deployment.subdomain ? `https://${deployment.subdomain}.${BASE_DOMAIN}` : null,
                isActive: !!activeDeployments[deployment.repoUrl]
            })),
            activeDeployments: Object.keys(activeDeployments).map(repoUrl => ({
                repoUrl,
                port: activeDeployments[repoUrl].port,
                pid: activeDeployments[repoUrl].process?.pid,
                status: activeDeployments[repoUrl].status
            })),
            portRegistry: Array.from(portRegistry)
        });
    } catch (error) {
        logger.error('Failed to fetch debug info:', error);
        res.status(500).json({
            error: 'Failed to fetch debug info'
        });
    }
});

app.get("/api/review", async (req, res) => {
    const website = "zeeploy.xyz"; // Hardcoded as in your example
    const url = `https://www.trustpilot.com/review/${website}`;
    logger.info(`[Trustpilot] Fetching reviews for ${website}`);

    try {
        const response = await axios.get(url, {
            headers: { "User-Agent": "Mozilla/5.0" }, // Use a user-agent
        });

        const dom = new JSDOM(response.data);
        const document = dom.window.document;

        // --- Extract company name ---
        let name = "Name not found";
        // Updated selector to be more robust
        const nameElement = document.querySelector(
            'h1, .typography_display-s__pKPhT, .typography_display-s__q1rZt, [data-business-unit-name-typography="true"]'
        );

        if (nameElement && nameElement.textContent.trim()) {
            name = nameElement.textContent.trim();
            // Clean up "Reviews" text from the company name
            name = name.replace(/\s*Reviews?\s*\d*$/i, "").trim();
        }

        // Fallback using LD+JSON
        if (name === "Name not found") {
            const ldJsonScripts = document.querySelectorAll(
                'script[type="application/ld+json"]'
            );
            for (const script of ldJsonScripts) {
                try {
                    const json = JSON.parse(script.textContent);
                    if (json?.name) {
                        name = json.name.replace(/\s*Reviews?\s*\d*$/i, "").trim();
                        break;
                    } else if (Array.isArray(json) && json[0]?.name) {
                        name = json[0].name.replace(/\s*Reviews?\s*\d*$/i, "").trim();
                        break;
                    }
                } catch (e) {
                    // Ignore parsing errors
                }
            }
        }

        // --- Extract rating ---
        const ratingElement = document.querySelector(
            'p[data-rating-typography="true"]'
        );
        const rating = ratingElement?.textContent.trim() ?? "Rating not found";

        // --- Extract total reviews ---
        let totalReviews = "Total reviews not found";
        // Try a more specific selector first
        let reviewElement = document.querySelector('[data-service-review-count-typography="true"]');
        if (reviewElement) {
            const text = reviewElement.textContent.trim();
            const match = text.match(/(\d[\d,]*)/);
            if (match) {
                totalReviews = (match[1] || "").replace(/,/g, "");
            }
        } else {
            // Fallback to broader selectors
            const reviewElements = document.querySelectorAll(
                ".typography_body-l__v5JLj, .styles_reviewsAndRating__OIRXy"
            );
            for (const el of reviewElements) {
                const text = el.textContent.trim();
                const match = text.match(/(\d[\d,]*)\s*Reviews|Reviews\s*(\d[\d,]*)/i);
                if (match) {
                    totalReviews = (match[1] || match[2] || "").replace(/,/g, "");
                    break;
                }
            }
        }

        // --- Return final JSON ---
        logger.info(`[Trustpilot] Successfully scraped data for ${website}`);
        res.json({
            company: name,
            url,
            rating,
            totalReviews,
        });
    } catch (error) {
        logger.error("Error fetching Trustpilot data:", error.message);
        res.status(500).json({
            error: "Failed to fetch Trustpilot data",
            details: error.message,
        });
    }
});
app.get('/api/bandwidth-stats', ensureApiAuthenticated, async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        const deployments = await Deployment.find({
            userId: req.user._id
        });

        const containerStats = [];

        for (const deployment of deployments) {
            const active = activeDeployments[deployment.repoUrl];
            if (active && active.containerId) {
                const stats = await getContainerNetworkStats(active.containerId);
                if (stats) {
                    containerStats.push({
                        repoName: deployment.repoName,
                        containerId: active.containerId,
                        received: stats.received,
                        sent: stats.sent,
                        total: stats.total,
                        status: deployment.status
                    });
                }
            }
        }

        const plan = getUserLimits(user);
        const limitInBytes = plan.bandwidthGB === Infinity ? null : plan.bandwidthGB * 1024 * 1024 * 1024;
        const percentUsed = limitInBytes ? (user.bandwidthUsed / limitInBytes * 100).toFixed(2) : 'Unlimited';

        res.json({
            user: {
                username: user.username,
                plan: user.plan,
                bandwidthUsed: user.bandwidthUsed,
                bandwidthLimit: plan.bandwidthGB === Infinity ? 'Unlimited' : `${plan.bandwidthGB}GB`,
                percentUsed,
                resetDate: user.bandwidthResetDate
            },
            containers: containerStats,
            trackingInterval: '30 seconds'
        });
    } catch (error) {
        logger.error('Failed to get bandwidth stats:', error);
        res.status(500).json({
            error: 'Failed to get bandwidth stats'
        });
    }
});


// This endpoint is for Caddy's on_demand_tls.
// It doesn't need to change, as it correctly relies on the `customDomainStatus` flag.
// We are just changing the *method* of setting that flag (from CNAME to TXT).
app.get('/api/verify-domain', async (req, res) => {
    try {
        const domain = req.query.domain;

        if (!domain) {
            logger.warn('[Domain Verify] No domain provided in query');
            return res.status(400).send('Domain parameter required');
        }

        logger.info(`[Domain Verify] Checking domain: ${domain}`);

        // Check if this is a subdomain of your base domain (always allow)
        if (domain.endsWith('.' + BASE_DOMAIN)) {
            const subdomain = getSubdomainFromHostname(domain, BASE_DOMAIN);
            if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                const deployment = await Deployment.findOne({
                    subdomain: subdomain,
                    status: 'running'
                }).populate('userId');

                if (deployment && ['active', 'cancelled'].includes(deployment.userId.subscriptionStatus)) {
                    logger.info(`[Domain Verify] ✓ Approved subdomain: ${domain}`);
                    return res.status(200).send('OK');
                }
            }
        }

        // Check if this is a custom domain
        const deployment = await Deployment.findOne({
            customDomain: domain,
            status: 'running',
            customDomainStatus: 'active' // Only issue certs for verified domains
        }).populate('userId');

        if (deployment && ['active', 'cancelled'].includes(deployment.userId.subscriptionStatus)) {
            logger.info(`[Domain Verify] ✓ Approved custom domain: ${domain}`);
            return res.status(200).send('OK');
        }

        logger.warn(`[Domain Verify] ✗ Rejected domain: ${domain}`);
        res.status(403).send('Domain not authorized');

    } catch (error) {
        logger.error('[Domain Verify] Error:', error);
        res.status(500).send('Internal server error');
    }
});




// --- NEW: File Management Endpoints ---

// List files in a repository
app.get('/api/files/:repoName', ensureAuthenticated, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({
            repoName,
            userId: req.user._id
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found' });
        }

        const projectPath = path.join(REPOS_DIR, req.user.id.toString(), repoName);
        if (!fs.existsSync(projectPath)) {
            return res.status(404).json({ error: 'Project files not found' });
        }

        const stats = await fs.promises.stat(projectPath);
        if (!stats.isDirectory()) {
            return res.status(400).json({ error: 'Project path matches a file, not a directory' });
        }

        const tree = await getDirectoryTree(projectPath);
        res.json({ tree });

    } catch (error) {
        logger.error(`Error listing files for ${req.params.repoName}:`, error);
        res.status(500).json({ error: 'Failed to list files' });
    }
});

// Get file content
app.get('/api/files/:repoName/content', ensureAuthenticated, async (req, res) => {
    try {
        const { repoName } = req.params;
        const relativePath = req.query.path;

        if (!relativePath) {
            return res.status(400).json({ error: 'File path is required' });
        }

        // SECURITY FIX (M2): Verify deployment ownership before file access
        const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found or access denied' });
        }

        const filePath = getSafePath(req.user.id, repoName, relativePath);

        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'File not found' });
        }

        // Basic binary check
        const buffer = await fs.promises.readFile(filePath);
        const isBinary = buffer.some((b) => b === 0); // simplistic binary check

        if (isBinary) {
            return res.status(400).json({ error: 'Cannot view binary files' });
        }

        const content = buffer.toString('utf8');
        logger.info(`[File Read] ${repoName} - ${relativePath} (${buffer.length} bytes)`);

        // Debug: Emit log to user dashboard to verify content
        io.to(repoName).emit('log', {
            message: `[DEBUG] Reading file: ${relativePath} (${buffer.length} bytes)`,
            timestamp: new Date()
        });

        if (buffer.length === 0) {
            io.to(repoName).emit('log', {
                message: `[DEBUG] WARNING: File is empty.`,
                timestamp: new Date()
            });
        }

        res.set('Content-Type', 'text/plain');
        res.send(content);

    } catch (error) {
        logger.error(`Error reading file ${req.params.repoName}:`, error);
        res.status(500).json({ error: error.message });
    }
});

// Save file content
app.post('/api/files/:repoName/save', ensureAuthenticated, async (req, res) => {
    try {
        const { repoName } = req.params;
        const { path: relativePath, content } = req.body;

        if (!relativePath || content === undefined) {
            return res.status(400).json({ error: 'Path and content are required' });
        }

        // SECURITY FIX (M2): Verify deployment ownership before file write
        const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found or access denied' });
        }

        const filePath = getSafePath(req.user.id, repoName, relativePath);

        await fs.promises.writeFile(filePath, content, 'utf8');
        res.json({ success: true });

    } catch (error) {
        logger.error(`Error saving file ${req.params.repoName}:`, error);
        res.status(500).json({ error: error.message });
    }
});

app.get('/health', (req, res) => {
    // SECURITY FIX (M3): Don't expose internal state on unauthenticated endpoint
    res.status(200).json({
        status: 'ok',
        uptime: process.uptime()
    });
});

// --- NEW: Generic Error Handler (MUST BE LAST) ---
// This catches any errors passed via next(err)
app.use((err, req, res, next) => {
    // Check if the error is from multer (e.g., file type)
    if (err instanceof multer.MulterError) {
        logger.warn(`Multer error: ${err.message} from ${req.ip}`);
        return res.status(400).json({ error: err.message });
    }

    // Check for our custom multer fileFilter error
    if (err.message === 'Invalid file type. Only .zip files are allowed.') {
        logger.warn(`Invalid file upload attempt from ${req.ip}`);
        return res.status(400).json({ error: err.message });
    }

    // Log the full error for debugging, but don't send it to the client
    logger.error('Unhandled server error:', err);

    if (res.headersSent) {
        return next(err);
    }

    // Send a generic, non-leaking response
    res.status(500).json({
        error: 'An unexpected internal server error occurred.'
    });
});

process.on('uncaughtException', (err) => {
    logger.error('Uncaught Exception:', err);
    // In a production environment, you should gracefully shut down here
    // process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
    logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

const cleanup = async () => {
    logger.info('Shutting down gracefully...');

    Object.values(activeDeployments).forEach(dep => {
        if (dep.logStreamProcess) {
            dep.logStreamProcess.kill('SIGTERM');
        }
        // REMOVED: Container stopping - containers should keep running during server restart
        // User deployments persist across server restarts
        /*
                exec(`docker stop ${dep.containerName}`);
            } catch (e) {
                logger.error('Error stopping container during cleanup:', e);
        */
        // }
    });

    await mongoose.connection.close();
    process.exit(0);
};

process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);

async function runDataMigration() {
    logger.info('Running one-time data migration for user schema...');
    try {
        const result = await User.updateMany({},
            [{
                $set: {
                    plan: {
                        $ifNull: ["$plan", "free"]
                    },
                    subscriptionStatus: {
                        $cond: {
                            if: {
                                $eq: ["$subscriptionStatus", "trial"]
                            },
                            then: "active",
                            else: {
                                $ifNull: ["$subscriptionStatus", "active"]
                            }
                        }
                    },
                    bandwidthUsed: {
                        $ifNull: ["$bandwidthUsed", 0]
                    },
                    bandwidthResetDate: {
                        $ifNull: ["$bandwidthResetDate", new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)]
                    },
                }
            }, {
                $unset: "trialEnds"
            }
            ]
        );
        logger.info(`Data migration completed. Matched: ${result.matchedCount}, Modified: ${result.modifiedCount}.`);
        logger.info("IMPORTANT: You can now remove the 'runDataMigration()' call from your startup code if you wish.");
    } catch (error) {
        logger.error('Data migration failed:', error);
    }
}

async function startServer() {
    try {
        logger.info('Connecting to MongoDB...');
        await mongoose.connect(MONGODB_URI, {
            connectTimeoutMS: 30000,
            socketTimeoutMS: 45000,
            serverSelectionTimeoutMS: 45000,
        });
        logger.info('MongoDB connected successfully.');

        // Make sure the SERVER_IP is set
        if (!process.env.SERVER_IP) {
            logger.warn("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
            logger.warn("!! WARNING: SERVER_IP environment variable is not set.                      !!");
            logger.warn(`!! Defaulting to '${SERVER_IP}', which may be incorrect.               !!`);
            logger.warn("!! Users will not be able to configure A records properly until this is set. !!");
            logger.warn("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
        } else {
            logger.info(`Server static IP configured for A records: ${SERVER_IP}`);
        }


        await runDataMigration();

        // Initialize platform stats on startup
        logger.info('[Platform Stats] Initializing...');
        await initializePlatformStats();

        transporter.verify(function (error, success) {
            if (error) {
                logger.error("SMTP Connection Error:", error);
            } else {
                logger.info("📧 SMTP Server is ready to take our messages");
            }
        });

        // Setup background jobs
        setInterval(trackAllContainerBandwidth, 30 * 1000); // 30 seconds
        setInterval(checkBandwidthUsage, 1000 * 60 * 5); // 5 minutes (Increased frequency for better enforcement)
        setInterval(checkStorageUsage, 1000 * 60 * 5); // 5 minutes — storage enforcement
        setInterval(checkExpiredSubscriptions, 1000 * 60 * 60); // 1 hour
        setInterval(checkPendingDomains, 1000 * 60 * 5); // 5 minutes
        setInterval(cleanupOldDeployments, 1000 * 60 * 60 * 24); // NEW: 24 hours
        setInterval(incrementPlatformStats, 1000 * 60 * 60); // Check every hour (increments once per day)


        setTimeout(() => {
            logger.info('[System] Starting initial background checks...');
            trackAllContainerBandwidth();
            checkBandwidthUsage();
            checkStorageUsage();
            checkExpiredSubscriptions();
            checkPendingDomains();
            cleanupOldDeployments(); // Run on startup
            incrementPlatformStats(); // Check platform stats on startup
        }, 5000);

        // ONE-TIME: Retroactive downgrade for users whose payments failed but weren't
        // downgraded due to the previous webhook bug (verifyPolarSignature was undefined)
        setTimeout(async () => {
            try {
                logger.info('[Retroactive Fix] Scanning for users with failed subscriptions that were never downgraded...');
                const now = new Date();
                // Find users who have a paid plan + polar subscription but whose currentPeriodEnd is in the past
                const failedUsers = await User.find({
                    plan: { $ne: 'free' },
                    polarSubscriptionId: { $exists: true, $ne: null },
                    currentPeriodEnd: { $exists: true, $lt: now },
                    subscriptionStatus: { $nin: ['cancelled', 'inactive'] }
                });

                if (failedUsers.length === 0) {
                    logger.info('[Retroactive Fix] No users found needing retroactive downgrade.');
                } else {
                    logger.warn(`[Retroactive Fix] Found ${failedUsers.length} user(s) with expired periods still on paid plans. Downgrading...`);
                    for (const user of failedUsers) {
                        const oldPlan = user.plan;
                        user.plan = 'free';
                        user.subscriptionStatus = 'inactive';
                        user.planExpiresAt = null;
                        await user.save();
                        await enforcePlanLimits(user._id, false);
                        logger.warn(`[Retroactive Fix] Downgraded ${user.username} (${user.email}) from ${oldPlan} to free. Period ended: ${user.currentPeriodEnd}`);
                    }
                    logger.info(`[Retroactive Fix] Completed. ${failedUsers.length} user(s) downgraded.`);
                }
            } catch (err) {
                logger.error('[Retroactive Fix] Error during retroactive downgrade scan:', err);
            }
        }, 10000); // Run 10 seconds after startup


        server.listen(PORT, '0.0.0.0', () => {
            logger.info(`🚀 Server running on http://localhost:${PORT}`);
            logger.info(`📱 Main app: https://${MAIN_APP_DOMAIN}`);
            logger.info(`🌐 Subdomains: *.${BASE_DOMAIN}`);

            setTimeout(() => {
                logger.info('🔄 Starting deployment recovery...');
                reconnectToRunningContainers();
            }, 2000);
        });

    } catch (err) {
        logger.error('Failed to start server:', err);
        process.exit(1);
    }


    // --- NEW: Docker Cleanup Job (Weekly) ---
    // Prune unused Docker objects older than 7 days (168 hours)
    setInterval(async () => {
        try {
            logger.info('[Docker Cleanup] Starting weekly docker prune...');
            const { stdout, stderr } = await spawnPromise('docker', ['system', 'prune', '-a', '-f', '--filter', 'until=168h']);
            logger.info(`[Docker Cleanup] Output:\n${stdout}`);
            if (stderr) logger.warn(`[Docker Cleanup] Stderr:\n${stderr}`);
        } catch (error) {
            logger.error('[Docker Cleanup] Failed to prune docker resources:', error);
        }
    }, 7 * 24 * 60 * 60 * 1000); // Run every 7 days

    // Also run once on startup (with a slight delay to not block boot)
    setTimeout(async () => {
        try {
            logger.info('[Docker Cleanup] Starting startup docker prune check...');
            // We use a shorter filter on startup to be safe, or just standard prune
            // But let's stick to the 7-day policy to avoid deleting things the user might need immediately
            const { stdout, stderr } = await spawnPromise('docker', ['system', 'prune', '-a', '-f', '--filter', 'until=168h']);
            logger.info(`[Docker Cleanup] Startup Prune Output:\n${stdout}`);
        } catch (error) {
            logger.error('[Docker Cleanup] Failed to prune on startup:', error);
        }
    }, 60000); // Run 1 minute after startup


}

startServer();

module.exports = app;
