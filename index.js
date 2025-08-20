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
    email: { type: String, default: null }, // Email is now optional and null by default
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
    try {
        const files = await fs.promises.readdir(projectPath);
        if (files.includes('package.json')) return 'nodejs';
        if (files.includes('requirements.txt') || files.includes('Pipfile') || files.includes('setup.py')) return 'python';
        if (files.includes('go.mod')) return 'go';
        if (files.includes('index.html')) return 'static'; // Detect static sites
        return 'unknown';
    } catch (error) {
        console.error(`Error detecting language in ${projectPath}:`, error);
        return 'unknown';
    }
}

// --- Proxy Middleware (Fixed) ---
app.use(async (req, res, next) => {
    try {
        const hostname = req.hostname;
        let deployment;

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
        } 
        // Handle subdomains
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

            // Check bandwidth limits for trial users
            if (user && user.subscriptionStatus === 'trial' && user.bandwidthUsed >= TRIAL_BANDWIDTH_LIMIT) {
                return res.status(402).send('<h1>402 Payment Required</h1><p>Trial bandwidth limit exceeded. Please upgrade to a Pro plan.</p>');
            }

            const proxy = createProxyMiddleware({
                target: `http://localhost:${deployment.port}`,
                changeOrigin: true,
                ws: true,
                logLevel: 'silent',
                onError: (err, req, res) => {
                    console.error(`[Proxy] Error for ${hostname}:`, err.message);
                    if (!res.headersSent) {
                        res.status(502).send(`
                            <h1>502 Bad Gateway</h1>
                            <p>The application is temporarily unavailable.</p>
                        `);
                    }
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
        }

        next();
    } catch (error) {
        console.error('[Proxy] Middleware error:', error);
        next();
    }
});

// --- Static File Serving ---
// Serve index.html from the root directory
app.use(express.static(__dirname));
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});


