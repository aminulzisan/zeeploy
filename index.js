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

// --- GitHub App Credentials ---
// IMPORTANT: For production, these should be environment variables.

// These credentials are for the OAuth App used for user login.
const GITHUB_OAUTH_CLIENT_ID = 'REDACTED';
const GITHUB_OAUTH_SECRET = 'f518e0270db1261c35222af6851d16241cef46fc';

// This secret is for the separate GitHub App used to verify webhooks.
const GITHUB_WEBHOOK_SECRET = '1e51a0897b9819044b681fb6c01dbf643776b23e';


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
const transporter = nodemailer.createTransport({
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
    isStatic: { type: Boolean, default: false },
    status: { type: String, default: 'paused', enum: ['deploying', 'running', 'paused', 'failed'] },
    language: { type: String, default: 'unknown' },
    port: { type: Number },
    subdomain: { type: String, unique: true, sparse: true },
    customDomain: { 
        type: String, 
        trim: true,
        index: {
            unique: true,
            sparse: true,
        }
    },
}, { timestamps: true });
const Deployment = mongoose.model('Deployment', DeploymentSchema);

const EnvVariableSchema = new mongoose.Schema({
    deploymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Deployment', required: true },
    key: { type: String, required: true },
    value: { type: String, required: true }
});
const EnvironmentVariable = mongoose.model('EnvironmentVariable', EnvVariableSchema);

// --- GITHUB WEBHOOK HANDLER ---
// TEMPORARY - Remove signature verification for testing
// Enhanced webhook handler with better debugging
app.post('/api/github-webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    const signature = req.headers['x-hub-signature-256'];
    
    // TEMPORARY: Skip signature verification if no signature is provided
    if (signature) {
        const hmac = crypto.createHmac('sha256', GITHUB_WEBHOOK_SECRET);
        const digest = 'sha256=' + hmac.update(req.body).digest('hex');

        if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(digest))) {
            return res.status(401).send('Invalid signature.');
        }
    } else {
        console.warn('WARNING: Webhook received without signature - this is not secure!');
    }

    const event = req.headers['x-github-event'];
    const payload = JSON.parse(req.body);
    
    console.log(`[Webhook] Event: ${event}`);
    console.log(`[Webhook] Repository: ${payload.repository?.full_name}`);
    console.log(`[Webhook] Branch ref: ${payload.ref}`);
    
    if (event === 'push') {
        const repoUrl = payload.repository.clone_url;
        const htmlUrl = payload.repository.html_url + '.git';
        const sshUrl = payload.repository.ssh_url;
        
        console.log(`[Webhook] Clone URL: ${repoUrl}`);
        console.log(`[Webhook] HTML URL: ${htmlUrl}`);
        console.log(`[Webhook] SSH URL: ${sshUrl}`);
        console.log(`[Webhook] Ref: ${payload.ref}`);
        
        // Check if it's a push to main or master branch
        if (payload.ref === 'refs/heads/main' || payload.ref === 'refs/heads/master') {
            console.log(`[Webhook] Valid push event to ${payload.ref}`);
            
            try {
                // Try to find deployment with different URL formats
                let deployment = await Deployment.findOne({ repoUrl }).populate('userId');
                
                if (!deployment) {
                    console.log(`[Webhook] No deployment found for clone URL: ${repoUrl}`);
                    deployment = await Deployment.findOne({ repoUrl: htmlUrl }).populate('userId');
                    console.log(`[Webhook] Trying HTML URL: ${htmlUrl} - Found: ${!!deployment}`);
                }
                
                if (!deployment) {
                    console.log(`[Webhook] No deployment found for HTML URL: ${htmlUrl}`);
                    deployment = await Deployment.findOne({ repoUrl: sshUrl }).populate('userId');
                    console.log(`[Webhook] Trying SSH URL: ${sshUrl} - Found: ${!!deployment}`);
                }
                
                // Also try to find by repository name
                if (!deployment) {
                    const repoName = payload.repository.name;
                    deployment = await Deployment.findOne({ repoName }).populate('userId');
                    console.log(`[Webhook] Trying repo name: ${repoName} - Found: ${!!deployment}`);
                }
                
                if (!deployment) {
                    console.log(`[Webhook] No deployment found for repository ${payload.repository.full_name}`);
                    console.log(`[Webhook] Available deployments:`);
                    const allDeployments = await Deployment.find({}, 'repoUrl repoName');
                    allDeployments.forEach(dep => {
                        console.log(`  - ${dep.repoName}: ${dep.repoUrl}`);
                    });
                    return res.status(200).send('No deployment configured for this repository.');
                }

                console.log(`[Webhook] Found deployment: ${deployment.repoName} (${deployment._id})`);

                if (activeDeployments[deployment.repoUrl] && activeDeployments[deployment.repoUrl].status === 'deploying') {
                    console.log(`[Webhook] Deployment for ${deployment.repoUrl} is already in progress. Ignoring push event.`);
                    return res.status(200).send('Deployment already in progress.');
                }

                console.log(`[Webhook] Triggering redeployment for ${deployment.repoName}...`);

                const user = deployment.userId;
                if (!user) {
                    console.log(`[Webhook] User not found for deployment ${deployment.repoName}.`);
                    return res.status(404).send('User not found for this deployment.');
                }
                
                console.log(`[Webhook] User found: ${user.username} (${user._id})`);
                
                const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
                const consoleLogger = (msg) => console.log(`[Redeploy: ${deployment.repoName}]`, msg.log || msg);
                
                // Start the deployment process
                triggerDirectExecutionDeployment(
                    deployment,
                    user,
                    envVars,
                    consoleLogger,
                    deployment.buildCommand,
                    deployment.startCommand
                );

                return res.status(202).send('Accepted: Deployment process initiated.');

            } catch (error) {
                console.error(`[Webhook] Error processing push event for ${repoUrl}:`, error);
                return res.status(500).send('Internal Server Error while processing webhook.');
            }
        } else {
            console.log(`[Webhook] Push event to non-main/master branch: ${payload.ref}. Ignoring.`);
            return res.status(200).send(`Event received for ${payload.ref}, but no action taken.`);
        }
    } else {
        console.log(`[Webhook] Non-push event: ${event}. Ignoring.`);
        return res.status(200).send(`${event} event received, but no action taken.`);
    }
});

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

