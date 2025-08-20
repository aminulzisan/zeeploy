const express = require('express');
const mongoose = require('mongoose');
const passport = require('passport');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const GitHubStrategy = require('passport-github2').Strategy;
const path = require('path');
const fs = require('fs');
const { exec, spawn } = require('child_process');
const util = require('util');
const crypto = require('crypto');
const axios = require('axios');
const Tail = require('tail').Tail;
const { createProxyMiddleware } = require('http-proxy-middleware');
const dns = require('dns');
const nodemailer = require('nodemailer');

// --- Environment & Setup ---
const execPromise = util.promisify(exec);
const dnsPromises = dns.promises;

const app = express();
const PORT = process.env.PORT || 3000;
const MONGODB_URI = 'REDACTED';
const MAIN_APP_DOMAIN = 'www.zeeploy.xyz';
const BASE_DOMAIN = 'zeeploy.xyz';
const TRIAL_BANDWIDTH_LIMIT = 2 * 1024 * 1024 * 1024;

// --- NOWPayments API Details ---
const NOWPAYMENTS_API_KEY = 'REDACTED';
const NOWPAYMENTS_IPN_SECRET_KEY = 'REDACTED';
const NOWPAYMENTS_API_URL = 'https://api.nowpayments.io/v1';

// --- Directory Setup ---
const LOGS_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOGS_DIR)) {
    fs.mkdirSync(LOGS_DIR);
}

const REPOS_DIR = path.join(__dirname, 'repos');
if (!fs.existsSync(REPOS_DIR)) {
    fs.mkdirSync(REPOS_DIR);
}

const activeDeployments = {};
const activeLogTails = {};
const portRegistry = new Set();

// --- Nodemailer Transport ---
const transporter = nodemailer.createTransporter({
    host: "REDACTED",
    port: 465,
    secure: true, // true for 465, false for other ports
    auth: {
        user: "REDACTED",
        pass: "ZISAN#3344",
    },
});

// --- Email Sending Function ---
async function sendEmail({ to, subject, html, text }) {
    try {
        const info = await transporter.sendMail({
            from: '"Zeeploy Admin" <REDACTED>',
            to: to, // list of receivers
            subject: subject, // Subject line
            text: text, // plain text body
            html: html, // html body
        });
        console.log("Message sent: %s", info.messageId);
    } catch (error) {
        console.error("Error sending email:", error);
    }
}

// --- Email Templates ---
const EmailTemplates = {
    welcome: (username) => ({
        subject: '🎉 Welcome to Zeeploy!',
        html: `
            <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
                <div style="background-color: #8b5cf6; color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0;">Welcome, ${username}!</h1>
                </div>
                <div style="padding: 20px;">
                    <p>Hi ${username},</p>
                    <p>Thank you for joining Zeeploy! We're thrilled to have you on board. You're just a few clicks away from deploying your applications with ease.</p>
                    <p>To get started, simply log in to your dashboard and select a repository to deploy.</p>
                    <div style="text-align: center; margin: 20px 0;">
                        <a href="https://${MAIN_APP_DOMAIN}" style="background-color: #7c3aed; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; font-weight: bold;">Go to Dashboard</a>
                    </div>
                    <p>If you have any questions, feel free to reach out. We're here to help!</p>
                    <p>Happy deploying,<br>The Zeeploy Team</p>
                </div>
                <div style="background-color: #f7f7f7; color: #777; padding: 10px; text-align: center; font-size: 12px;">
                    <p>&copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.</p>
                </div>
            </div>
        `,
    }),
    deploymentSuccess: (username, repoName, url) => ({
        subject: `🚀 Deployment Successful: ${repoName}`,
        html: `
            <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
                <div style="background-color: #10b981; color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0;">Deployment Successful!</h1>
                </div>
                <div style="padding: 20px;">
                    <p>Hi ${username},</p>
                    <p>Great news! Your application <strong>${repoName}</strong> has been successfully deployed and is now live.</p>
                    <p>You can access it at the following URL:</p>
                    <div style="text-align: center; margin: 20px 0;">
                        <a href="${url}" style="background-color: #059669; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; font-weight: bold;">View Your App</a>
                    </div>
                    <p>You can manage your deployment, view logs, and set up a custom domain from your dashboard.</p>
                    <p>Keep up the great work!<br>The Zeeploy Team</p>
                </div>
                 <div style="background-color: #f7f7f7; color: #777; padding: 10px; text-align: center; font-size: 12px;">
                    <p>&copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.</p>
                </div>
            </div>
        `,
    }),
    domainConnected: (username, repoName, customDomain) => ({
        subject: `✅ Domain Connected: ${customDomain}`,
        html: `
             <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
                <div style="background-color: #06b6d4; color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0;">Custom Domain Connected!</h1>
                </div>
                <div style="padding: 20px;">
                    <p>Hi ${username},</p>
                    <p>Your custom domain <strong>${customDomain}</strong> has been successfully connected to your <strong>${repoName}</strong> application.</p>
                    <p>Your application is now accessible at:</p>
                     <div style="text-align: center; margin: 20px 0;">
                        <a href="https://${customDomain}" style="background-color: #0891b2; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; font-weight: bold;">Visit ${customDomain}</a>
                    </div>
                    <p>Please note that it might take a few minutes for SSL certificates to be issued and for the changes to propagate globally.</p>
                    <p>Cheers,<br>The Zeeploy Team</p>
                </div>
                 <div style="background-color: #f7f7f7; color: #777; padding: 10px; text-align: center; font-size: 12px;">
                    <p>&copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.</p>
                </div>
            </div>
        `,
    }),
};