// --- Passport Configuration ---
passport.use(new GitHubStrategy({
    clientID: process.env.GITHUB_CLIENT_ID || 'REDACTED',
    clientSecret: process.env.GITHUB_CLIENT_SECRET || 'REDACTED',
    callbackURL: `https://${MAIN_APP_DOMAIN}/auth/github/callback`,
    scope: ['repo'] // REMOVED 'user:email' scope
},
async (accessToken, refreshToken, profile, done) => {
    try {
        let user = await User.findOne({ githubId: profile.id });

        if (!user) {
            // Create user without an email
            user = await User.create({
                githubId: profile.id,
                username: profile.username,
                email: null, // Email is explicitly set to null for new users
                accessToken,
                trialEnds: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
            });
            // Welcome email is now sent after user provides it manually
        } else {
            // Update existing user info, but don't overwrite a manually entered email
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

function ensureAuthenticated(req, res, next) {
    if (req.isAuthenticated()) {
        return next();
    }
    res.status(401).json({ error: 'Unauthorized' });
}

// --- API Routes ---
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

// --- CORRECTED ROUTE: To save user's email and refresh session ---
app.post('/api/user/email', ensureAuthenticated, async (req, res, next) => {
    try {
        const { email } = req.body;
        if (!email || !/\S+@\S+\.\S+/.test(email)) {
            return res.status(400).json({ error: 'Invalid email format.' });
        }

        // Find the user to check if they already have an email
        const originalUser = await User.findById(req.user.id);
        if (!originalUser) {
             return res.status(404).json({ error: 'User not found.' });
        }
        const isFirstTime = !originalUser.email;

        // Update the user and get the new document
        const updatedUser = await User.findByIdAndUpdate(
            req.user.id,
            { $set: { email: email } },
            { new: true } // This option returns the updated document
        );

        if (!updatedUser) {
            return res.status(404).json({ error: 'Could not find user to update.' });
        }

        if (isFirstTime) {
            const { subject, html } = EmailTemplates.welcome(updatedUser.username);
            await sendEmail({ to: updatedUser.email, subject, html });
        }

        // Re-login the user to update the session with the new user object
        req.login(updatedUser, (err) => {
            if (err) {
                console.error('Error re-logging in user after email update:', err);
                return next(err); // Pass error to Express error handler
            }
            // Send the updated user object back to the client
            return res.json({ success: true, message: 'Email updated successfully.', user: updatedUser.toObject() });
        });

    } catch (error) {
        console.error('Update email error:', error);
        res.status(500).json({ error: 'Failed to update email.' });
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
app.post('/api/create-invoice', ensureAuthenticated, async (req, res) => {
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
            console.log(`[Health Check] Port ${port} attempt ${i + 1} failed.`);
            if (i < retries - 1) {
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
    }
    console.log(`[Health Check] Port ${port} failed all attempts`);
    return false;
}

// --- Deployment Routes ---
app.get('/api/deployments', ensureAuthenticated, async (req, res) => {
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

app.get('/api/repos', ensureAuthenticated, async (req, res) => {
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

app.get('/api/deploy', ensureAuthenticated, async (req, res) => {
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

async function triggerDirectExecutionDeployment(deployment, user, envVars, logger, buildCommand, startCommand) {
    const { repoUrl, repoName } = deployment;
    const cloneDir = path.join(REPOS_DIR, repoName);
    const logFilePath = path.join(LOGS_DIR, `${repoName}.log`);
    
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

        await fs.promises.rm(cloneDir, { recursive: true, force: true }).catch(() => {});
        
        const authenticatedUrl = repoUrl.replace('https://', `https://${user.accessToken}@`);
        appendToLog(`Cloning repository from ${repoUrl}...`);
        await execPromise(`git clone --depth 1 "${authenticatedUrl}" "${cloneDir}"`);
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

app.post('/api/deployments/:identifier/domain', ensureAuthenticated, async (req, res) => {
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

app.delete('/api/deployments/:repoName', ensureAuthenticated, async (req, res) => {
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
            }
            delete activeDeployments[deployment.repoUrl];
        }

        const cloneDir = path.join(REPOS_DIR, repoName);
        const logFilePath = path.join(LOGS_DIR, `${repoName}.log`);

        await fs.promises.rm(cloneDir, { recursive: true, force: true }).catch(err => console.warn('Failed to remove clone directory:', err));
        await fs.promises.unlink(logFilePath).catch(err => console.warn('Failed to remove log file:', err));

        await EnvironmentVariable.deleteMany({ deploymentId: deployment._id });
        await Deployment.findByIdAndDelete(deployment._id);

        res.json({ message: 'Deployment deleted successfully.' });
    } catch (error) {
        console.error("Deletion error:", error);
        res.status(500).json({ error: 'Failed to delete deployment.' });
    }
});

app.get('/api/check-domain-status/:domain', ensureAuthenticated, async (req, res) => {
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
            res.json({ overall: 'dns_pending' });
        } else {
            console.error(`DNS lookup error for ${domain}:`, error);
            res.status(500).json({ overall: 'error' });
        }
    }
});

app.get('/api/check-domain-tls', async (req, res) => {
    const domain = req.query.domain;
    if (!domain) {
        return res.status(400).send("Bad Request: Domain query parameter is required.");
    }

    try {
        let deployment;
        
        if (!domain.endsWith('.' + BASE_DOMAIN)) {
            deployment = await Deployment.findOne({ customDomain: domain, status: 'running' }).populate('userId');
        } else {
            const subdomain = getSubdomainFromHostname(domain, BASE_DOMAIN);
            if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                deployment = await Deployment.findOne({ subdomain: subdomain, status: 'running' }).populate('userId');
            }
        }
        
        if (deployment && deployment.userId.subscriptionStatus !== 'inactive') {
            return res.status(200).end();
        } else {
            return res.status(404).send("Domain not configured or user is inactive.");
        }
    } catch (error) {
        console.error(`TLS Check Error for ${domain}:`, error);
        res.status(500).send("Internal Server Error");
    }
});

app.get('/api/logs/:repoName', ensureAuthenticated, async (req, res) => {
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

app.get('/api/logs/stream/:repoName', ensureAuthenticated, (req, res) => {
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
    }
    
    req.on('close', () => {
        if (tail) {
            tail.unwatch();
            delete activeLogTails[repoName];
        }
        res.end();
    });
});

app.get('/api/vars/:repoName', ensureAuthenticated, async (req, res) => {
    try {
        const deployment = await Deployment.findOne({ repoName: req.params.repoName, userId: req.user._id });
        if (!deployment) return res.json([]);
        const vars = await EnvironmentVariable.find({ deploymentId: deployment._id });
        res.json(vars.map(v => ({ key: v.key, value: '••••••••' })));
    } catch (error) {
        res.status(500).json({ error: 'Failed to get environment variables' });
    }
});

app.post('/api/vars/:repoName', ensureAuthenticated, async (req, res) => {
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
                
                triggerDirectExecutionDeployment(
                    deployment, user, envVars, consoleLogger, 
                    deployment.buildCommand, deployment.startCommand
                );
                await new Promise(resolve => setTimeout(resolve, 2000));
            } catch (restartError) {
                console.error(`Error restarting deployment ${deployment.repoName}:`, restartError);
                await Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' });
            }
        }
    } catch (error) {
        console.error('Error during startup redeployment:', error);
    }
}

app.get('/health', (req, res) => res.status(200).json({ status: 'OK' }));

app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error' });
    }
});

process.on('SIGINT', async () => {
    console.log('Shutting down gracefully...');
    Object.values(activeDeployments).forEach(dep => {
        if (dep.process) {
            try { process.kill(-dep.process.pid, 'SIGTERM'); } catch (e) {}
        }
    });
    await mongoose.connection.close();
    process.exit(0);
});

async function startServer() {
    try {
        await mongoose.connect(MONGODB_URI);
        console.log('MongoDB connected successfully.');

        transporter.verify((error) => {
            if (error) console.error("SMTP Connection Error:", error);
            else console.log("📧 SMTP Server is ready.");
        });

        app.listen(PORT, () => {
            console.log(`🚀 Server running on http://localhost:${PORT}`);
            setTimeout(redeployOnStartup, 5000);
        });
    } catch (err) {
        console.error('Failed to start server:', err);
        process.exit(1);
    }
}

startServer();

module.exports = app;