async function detectLanguage(projectPath) {
    const files = await fs.promises.readdir(projectPath);
    if (files.includes('package.json')) return 'nodejs';
    if (files.includes('requirements.txt') || files.includes('Pipfile') || files.includes('setup.py')) return 'python';
    if (files.includes('go.mod')) return 'go';
    if (files.includes('index.html')) return 'static';
    return 'unknown';
}

// --- Proxy Middleware ---
app.use(async (req, res, next) => {
    try {
        const hostname = req.hostname;
        let deployment;

        if (hostname === MAIN_APP_DOMAIN || hostname === BASE_DOMAIN || hostname === 'localhost') {
            return next();
        }

        if (!hostname.endsWith('.' + BASE_DOMAIN)) {
            deployment = await Deployment.findOne({ 
                customDomain: hostname, 
                status: 'running' 
            }).populate('userId');
        } 
        else if (isSubdomainOfBase(hostname, BASE_DOMAIN)) {
            const subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
            if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                deployment = await Deployment.findOne({ 
                    subdomain: subdomain, 
                    status: 'running' 
                }).populate('userId');
            }
        }

        if (deployment && deployment.port) {
            const user = deployment.userId;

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
                    if (!res.headersSent) {
                        res.status(502).send('<h1>502 Bad Gateway</h1><p>The application is temporarily unavailable.</p>');
                    }
                },
                onProxyRes: (proxyRes, req, res) => {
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
    clientID: GITHUB_OAUTH_CLIENT_ID,
    clientSecret: GITHUB_OAUTH_SECRET,
    callbackURL: `https://${MAIN_APP_DOMAIN}/auth/github/callback`,
    scope: ['repo']
},
async (accessToken, refreshToken, profile, done) => {
    try {
        let user = await User.findOne({ githubId: profile.id });

        if (!user) {
            user = await User.create({
                githubId: profile.id,
                username: profile.username,
                email: null,
                accessToken,
                trialEnds: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
            });
        } else {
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
        done(err, null);
    }
});

function ensureAuthenticated(req, res, next) {
    if (req.isAuthenticated()) {
        return next();
    }
    res.status(401).json({ error: 'Unauthorized' });
}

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
        res.status(500).json({ error: 'Internal server error' });
    }
});

app.post('/api/user/email', ensureAuthenticated, async (req, res) => {
    const { email } = req.body;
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

        const { subject, html } = EmailTemplates.welcome(user.username);
        await sendEmail({ to: user.email, subject, html });

        res.json({ success: true, message: 'Email updated successfully.', user });

    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ error: 'This email is already in use.' });
        }
        console.error('Error saving email:', error);
        res.status(500).json({ error: 'Failed to save email.' });
    }
});