// --- Database Schemas ---
const UserSchema = new mongoose.Schema({
    githubId: { type: String, required: true, unique: true },
    username: { type: String, required: true },
    // Email is now optional at creation, but required for app usage.
    // sparse: true allows multiple null values but enforces uniqueness for actual emails.
    email: { type: String, unique: true, sparse: true },
    accessToken: { type: String, required: true },
    subscriptionStatus: { type: String, default: 'trial', enum: ['trial', 'active', 'inactive'] },
    trialEnds: { type: Date },
    nowPaymentsInvoiceId: { type: String },
    bandwidthUsed: { type: Number, default: 0 }
});
const User = mongoose.model('User', UserSchema);

const DeploymentSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    repoUrl: { type: String, required: true, unique: true },
    repoName: { type: String, required: true },
    buildCommand: { type: String },
    startCommand: { type: String },
    isStatic: { type: Boolean, default: false }, // Added for static sites
    status: { type: String, default: 'paused', enum: ['deploying', 'running', 'paused', 'failed'] },
    language: { type: String, default: 'unknown' },
    port: { type: Number },
    subdomain: { type: String, unique: true, sparse: true },
    customDomain: { type: String, unique: true, sparse: true },
}, { timestamps: true });
const Deployment = mongoose.model('Deployment', DeploymentSchema);

const EnvVariableSchema = new mongoose.Schema({
    deploymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Deployment', required: true },
    key: { type: String, required: true },
    value: { type: String, required: true }
});
const EnvironmentVariable = mongoose.model('EnvironmentVariable', EnvVariableSchema);

// --- Middleware ---
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

app.set('trust proxy', 1);

app.use(session({
    secret: process.env.SESSION_SECRET || 'a-very-good-secret-key-change-in-production',
    store: MongoStore.create({
        mongoUrl: MONGODB_URI,
        touchAfter: 24 * 3600
    }),
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        maxAge: 30 * 24 * 60 * 60 * 1000,
        domain: process.env.NODE_ENV === 'production' ? '.zeeploy.xyz' : undefined
    }
}));

app.use(passport.initialize());
app.use(passport.session());

// --- Helper Functions ---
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

/**
 * @function detectLanguage
 * @param {string} projectPath - The path to the project directory.
 * @returns {string} The detected language ('nodejs', 'python', 'go', 'static'), or 'unknown' if not found.
 * @description
 * This function checks for common language-specific files in a project
 * to determine the primary programming language or if it's a static site.
 */
async function detectLanguage(projectPath) {
    const files = await fs.promises.readdir(projectPath);
    if (files.includes('package.json')) return 'nodejs';
    if (files.includes('requirements.txt') || files.includes('Pipfile') || files.includes('setup.py')) return 'python';
    if (files.includes('go.mod')) return 'go';
    if (files.includes('index.html')) return 'static'; // Detect static sites
    return 'unknown';
}

// --- Proxy Middleware (Fixed) ---
app.use(async (req, res, next) => {
    try {
        const hostname = req.hostname;
        let deployment;

        console.log(`[Proxy] Incoming request for hostname: ${hostname}`);

        // Skip proxy for main app domains and localhost
        if (hostname === MAIN_APP_DOMAIN || hostname === BASE_DOMAIN || hostname === 'localhost') {
            return next();
        }

        // Handle custom domains
        if (!hostname.endsWith('.' + BASE_DOMAIN)) {
            deployment = await Deployment.findOne({ 
                customDomain: hostname, 
                status: 'running' 
            }).populate('userId');
            console.log(`[Proxy] Custom domain lookup for ${hostname}:`, deployment ? 'found' : 'not found');
        } 
        // Handle subdomains
        else if (isSubdomainOfBase(hostname, BASE_DOMAIN)) {
            const subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
            if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                deployment = await Deployment.findOne({ 
                    subdomain: subdomain, 
                    status: 'running' 
                }).populate('userId');
                console.log(`[Proxy] Subdomain lookup for ${subdomain}:`, deployment ? 'found' : 'not found');
            }
        }

        if (deployment && deployment.port) {
            const user = deployment.userId;
            console.log(`[Proxy] Found deployment for ${hostname}, port: ${deployment.port}`);

            // Check bandwidth limits for trial users
            if (user && user.subscriptionStatus === 'trial' && user.bandwidthUsed >= TRIAL_BANDWIDTH_LIMIT) {
                return res.status(402).send('<h1>402 Payment Required</h1><p>Trial bandwidth limit exceeded. Please upgrade to a Pro plan.</p>');
            }

            const proxy = createProxyMiddleware({
                target: `http://localhost:${deployment.port}`,
                changeOrigin: true,
                ws: true,
                logLevel: 'warn',
                timeout: 30000,
                proxyTimeout: 30000,
                onError: (err, req, res) => {
                    console.error(`[Proxy] Error for ${hostname}:`, err.message);
                    if (!res.headersSent) {
                        res.status(502).send(`
                            <h1>502 Bad Gateway</h1>
                            <p>The application is temporarily unavailable.</p>
                            <p>This might be because:</p>
                            <ul>
                                <li>The application is starting up</li>
                                <li>The application has crashed</li>
                                <li>The port is not accessible</li>
                            </ul>
                            <p>Please try again in a few moments.</p>
                        `);
                    }
                },
                onProxyReq: (proxyReq, req, res) => {
                    console.log(`[Proxy] Forwarding ${req.method} ${req.url} to port ${deployment.port}`);
                },
                onProxyRes: (proxyRes, req, res) => {
                    // Track bandwidth usage for trial users
                    if (user && user.subscriptionStatus === 'trial') {
                        let totalSize = 0;
                        const originalWrite = res.write;
                        const originalEnd = res.end;

                        res.write = function(chunk) {
                            if (chunk) totalSize += Buffer.byteLength(chunk);
                            return originalWrite.apply(res, arguments);
                        };

                        res.end = function(chunk) {
                            if (chunk) totalSize += Buffer.byteLength(chunk);
                            if (totalSize > 0) {
                                User.findByIdAndUpdate(user._id, { 
                                    $inc: { bandwidthUsed: totalSize } 
                                }).exec().catch(console.error);
                            }
                            return originalEnd.apply(res, arguments);
                        };
                    }
                }
            });

            return proxy(req, res, next);
        } else {
            console.log(`[Proxy] No deployment found for ${hostname}`);
        }

        next();
    } catch (error) {
        console.error('[Proxy] Middleware error:', error);
        next();
    }
});

app.use(express.static(__dirname));

// --- Passport Configuration ---
passport.use(new GitHubStrategy({
    clientID: process.env.GITHUB_CLIENT_ID || 'REDACTED',
    clientSecret: process.env.GITHUB_CLIENT_SECRET || 'REDACTED',
    callbackURL: `https://${MAIN_APP_DOMAIN}/auth/github/callback`,
    // We no longer request the email scope from GitHub
    scope: ['repo']
},
async (accessToken, refreshToken, profile, done) => {
    try {
        let user = await User.findOne({ githubId: profile.id });

        if (!user) {
            // Create user without an email initially
            user = await User.create({
                githubId: profile.id,
                username: profile.username,
                email: null, // Email will be collected later
                accessToken,
                trialEnds: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
            });
            // Welcome email will be sent after the user provides their email
        } else {
            // Update existing user's info
            user.username = profile.username;
            user.accessToken = accessToken;
            await user.save();
        }
        done(null, user);
    } catch (err) {
        console.error('GitHub auth error:', err);
        done(err, null);
    }
}));

passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser(async (id, done) => {
    try {
        const user = await User.findById(id);
        done(null, user);
    } catch (err) {
        console.error('Deserialize user error:', err);
        done(err, null);
    }
});

// --- Authentication Middleware ---
function ensureAuthenticated(req, res, next) {
    if (req.isAuthenticated()) {
        return next();
    }
    res.status(401).json({ error: 'Unauthorized' });
}

// NEW: Middleware to check if user has provided an email
function ensureEmailProvided(req, res, next) {
    if (req.user && req.user.email) {
        return next();
    }
    res.status(403).json({ error: 'Email required to perform this action.' });
}

// --- Routes ---
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.get('/auth/github', passport.authenticate('github', { scope: ['repo'] }));
app.get('/auth/github/callback', passport.authenticate('github', { successRedirect: '/', failureRedirect: '/' }));

app.get('/api/user', async (req, res) => {
    try {
        if (req.isAuthenticated()) {
            const user = req.user.toObject();
            if (user.subscriptionStatus === 'trial' && new Date() > new Date(user.trialEnds)) {
                await User.findByIdAndUpdate(user._id, { subscriptionStatus: 'inactive' });
                user.subscriptionStatus = 'inactive';
            }
            res.json(user);
        } else {
            res.status(401).json({ error: 'Not authenticated' });
        }
    } catch (error) {
        console.error('Get user error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// FIXED: Email endpoint (both POST routes for consistency)
app.post('/api/user/email', ensureAuthenticated, async (req, res) => {
    const { email } = req.body;
    console.log('Received email update request:', { email, userId: req.user.id });
    
    if (!email || !/\S+@\S+\.\S+/.test(email)) {
        return res.status(400).json({ error: 'Invalid email format.' });
    }

    try {
        const user = await User.findById(req.user.id);
        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }
        if (user.email) {
            return res.status(400).json({ error: 'Email has already been set.' });
        }

        user.email = email;
        await user.save();

        // Send welcome email now that we have the address
        const { subject, html } = EmailTemplates.welcome(user.username);
        await sendEmail({ to: user.email, subject, html });

        console.log('Email updated successfully for user:', user.username);
        res.json({ success: true, message: 'Email updated successfully.', user });

    } catch (error) {
        console.error('Error saving email:', error);
        // Handle potential unique constraint violation
        if (error.code === 11000) {
            return res.status(409).json({ error: 'This email is already in use.' });
        }
        res.status(500).json({ error: 'Failed to save email.' });
    }
});

// Alternative endpoint for email updates (in case frontend is using this)
app.post('/api/email', ensureAuthenticated, async (req, res) => {
    const { email } = req.body;
    console.log('Received email update request (alt endpoint):', { email, userId: req.user.id });
    
    if (!email || !/\S+@\S+\.\S+/.test(email)) {
        return res.status(400).json({ error: 'Invalid email format.' });
    }

    try {
        const user = await User.findById(req.user.id);
        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }
        if (user.email) {
            return res.status(400).json({ error: 'Email has already been set.' });
        }

        user.email = email;
        await user.save();

        // Send welcome email now that we have the address
        const { subject, html } = EmailTemplates.welcome(user.username);
        await sendEmail({ to: user.email, subject, html });

        console.log('Email updated successfully for user:', user.username);
        res.json({ success: true, message: 'Email updated successfully.', user });

    } catch (error) {
        console.error('Error saving email:', error);
        // Handle potential unique constraint violation
        if (error.code === 11000) {
            return res.status(409).json({ error: 'This email is already in use.' });
        }
        res.status(500).json({ error: 'Failed to save email.' });
    }
});

app.get('/api/logout', (req, res, next) => {
    req.logout(function(err) {
        if (err) {
            console.error('Logout error:', err);
            return next(err);
        }
        req.session.destroy((err) => {
            if (err) {
                console.error('Session destroy error:', err);
            }
            res.clearCookie('connect.sid');
            res.redirect('/');
        });
    });
});

// --- Payment Routes ---
app.post('/api/create-invoice', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const orderId = `sub-${req.user.id}-${Date.now()}`;
        const ipnCallbackUrl = `https://${req.get('host')}/api/nowpayments-webhook`;

        const invoiceData = {
            price_amount: 3.00,
            price_currency: 'usd',
            order_id: orderId,
            ipn_callback_url: ipnCallbackUrl,
        };

        const response = await axios.post(`${NOWPAYMENTS_API_URL}/invoice`, invoiceData, {
            headers: { 'x-api-key': NOWPAYMENTS_API_KEY },
            timeout: 10000
        });

        if (response.data && response.data.id) {
            await User.findByIdAndUpdate(req.user.id, { nowPaymentsInvoiceId: response.data.id });
            res.json({ invoiceUrl: response.data.invoice_url });
        } else {
            throw new Error('Invalid response from NOWPayments API');
        }
    } catch (error) {
        console.error('Error creating NOWPayments invoice:', error.response ? error.response.data : error.message);
        res.status(500).json({ error: 'Failed to create payment invoice.' });
    }
});