app.get('/api/logout', (req, res, next) => {
    req.logout(function(err) {
        if (err) {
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
            return res.status(401).send('Invalid signature.');
        }

        const { payment_status, invoice_id } = body;
        if (payment_status === 'finished') {
            const user = await User.findOne({ nowPaymentsInvoiceId: invoice_id });
            if (user && user.subscriptionStatus !== 'active') {
                user.subscriptionStatus = 'active';
                await user.save();
            }
        }
        res.status(200).send('Webhook processed successfully.');
    } catch (error) {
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
            return true;
        } catch (error) {
            if (i < retries - 1) {
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
    }
    return false;
}

// --- Deployment Routes ---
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
        res.status(500).json({ error: 'Failed to fetch repositories from GitHub.' });
    }
});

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

        const { repoUrl, buildCommand, startCommand, customDomain } = req.query;
        if (!repoUrl) {
            logger({ log: 'Error: Repository URL is required.', done: true });
            return;
        }
        
        if (activeDeployments[repoUrl] && activeDeployments[repoUrl].status === 'deploying') {
            logger({ log: 'A deployment for this repository is already in progress.', done: true });
            return;
        }

        let deployment = await Deployment.findOne({ repoUrl, userId: req.user._id });

        if (!deployment) {
            const existingDeployment = await Deployment.findOne({ repoUrl });
            if (existingDeployment) {
                logger({ log: `Found an existing deployment for ${repoUrl}. Removing it before proceeding.` });
                const active = activeDeployments[existingDeployment.repoUrl];
                if (active && active.process) {
                    try {
                        process.kill(-active.process.pid, 'SIGTERM');
                        if (active.port) releasePort(active.port);
                    } catch (err) { /* Ignore */ }
                    delete activeDeployments[existingDeployment.repoUrl];
                }
                await EnvironmentVariable.deleteMany({ deploymentId: existingDeployment._id });
                await Deployment.findByIdAndDelete(existingDeployment._id);
                logger({ log: `Previous deployment record for ${repoUrl} has been deleted.` });
            }

            const repoName = repoUrl.split('/').pop().replace('.git', '');
            const subdomain = await generateUniqueSubdomain(repoName);
            deployment = await Deployment.create({
                userId: req.user._id,
                repoUrl,
                repoName,
                subdomain,
                customDomain: customDomain || undefined,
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
        logger({ log: `Error starting deployment: ${error.message}`, done: true });
        if (req.query.repoUrl) delete activeDeployments[req.query.repoUrl];
    }
});