const sortObject = (obj) => {
    if (typeof obj !== 'object' || obj === null) return obj;
    return Object.keys(obj).sort().reduce((result, key) => {
        result[key] = sortObject(obj[key]);
        return result;
    }, {});
};

app.post('/api/nowpayments-webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    try {
        const receivedSignature = req.headers['x-nowpayments-sig'];
        if (!receivedSignature) {
            return res.status(401).send('No signature provided.');
        }

        const body = JSON.parse(req.body.toString());
        const sortedBody = JSON.stringify(sortObject(body));
        const hmac = crypto.createHmac('sha512', NOWPAYMENTS_IPN_SECRET_KEY);
        hmac.update(sortedBody);
        const calculatedSignature = hmac.digest('hex');

        if (calculatedSignature !== receivedSignature) {
            console.warn('Invalid NOWPayments webhook signature received.');
            return res.status(401).send('Invalid signature.');
        }

        const { payment_status, invoice_id } = body;
        console.log(`Webhook received for invoice ${invoice_id} with status: ${payment_status}`);

        if (payment_status === 'finished') {
            const user = await User.findOne({ nowPaymentsInvoiceId: invoice_id });
            if (user && user.subscriptionStatus !== 'active') {
                user.subscriptionStatus = 'active';
                await user.save();
                console.log(`User ${user.username} subscription activated successfully.`);
            }
        }
        res.status(200).send('Webhook processed successfully.');
    } catch (error) {
        console.error('Webhook processing error:', error);
        res.status(500).send('Internal Server Error');
    }
});

// --- Deployment Helper Functions ---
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
    
    while (await Deployment.findOne({ subdomain: uniqueSubdomain })) {
        count++;
        uniqueSubdomain = `${subdomain}-${count}`;
    }
    
    return uniqueSubdomain;
}

async function performHealthCheck(port, retries = 5, delay = 5000) {
    for (let i = 0; i < retries; i++) {
        try {
            await axios.get(`http://localhost:${port}`, { timeout: 3000 });
            console.log(`[Health Check] Port ${port} is healthy`);
            return true;
        } catch (error) {
            console.log(`[Health Check] Port ${port} attempt ${i + 1} failed:`, error.message);
            if (i < retries - 1) {
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
    }
    console.log(`[Health Check] Port ${port} failed all attempts`);
    return false;
}

// --- Deployment Routes ---
// Apply ensureEmailProvided middleware to all deployment-related routes
app.get('/api/deployments', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const deployments = await Deployment.find({ userId: req.user._id });
        const deploymentsWithUrls = deployments.map(deployment => {
            const deploymentObj = deployment.toObject();
            if (deployment.subdomain) {
                deploymentObj.subdomainUrl = `https://${deployment.subdomain}.${BASE_DOMAIN}`;
            }
            return deploymentObj;
        });
        res.json(deploymentsWithUrls);
    } catch (error) {
        console.error('Fetch deployments error:', error);
        res.status(500).json({ error: 'Failed to fetch deployments' });
    }
});

app.get('/api/repos', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const response = await axios.get('https://api.github.com/user/repos?type=all&sort=updated&per_page=100', {
            headers: {
                'Authorization': `token ${req.user.accessToken}`,
                'User-Agent': 'Zeeploy-App'
            }
        });
        res.json(response.data);
    } catch (error) {
        console.error("Failed to fetch repos:", error.response ? error.response.data : error.message);
        res.status(500).json({ error: 'Failed to fetch repositories from GitHub.' });
    }
});

// --- Fixed Deploy Route ---
app.get('/api/deploy', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const logger = (message) => {
        if (!res.writableEnded) {
            try {
                res.write(`data: ${JSON.stringify(message)}\n\n`);
            } catch (err) {
                console.error('Logger error:', err);
            }
        }
    };

    const heartbeat = setInterval(() => logger({ type: 'heartbeat' }), 15000);
    req.on('close', () => clearInterval(heartbeat));

    try {
        if (req.user.subscriptionStatus === 'inactive' || (req.user.subscriptionStatus === 'trial' && new Date() >= new Date(req.user.trialEnds))) {
            logger({ log: "Your subscription is inactive or your trial has expired. Please upgrade.", done: true });
            return;
        }

        const { repoUrl, buildCommand, startCommand } = req.query;
        if (!repoUrl) {
            logger({ log: 'Error: Repository URL is required.', done: true });
            return;
        }
       // For static sites, startCommand can be empty. We'll handle it later.
        if (!startCommand && !(await detectLanguage(path.join(REPOS_DIR, repoUrl.split('/').pop().replace('.git', ''))) === 'static')) {
            logger({ log: 'Error: Start Command is required for non-static applications.', done: true });
            return;
        }

        if (activeDeployments[repoUrl] && activeDeployments[repoUrl].status === 'deploying') {
            logger({ log: 'A deployment for this repository is already in progress.', done: true });
            return;
        }

        let deployment = await Deployment.findOne({ repoUrl, userId: req.user._id });

        if (!deployment) {
            const repoName = repoUrl.split('/').pop().replace('.git', '');
            const subdomain = await generateUniqueSubdomain(repoName);
            deployment = await Deployment.create({
                userId: req.user._id,
                repoUrl,
                repoName,
                subdomain,
                buildCommand: buildCommand || null,
                startCommand: startCommand || null,
                status: 'deploying'
            });
        } else {
            if (!deployment.subdomain) {
                deployment.subdomain = await generateUniqueSubdomain(deployment.repoName);
            }
            deployment.buildCommand = buildCommand || deployment.buildCommand;
            deployment.startCommand = startCommand || deployment.startCommand;
            deployment.status = 'deploying';
            await deployment.save();
        }

        const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
        
        activeDeployments[repoUrl] = { status: 'deploying' };
        await triggerDirectExecutionDeployment(deployment, req.user, envVars, logger, buildCommand, startCommand);

    } catch (error) {
        console.error('Deploy error:', error);
        logger({ log: `Error starting deployment: ${error.message}`, done: true });
        if (req.query.repoUrl) delete activeDeployments[req.query.repoUrl];
    }
});