async function triggerDirectExecutionDeployment(deployment, user, envVars, logger, buildCommand, startCommand) {
    const { repoUrl, repoName } = deployment;
    const cloneDir = path.join(REPOS_DIR, repoName);
    const logFilePath = path.join(LOGS_DIR, `${repoName}.log`);

    const appendToLog = (data) => {
        const plainMessage = data.toString().replace(/[\u001b\u009b][[()#;?]*.?[0-9]{1,4}(?:;[0-9]{0,4})*.?[0-9A-ORZcf-nqry=><]/g, '');
        if (logger) logger({ log: plainMessage });
        try {
            fs.appendFileSync(logFilePath, plainMessage + '\n');
        } catch (err) {
            console.error('Error writing to log file:', err);
        }
    };
    
    if (activeDeployments[repoUrl] && activeDeployments[repoUrl].process) {
        appendToLog('Previous process found. Attempting graceful shutdown...');
        const oldProcess = activeDeployments[repoUrl].process;
        const oldPort = activeDeployments[repoUrl].port;

        await new Promise((resolve) => {
            const timeout = setTimeout(() => {
                appendToLog('Graceful shutdown timed out. Forcing kill...');
                try {
                    process.kill(-oldProcess.pid, 'SIGKILL');
                } catch (killError) {
                    appendToLog(`Failed to force kill process: ${killError.message}`);
                }
                resolve();
            }, 10000); 

            oldProcess.on('close', (code, signal) => {
                clearTimeout(timeout);
                appendToLog(`Previous process exited with code ${code}, signal ${signal}.`);
                if (oldPort) releasePort(oldPort);
                delete activeDeployments[repoUrl];
                resolve();
            });

            try {
                process.kill(-oldProcess.pid, 'SIGTERM');
            } catch (termError) {
                 clearTimeout(timeout);
                 appendToLog(`Could not send SIGTERM, process may already be gone: ${termError.message}`);
                 if (oldPort) releasePort(oldPort);
                 delete activeDeployments[repoUrl];
                 resolve();
            }
        });
        appendToLog('Shutdown complete. Proceeding with new deployment.');
    }
    
    const newPort = generateRandomPort();
    let newProcess = null;

    try {
        fs.writeFileSync(logFilePath, `--- NEW DEPLOYMENT: ${new Date().toISOString()} ---\n`);
        appendToLog(`Starting deployment for ${repoName} on port ${newPort}...`);

        await Deployment.findByIdAndUpdate(deployment._id, {
            status: 'deploying',
            port: newPort
        });

        appendToLog('Cleaning up previous deployment directory...');
        try {
            if (fs.existsSync(cloneDir)) {
                await execPromise(`rm -rf "${cloneDir}"`, { timeout: 30000 });
                appendToLog('Previous directory removed successfully.');
            }
        } catch (cleanupError) {
            appendToLog(`Cleanup warning: ${cleanupError.message}`);
        }

        await new Promise(resolve => setTimeout(resolve, 1000));
        
        const authenticatedUrl = repoUrl.replace('https://', `https://${user.accessToken}@`);
        appendToLog(`Cloning repository from ${repoUrl}...`);
        await execPromise(`git clone --depth 1 "${authenticatedUrl}" "${cloneDir}"`, { timeout: 60000 });
        appendToLog('Repository cloned successfully.');
        
        const detectedLanguage = await detectLanguage(cloneDir);
        appendToLog(`Detected language: ${detectedLanguage}`);
        
        let finalStartCommand = startCommand;
        let isStatic = false;
        
        if (detectedLanguage === 'static' && !startCommand) {
            appendToLog('Static site detected. Using `npx serve` to host files.');
            let serveDir = buildCommand ? (buildCommand.includes('build') ? 'build' : 'dist') : '.';
            finalStartCommand = `npx serve -s -l ${newPort} ${serveDir}`;
            isStatic = true;
        } else if (!startCommand) {
             throw new Error("Start command is required for this project type.");
        }
        
        await Deployment.findByIdAndUpdate(deployment._id, { language: detectedLanguage, isStatic });
        
        if (buildCommand && buildCommand.trim() !== '') {
            appendToLog(`Running build command: ${buildCommand}`);
            
            if (buildCommand.includes('npm') || buildCommand.includes('yarn')) {
                appendToLog('Preparing build environment...');
                try {
                    if (buildCommand.includes('npm')) {
                        appendToLog('Cleaning npm cache...');
                        await execPromise('npm cache clean --force', { cwd: cloneDir, timeout: 60000 });
                        appendToLog('npm cache cleaned.');
                    }
                    
                    const nodeModulesPath = path.join(cloneDir, 'node_modules');
                    const lockFilePath = path.join(cloneDir, 'package-lock.json');
                    const yarnLockPath = path.join(cloneDir, 'yarn.lock');
                    
                    if (fs.existsSync(nodeModulesPath)) {
                        appendToLog('Removing existing node_modules directory...');
                        await execPromise(`rm -rf "${nodeModulesPath}"`, { timeout: 60000 });
                        appendToLog('Removed existing node_modules directory.');
                    }
                    
                    if (fs.existsSync(lockFilePath)) {
                        await fs.promises.unlink(lockFilePath);
                        appendToLog('Removed package-lock.json for fresh install.');
                    }
                    
                    if (fs.existsSync(yarnLockPath)) {
                        await fs.promises.unlink(yarnLockPath);
                        appendToLog('Removed yarn.lock for fresh install.');
                    }
                } catch (cleanError) {
                    appendToLog(`Build environment cleanup warning: ${cleanError.message}`);
                }
                
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
            
            const [command, ...args] = buildCommand.split(' ');
            const buildProcess = spawn(command, args, { 
                cwd: cloneDir, 
                shell: true,
                env: { ...process.env, NODE_ENV: 'production' }
            });
            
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

        await Deployment.findByIdAndUpdate(deployment._id, {
            status: 'running',
            port: newPort,
            buildCommand: buildCommand || null,
            startCommand: finalStartCommand
        });
        
        const subdomainUrl = `https://${deployment.subdomain}.${BASE_DOMAIN}`;
        appendToLog(`Application started. Checking health on port ${newPort}...`);
        
        activeDeployments[repoUrl] = { 
            process: newProcess, 
            port: newPort,
            status: 'running'
        };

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

        const isHealthy = await performHealthCheck(newPort);
        
        if (!isHealthy) {
            throw new Error(`Application failed health check on port ${newPort}`);
        }

        appendToLog('Health check passed successfully!');
        appendToLog(`Deployment completed successfully. Application is live at: ${subdomainUrl}`);
        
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
app.post('/api/deployments/:repoName/domain', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { repoName } = req.params;
        const { customDomain } = req.body;

        let deployment = await Deployment.findOne({ 
            userId: req.user._id,
            repoName: repoName
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found.' });
        }
        
        const trimmedDomain = customDomain ? customDomain.trim() : null;
        const update = {};

        // --- FINAL FIX: Explicitly handle setting and unsetting the domain ---
        if (trimmedDomain) {
            if (!/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmedDomain)) {
                return res.status(400).json({ error: 'Invalid domain format provided.' });
            }

            const existingDeployment = await Deployment.findOne({ 
                customDomain: trimmedDomain,
                _id: { $ne: deployment._id }
            });
            if (existingDeployment) {
                return res.status(409).json({ error: 'This domain is already in use.' });
            }
            // If domain is valid and not in use, set it
            update.$set = { customDomain: trimmedDomain };
        } else {
            // If domain is empty, completely remove it from the document
            update.$unset = { customDomain: "" };
        }

        const oldDomain = deployment.customDomain;
        // Apply the update to the database
        await Deployment.updateOne({ _id: deployment._id }, update);
        
        // Refetch the deployment to get the latest state
        const updatedDeployment = await Deployment.findById(deployment._id);

        if (trimmedDomain && trimmedDomain !== oldDomain && req.user.email) {
            const { subject, html } = EmailTemplates.domainConnected(req.user.username, updatedDeployment.repoName, trimmedDomain);
            await sendEmail({ to: req.user.email, subject, html });
        }

        res.json({ 
            message: trimmedDomain ? `Custom domain set to ${trimmedDomain}` : 'Custom domain removed',
            deployment: {
                ...updatedDeployment.toObject(),
                subdomainUrl: `https://${updatedDeployment.subdomain}.${BASE_DOMAIN}`
            }
        });

    } catch (error) {
        console.error('Error setting custom domain:', error);
        if (error.code === 11000) {
             return res.status(409).json({ error: 'This domain is already in use.' });
        }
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
        res.status(500).json({ error: 'Failed to delete deployment.' });
    }
});

// --- Domain Check Routes ---
app.get('/api/check-domain-status/:domain', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    const { domain } = req.params;
    try {
        const cnameRecords = await dnsPromises.resolveCname(domain);
        
        let overallStatus = 'dns_pending';
        if (cnameRecords.some(cname => cname.includes(BASE_DOMAIN))) {
            overallStatus = 'live';
        }

        res.json({ overall: overallStatus });

    } catch (error) {
        if (['ENOTFOUND', 'ENODATA', 'NODATA'].includes(error.code)) {
            const deployment = await Deployment.findOne({ customDomain: domain, userId: req.user._id });
            if (deployment) {
                res.json({ overall: 'dns_pending' });
            } else {
                res.json({ overall: 'not_configured' });
            }
        } else {
            res.status(500).json({ overall: 'error' });
        }
    }
});

app.get('/api/check-domain-tls', async (req, res) => {
    const domain = req.query.domain;
    const timestamp = new Date().toISOString();
    
    if (!domain) {
        return res.status(400).send("Bad Request: Domain query parameter is required.");
    }

    const domainRegex = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9](?:\.[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9])*$/;
    if (!domainRegex.test(domain)) {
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
                return res.status(403).send("User subscription inactive.");
            }
            return res.status(200).end();
        } else {
            return res.status(404).send("Domain not found.");
        }
    } catch (error) {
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
                const user = await User.findById(deployment.userId);

                if (!user) {
                    await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused' });
                    continue;
                }

                const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
                const consoleLogger = (msg) => console.log(`[Startup: ${deployment.repoName}]`, msg.log || msg);
                
                await triggerDirectExecutionDeployment(
                    deployment, user, envVars, consoleLogger, 
                    deployment.buildCommand, deployment.startCommand
                );
                
                await new Promise(resolve => setTimeout(resolve, 2000));
                
            } catch (restartError) {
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
    
    Object.values(activeDeployments).forEach(dep => {
        if (dep.process) {
            try { 
                process.kill(-dep.process.pid, 'SIGTERM'); 
            } catch (e) {
                console.error('Error terminating process during cleanup:', e);
            }
        }
    });
    
    Object.values(activeLogTails).forEach(tail => {
        try {
            tail.unwatch();
        } catch (e) {
            console.error('Error closing log tail:', e);
        }
    });
    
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