// --- Fixed Deployment Function ---
async function triggerDirectExecutionDeployment(deployment, user, envVars, logger, buildCommand, startCommand) {
    const { repoUrl, repoName } = deployment;
    const cloneDir = path.join(REPOS_DIR, repoName);
    const logFilePath = path.join(LOGS_DIR, `${repoName}.log`);
    
    // Clean up previous deployment
    if (activeDeployments[repoUrl] && activeDeployments[repoUrl].process) {
        try {
            const oldPort = activeDeployments[repoUrl].port;
            process.kill(-activeDeployments[repoUrl].process.pid, 'SIGTERM');
            if (oldPort) releasePort(oldPort);
            appendToLog('Terminated previous process for this deployment.');
            await new Promise(resolve => setTimeout(resolve, 2000));
        } catch (e) {
            appendToLog(`Error terminating previous process: ${e.message}`);
        }
        delete activeDeployments[repoUrl];
    }
    
    const newPort = generateRandomPort();
    let newProcess = null;

    const appendToLog = (data) => {
        const plainMessage = data.toString().replace(/[\u001b\u009b][[()#;?]*.?[0-9]{1,4}(?:;[0-9]{0,4})*.?[0-9A-ORZcf-nqry=><]/g, '');
        if (logger) logger({ log: plainMessage });
        try {
            fs.appendFileSync(logFilePath, plainMessage + '\n');
        } catch (err) {
            console.error('Error writing to log file:', err);
        }
    };

    try {
        fs.writeFileSync(logFilePath, `--- NEW DEPLOYMENT: ${new Date().toISOString()} ---\n`);
        appendToLog(`Starting deployment for ${repoName} on port ${newPort}...`);

        await Deployment.findByIdAndUpdate(deployment._id, {
            status: 'deploying',
            port: newPort
        });

        // Clean clone directory
        await fs.promises.rm(cloneDir, { recursive: true, force: true }).catch(() => {});
        
        // Clone repository
        const authenticatedUrl = repoUrl.replace('https://', `https://${user.accessToken}@`);
        appendToLog(`Cloning repository from ${repoUrl}...`);
        await execPromise(`git clone --depth 1 "${authenticatedUrl}" "${cloneDir}"`);
        appendToLog('Repository cloned successfully.');
        
        // Detect the language before the build phase
        const detectedLanguage = await detectLanguage(cloneDir);
        appendToLog(`Detected language: ${detectedLanguage}`);
        
        let finalStartCommand = startCommand;
        let isStatic = false;
        
        // Handle static site deployment
        if (detectedLanguage === 'static' && !startCommand) {
            appendToLog('Static site detected. Using `npx serve` to host files.');
            // If there's a build command, we assume it creates a build directory (e.g., 'build', 'dist')
            let serveDir = buildCommand ? (buildCommand.includes('build') ? 'build' : 'dist') : '.';
            finalStartCommand = `npx serve -s -l ${newPort} ${serveDir}`;
            isStatic = true;
        } else if (!startCommand) {
             throw new Error("Start command is required for this project type.");
        }
        
        await Deployment.findByIdAndUpdate(deployment._id, { language: detectedLanguage, isStatic });
        
        // Build phase
        if (buildCommand && buildCommand.trim() !== '') {
            appendToLog(`Running build command: ${buildCommand}`);
            const buildProcess = exec(buildCommand, { cwd: cloneDir, timeout: 300000 });
            buildProcess.stdout.on('data', appendToLog);
            buildProcess.stderr.on('data', appendToLog);

            await new Promise((resolve, reject) => {
                buildProcess.on('close', code => {
                    if (code === 0) {
                        appendToLog('Build completed successfully.');
                        resolve();
                    } else {
                        reject(new Error(`Build process failed with exit code ${code}`));
                    }
                });
                buildProcess.on('error', err => reject(new Error(`Build process error: ${err.message}`)));
            });
        } else {
            appendToLog('No build command specified, skipping build phase.');
        }

        // Start application
        appendToLog(`Starting application with command: ${finalStartCommand}`);
        const processEnv = { 
            ...process.env, 
            ...envVars.reduce((acc, v) => ({ ...acc, [v.key]: v.value }), {}), 
            PORT: newPort.toString(), 
            NODE_ENV: 'production' 
        };

        newProcess = spawn(finalStartCommand, [], { 
            cwd: cloneDir, 
            env: processEnv, 
            shell: true, 
            detached: true, 
            stdio: ['ignore', 'pipe', 'pipe'] 
        });
        
        newProcess.stdout.on('data', appendToLog);
        newProcess.stderr.on('data', appendToLog);

        // Update deployment status
        await Deployment.findByIdAndUpdate(deployment._id, {
            status: 'running',
            port: newPort,
            buildCommand: buildCommand || null,
            startCommand: finalStartCommand
        });
        
        const subdomainUrl = `https://${deployment.subdomain}.${BASE_DOMAIN}`;
        appendToLog(`Application started. Checking health on port ${newPort}...`);
        
        // Store process info
        activeDeployments[repoUrl] = { 
            process: newProcess, 
            port: newPort,
            status: 'running'
        };

        // Set up process event handlers
        newProcess.on('close', async (code, signal) => {
            appendToLog(`Process exited with code ${code}, signal ${signal}`);
            const currentActive = activeDeployments[repoUrl];
            if (currentActive && currentActive.process && currentActive.process.pid === newProcess.pid) {
                delete activeDeployments[repoUrl];
                releasePort(newPort);
                await Deployment.updateOne({ _id: deployment._id }, { status: 'failed' });
                appendToLog(`Deployment status set to 'failed'.`);
            }
        });

        newProcess.on('error', async (err) => {
            appendToLog(`Process error: ${err.message}`);
            await Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' });
            delete activeDeployments[repoUrl];
            releasePort(newPort);
        });

        // Health check
        appendToLog(`Performing health check on port ${newPort}...`);
        const isHealthy = await performHealthCheck(newPort);
        
        if (!isHealthy) {
            throw new Error(`Application failed health check on port ${newPort}`);
        }

        appendToLog('Health check passed successfully!');
        appendToLog(`Deployment completed successfully. Application is live at: ${subdomainUrl}`);
        
        // Send success email
        if (user.email) {
            const { subject, html } = EmailTemplates.deploymentSuccess(user.username, repoName, subdomainUrl);
            await sendEmail({ to: user.email, subject, html });
        }
        
        if (logger) {
            const updatedDeployment = await Deployment.findById(deployment._id);
            logger({ 
                log: `🚀 Deployment successful! Your app is now live at: ${subdomainUrl}`, 
                done: true, 
                deployment: {
                    ...updatedDeployment.toObject(),
                    subdomainUrl
                }
            });
        }

    } catch (error) {
        appendToLog(`DEPLOYMENT FAILED: ${error.message}`);
        
        // Cleanup on failure
        if (newProcess) {
            try { 
                process.kill(-newProcess.pid, 'SIGTERM'); 
            } catch (e) { 
                console.error('Error killing failed process:', e);
            }
        }
        
        releasePort(newPort);
        await Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' });
        
        if (logger) logger({ log: `❌ Deployment failed: ${error.message}`, done: true });
        delete activeDeployments[repoUrl];
    }
}

// --- Domain Management Routes ---
// This route is used by the frontend to save or update the custom domain for a deployment.
app.post('/api/deployments/:identifier/domain', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { identifier } = req.params;
        const { customDomain } = req.body;

        let deployment = await Deployment.findOne({ 
            userId: req.user._id,
            $or: [
                { repoName: identifier },
                { _id: mongoose.Types.ObjectId.isValid(identifier) ? identifier : null },
            ]
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found.' });
        }

        if (customDomain && !/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(customDomain)) {
            return res.status(400).json({ error: 'Invalid domain format provided.' });
        }

        if (customDomain) {
            // Check if another deployment already uses this domain
            const existingDeployment = await Deployment.findOne({ 
                customDomain,
                _id: { $ne: deployment._id }
            });
            if (existingDeployment) {
                return res.status(409).json({ error: 'This domain is already in use.' });
            }
        }

        const oldDomain = deployment.customDomain;
        deployment.customDomain = customDomain || null;
        await deployment.save();
        
        // Send email if a new domain was added
        if (customDomain && customDomain !== oldDomain && req.user.email) {
            const { subject, html } = EmailTemplates.domainConnected(req.user.username, deployment.repoName, customDomain);
            await sendEmail({ to: req.user.email, subject, html });
        }

        res.json({ 
            message: customDomain ? `Custom domain set to ${customDomain}` : 'Custom domain removed',
            deployment: {
                ...deployment.toObject(),
                subdomainUrl: `https://${deployment.subdomain}.${BASE_DOMAIN}`
            }
        });

    } catch (error) {
        console.error('Error setting custom domain:', error);
        res.status(500).json({ error: 'Failed to set custom domain.' });
    }
});

app.delete('/api/deployments/:repoName', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

        const active = activeDeployments[deployment.repoUrl];
        if (active && active.process) {
            try {
                process.kill(-active.process.pid, 'SIGTERM');
                if (active.port) releasePort(active.port);
            } catch (err) {
                console.error('Error killing process:', err);
                try {
                    active.process.kill('SIGKILL');
                } catch (killErr) {
                    console.error('Error force killing process:', killErr);
                }
            }
            delete activeDeployments[deployment.repoUrl];
        }

        const cloneDir = path.join(REPOS_DIR, repoName);
        const logFilePath = path.join(LOGS_DIR, `${repoName}.log`);

        try {
            await fs.promises.rm(cloneDir, { recursive: true, force: true });
        } catch (err) {
            console.warn('Failed to remove clone directory:', err);
        }

        try {
            if (fs.existsSync(logFilePath)) {
                await fs.promises.unlink(logFilePath);
            }
        } catch (err) {
            console.warn('Failed to remove log file:', err);
        }

        await EnvironmentVariable.deleteMany({ deploymentId: deployment._id });
        await Deployment.findByIdAndDelete(deployment._id);

        res.json({ message: 'Deployment deleted successfully.' });
    } catch (error) {
        console.error("Deletion error:", error);
        res.status(500).json({ error: 'Failed to delete deployment.' });
    }
});

// --- Domain Check Routes ---
// This route is used by the frontend to verify the DNS record status.
app.get('/api/check-domain-status/:domain', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    const { domain } = req.params;
    try {
        // Attempt to resolve the CNAME record for the user's custom domain
        const cnameRecords = await dnsPromises.resolveCname(domain);
        
        let overallStatus = 'dns_pending';
        // Check if any CNAME record points to our base domain
        if (cnameRecords.some(cname => cname.includes(BASE_DOMAIN))) {
            overallStatus = 'live'; // We assume if CNAME is correct, it's live. SSL will be handled by NGINX.
        }

        // Return the status to the frontend
        res.json({ overall: overallStatus });

    } catch (error) {
        // If DNS resolution fails, it means the record isn't set up yet
        if (['ENOTFOUND', 'ENODATA', 'NODATA'].includes(error.code)) {
            const deployment = await Deployment.findOne({ customDomain: domain, userId: req.user._id });
            if (deployment) {
                // If a deployment exists for this domain, but DNS is not found,
                // it means the DNS record hasn't propagated yet.
                res.json({ overall: 'dns_pending' });
            } else {
                // If no deployment exists for this domain, it's not configured.
                res.json({ overall: 'not_configured' });
            }
        } else {
            console.error(`DNS lookup error for ${domain}:`, error);
            res.status(500).json({ overall: 'error' });
        }
    }
});

// This route is for NGINX to handle the ACME challenge for SSL.
// It checks if a deployment exists for the requested domain to allow the TLS challenge.
app.get('/api/check-domain-tls', async (req, res) => {
    const domain = req.query.domain;
    const timestamp = new Date().toISOString();
    
    if (!domain) {
        console.log(`[${timestamp}] TLS Check: Denying request with no domain.`);
        return res.status(400).send("Bad Request: Domain query parameter is required.");
    }

    const domainRegex = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9](?:\.[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9])*$/;
    if (!domainRegex.test(domain)) {
        console.log(`[${timestamp}] TLS Check: Invalid domain format: ${domain}`);
        return res.status(400).send("Bad Request: Invalid domain format.");
    }

    try {
        let deployment;
        
        if (!domain.endsWith('.' + BASE_DOMAIN)) {
            deployment = await Deployment.findOne({ 
                customDomain: domain,
                status: 'running'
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
                console.log(`[${timestamp}] TLS Check: Denying certificate for ${domain} - User subscription inactive`);
                return res.status(403).send("User subscription inactive.");
            }
            console.log(`[${timestamp}] TLS Check: Allowing certificate for ${domain}`);
            return res.status(200).end();
        } else {
            console.log(`[${timestamp}] TLS Check: Denying certificate for unknown domain ${domain}`);
            return res.status(404).send("Domain not found.");
        }
    } catch (error) {
        console.error(`[${timestamp}] TLS Check Error for ${domain}:`, error);
        res.status(500).send("Internal Server Error");
    }
});

// --- Logs Routes ---
app.get('/api/logs/:repoName', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

        const logFilePath = path.join(LOGS_DIR, `${repoName}.log`);
        let logs = 'No logs found for this deployment.';
        if (fs.existsSync(logFilePath)) {
            logs = await fs.promises.readFile(logFilePath, 'utf-8');
        }
        res.json({ logs });
    } catch (error) {
        console.error('Get logs error:', error);
        res.status(500).json({ error: 'Failed to retrieve logs.' });
    }
});

app.get('/api/logs/stream/:repoName', ensureAuthenticated, ensureEmailProvided, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const { repoName } = req.params;
    const logFilePath = path.join(LOGS_DIR, `${repoName}.log`);
    let tail = null;

    const sendLog = (data) => {
        if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ log: data })}\n\n`);
        }
    };

    const startTailing = () => {
        try {
            tail = new Tail(logFilePath, { fromBeginning: true });
            tail.on("line", sendLog);
            tail.on("error", (error) => sendLog("Error reading log stream."));
            activeLogTails[repoName] = tail;
        } catch (err) {
            sendLog("Error creating log stream.");
        }
    };

    if (fs.existsSync(logFilePath)) {
        startTailing();
    } else {
        const fileCheckInterval = setInterval(() => {
            if (fs.existsSync(logFilePath)) {
                clearInterval(fileCheckInterval);
                startTailing();
            }
        }, 3000);
        req.on('close', () => clearInterval(fileCheckInterval));
    }

    req.on('close', () => {
        if (tail) {
            tail.unwatch();
            delete activeLogTails[repoName];
        }
        res.end();
    });
});

// --- Environment Variables Routes ---
app.get('/api/vars/:repoName', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const deployment = await Deployment.findOne({ repoName: req.params.repoName, userId: req.user._id });
        if (!deployment) return res.json([]);
        const vars = await EnvironmentVariable.find({ deploymentId: deployment._id });
        res.json(vars.map(v => ({ key: v.key, value: '••••••••' })));
    } catch (error) {
        console.error('Get env vars error:', error);
        res.status(500).json({ error: 'Failed to get environment variables' });
    }
});

app.post('/api/vars/:repoName', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { key, value } = req.body;
        const { repoName } = req.params;

        if (!key || !value) {
            return res.status(400).json({ error: 'Key and value are required' });
        }

        const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        if (!deployment) return res.status(404).json({ error: 'Deployment not found.' });

        await EnvironmentVariable.findOneAndUpdate(
            { deploymentId: deployment._id, key: key },
            { value: value },
            { upsert: true, new: true }
        );
        res.status(201).json({ message: 'Variable saved.' });
    } catch (error) {
        console.error('Save env var error:', error);
        res.status(500).json({ error: 'Failed to save environment variable' });
    }
});

// --- Startup Redeployment ---
async function redeployOnStartup() {
    console.log('Checking for deployments to restart...');
    try {
        const deploymentsToRestart = await Deployment.find({ status: 'running' });
        console.log(`Found ${deploymentsToRestart.length} deployments to restart.`);

        for (const deployment of deploymentsToRestart) {
            try {
                console.log(`Restarting deployment: ${deployment.repoName}`);
                const user = await User.findById(deployment.userId);

                if (!user) {
                    console.warn(`User not found for deployment ${deployment.repoName}, setting to paused.`);
                    await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused' });
                    continue;
                }

                const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
                const consoleLogger = (msg) => console.log(`[Startup: ${deployment.repoName}]`, msg.log || msg);
                
                await triggerDirectExecutionDeployment(
                    deployment, user, envVars, consoleLogger, 
                    deployment.buildCommand, deployment.startCommand
                );
                
                // Add delay between deployments to avoid overwhelming the system
                await new Promise(resolve => setTimeout(resolve, 2000));
                
            } catch (restartError) {
                console.error(`Error restarting deployment ${deployment.repoName}:`, restartError);
                await Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' });
            }
        }
        
        console.log('Finished startup redeployment process.');

    } catch (error) {
        console.error('Error during startup redeployment:', error);
    }
}

// --- Debug Routes ---
app.get('/api/deployments/debug', ensureAuthenticated, async (req, res) => {
    try {
        const deployments = await Deployment.find({ userId: req.user._id });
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
        console.error('Debug endpoint error:', error);
        res.status(500).json({ error: 'Failed to fetch debug info' });
    }
});

app.get('/health', (req, res) => {
    res.status(200).json({
        uptime: process.uptime(),
        message: 'OK',
        activeDeployments: Object.keys(activeDeployments).length,
        mongoStatus: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
        portsInUse: Array.from(portRegistry).length
    });
});

// --- Error Handler ---
app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- Process Handlers ---
process.on('uncaughtException', (err) => {
    console.error('Uncaught Exception:', err);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

const cleanup = async () => {
    console.log('Shutting down gracefully...');
    
    // Stop all active deployments
    Object.values(activeDeployments).forEach(dep => {
        if (dep.process) {
            try { 
                process.kill(-dep.process.pid, 'SIGTERM'); 
            } catch (e) {
                console.error('Error terminating process during cleanup:', e);
            }
        }
    });
    
    // Close log tails
    Object.values(activeLogTails).forEach(tail => {
        try {
            tail.unwatch();
        } catch (e) {
            console.error('Error closing log tail:', e);
        }
    });
    
    // Close database connection
    await mongoose.connection.close();
    process.exit(0);
};

process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);

// --- Server Startup ---
async function startServer() {
    try {
        console.log('Connecting to MongoDB...');
        await mongoose.connect(MONGODB_URI, {
            serverSelectionTimeoutMS: 30000,
        });
        console.log('MongoDB connected successfully.');

        // Verify SMTP connection on startup
        transporter.verify(function (error, success) {
            if (error) {
                console.error("SMTP Connection Error:", error);
            } else {
                console.log("📧 SMTP Server is ready to take our messages");
            }
        });

        const server = app.listen(PORT, () => {
            console.log(`🚀 Server running on http://localhost:${PORT}`);
            console.log(`📱 Main app: https://${MAIN_APP_DOMAIN}`);
            console.log(`🌐 Subdomains: *.${BASE_DOMAIN}`);
            console.log('🔄 Starting deployment recovery...');
            
            // Start redeployment after a short delay to ensure server is fully ready
            setTimeout(redeployOnStartup, 5000);
        });

        server.timeout = 0;
        server.keepAliveTimeout = 0;
        server.headersTimeout = 0;

    } catch (err) {
        console.error('Failed to start server:', err);
        process.exit(1);
    }
}

startServer();

module.exports = app;
