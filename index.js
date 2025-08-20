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

// --- Email Configuration ---
const emailConfig = {
    host: 'REDACTED',
    port: 465,
    secure: true, // use SSL
    auth: {
        user: 'REDACTED',
        pass: 'ZISAN#3344'
    }
};
const mailer = nodemailer.createTransport(emailConfig);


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

// --- Database Schemas ---
const UserSchema = new mongoose.Schema({
    githubId: { type: String, required: true, unique: true },
    username: { type: String, required: true },
    email: { type: String },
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
    deploymentType: { type: String, default: 'nodejs', enum: ['nodejs', 'static'] },
    buildCommand: { type: String },
    startCommand: { type: String },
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

// --- Email Helper Functions ---
const sendEmail = async (to, subject, html) => {
    if (!to) {
        console.warn(`Attempted to send email with no recipient. Subject: ${subject}`);
        return;
    }
    try {
        await mailer.sendMail({
            from: '"Zeeploy" <REDACTED>',
            to,
            subject,
            html
        });
        console.log(`Email sent to ${to} with subject: ${subject}`);
    } catch (error) {
        console.error(`Failed to send email to ${to}:`, error);
    }
};

const getWelcomeEmailHTML = (username) => `
<div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
  <div style="background-color: #8b5cf6; color: white; padding: 20px; text-align: center;">
    <h1 style="margin: 0; font-size: 24px;">Welcome to Zeeploy!</h1>
  </div>
  <div style="padding: 20px;">
    <h2 style="color: #8b5cf6;">Hello, ${username}!</h2>
    <p>We're thrilled to have you on board. Zeeploy makes deploying your applications a breeze.</p>
    <p>You can now connect your GitHub repositories and deploy your projects in just a few clicks. Get ready to experience the future of cloud deployment.</p>
    <a href="https://${MAIN_APP_DOMAIN}" style="display: inline-block; background-color: #8b5cf6; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; margin-top: 15px;">Go to Dashboard</a>
    <p style="margin-top: 20px;">Happy deploying!</p>
    <p><strong>The Zeeploy Team</strong></p>
  </div>
  <div style="background-color: #f7f7f7; color: #777; padding: 15px; text-align: center; font-size: 12px;">
    <p>You received this email because you signed up on Zeeploy.xyz.</p>
  </div>
</div>`;

const getDeploymentSuccessEmailHTML = (username, repoName, url) => `
<div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
  <div style="background-color: #10b981; color: white; padding: 20px; text-align: center;">
    <h1 style="margin: 0; font-size: 24px;">Deployment Successful!</h1>
  </div>
  <div style="padding: 20px;">
    <h2 style="color: #10b981;">Hi, ${username}!</h2>
    <p>Great news! Your project <strong>${repoName}</strong> has been successfully deployed.</p>
    <p>Your application is now live and accessible at the following URL:</p>
    <p style="text-align: center; margin: 20px 0;">
      <a href="${url}" style="display: inline-block; background-color: #10b981; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px;">Visit Your App</a>
    </p>
    <p>You can manage your deployment, view logs, and set environment variables from your Zeeploy dashboard.</p>
    <p style="margin-top: 20px;">Happy coding!</p>
    <p><strong>The Zeeploy Team</strong></p>
  </div>
</div>`;

const getDomainConnectedEmailHTML = (username, repoName, domain) => `
<div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
  <div style="background-color: #3b82f6; color: white; padding: 20px; text-align: center;">
    <h1 style="margin: 0; font-size: 24px;">Domain Connected!</h1>
  </div>
  <div style="padding: 20px;">
    <h2 style="color: #3b82f6;">Hi, ${username}!</h2>
    <p>Your custom domain <strong>${domain}</strong> is now successfully connected to your project <strong>${repoName}</strong>.</p>
    <p>You can now access your application at:</p>
    <p style="text-align: center; margin: 20px 0;">
      <a href="https://${domain}" style="display: inline-block; background-color: #3b82f6; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px;">https://${domain}</a>
    </p>
    <p>If you have any questions, feel free to reach out to our support.</p>
    <p><strong>The Zeeploy Team</strong></p>
  </div>
</div>`;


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
            deployment = await Deployment.findOne({ customDomain: hostname, status: 'running' }).populate('userId');
        } 
        else if (isSubdomainOfBase(hostname, BASE_DOMAIN)) {
            const subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
            if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                deployment = await Deployment.findOne({ subdomain: subdomain, status: 'running' }).populate('userId');
            }
        }

        if (deployment) {
            const user = deployment.userId;
            if (user && user.subscriptionStatus === 'trial' && user.bandwidthUsed >= TRIAL_BANDWIDTH_LIMIT) {
                return res.status(402).send('<h1>402 Payment Required</h1><p>Trial bandwidth limit exceeded. Please upgrade to a Pro plan.</p>');
            }

            // Handle static deployments
            if (deployment.deploymentType === 'static') {
                const staticPath = path.join(REPOS_DIR, deployment.repoName);
                 // This will serve index.html for root requests to the directory
                return express.static(staticPath, { index: 'index.html' })(req, res, next);
            }

            // Handle dynamic deployments
            if (deployment.port) {
                const proxy = createProxyMiddleware({
                    target: `http://localhost:${deployment.port}`,
                    changeOrigin: true, ws: true, logLevel: 'warn', timeout: 30000, proxyTimeout: 30000,
                    onError: (err, req, res) => {
                        if (!res.headersSent) res.status(502).send('<h1>502 Bad Gateway</h1><p>The application is temporarily unavailable.</p>');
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
                                if (totalSize > 0) User.findByIdAndUpdate(user._id, { $inc: { bandwidthUsed: totalSize } }).exec().catch(console.error);
                                return originalEnd.apply(res, arguments);
                            };
                        }
                    }
                });
                return proxy(req, res, next);
            }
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
    scope: ['user:email', 'repo']
},
async (accessToken, refreshToken, profile, done) => {
    try {
        let user = await User.findOne({ githubId: profile.id });
        const primaryEmail = profile.emails && profile.emails.find(e => e.primary);

        if (!user) {
            user = await User.create({
                githubId: profile.id,
                username: profile.username,
                email: primaryEmail ? primaryEmail.value : null,
                accessToken,
                trialEnds: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000)
            });
            if (user.email) {
                await sendEmail(user.email, 'Welcome to Zeeploy!', getWelcomeEmailHTML(user.username));
            }
        } else {
            user.username = profile.username;
            user.accessToken = accessToken;
            if (!user.email && primaryEmail) {
                user.email = primaryEmail.value;
            }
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

// --- Routes ---
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.get('/auth/github', passport.authenticate('github', { scope: ['user:email', 'repo'] }));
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

app.post('/api/user/email', ensureAuthenticated, async (req, res) => {
    try {
        const { email } = req.body;
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ error: 'Invalid email format.' });
        }
        const user = await User.findById(req.user.id);
        const isNewEmail = !user.email;
        user.email = email;
        await user.save();
        if (isNewEmail) {
            await sendEmail(user.email, 'Welcome to Zeeploy!', getWelcomeEmailHTML(user.username));
        }
        res.json({ message: 'Email saved successfully.' });
    } catch (error) {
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
app.get('/api/deployments', ensureAuthenticated, async (req, res) => {
    try {
        const deployments = await Deployment.find({ userId: req.user._id });
        res.json(deployments);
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
        const { repoUrl, buildCommand, startCommand, deploymentType } = req.query;
        if (!repoUrl || !deploymentType) return logger({ log: 'Error: Repo URL and deployment type are required.', done: true });
        if (deploymentType === 'nodejs' && !startCommand) return logger({ log: 'Error: Start Command is required for Node.js apps.', done: true });
        if (activeDeployments[repoUrl]?.status === 'deploying') return logger({ log: 'Deployment already in progress.', done: true });

        let deployment = await Deployment.findOne({ repoUrl, userId: req.user._id });
        if (!deployment) {
            const repoName = repoUrl.split('/').pop().replace('.git', '');
            deployment = await Deployment.create({
                userId: req.user._id, repoUrl, repoName, deploymentType,
                subdomain: await generateUniqueSubdomain(repoName),
                buildCommand: buildCommand || null, startCommand: startCommand || null, status: 'deploying'
            });
        } else {
            deployment.set({ buildCommand, startCommand, deploymentType, status: 'deploying' });
            if (!deployment.subdomain) deployment.subdomain = await generateUniqueSubdomain(deployment.repoName);
            await deployment.save();
        }
        
        activeDeployments[repoUrl] = { status: 'deploying' };
        await triggerDeployment(deployment, req.user, logger);

    } catch (error) {
        logger({ log: `Error: ${error.message}`, done: true });
        if (req.query.repoUrl) delete activeDeployments[req.query.repoUrl];
    }
});

async function triggerDeployment(deployment, user, logger) {
    const { repoUrl, repoName, buildCommand, startCommand, deploymentType } = deployment;
    const cloneDir = path.join(REPOS_DIR, repoName);
    const logFilePath = path.join(LOGS_DIR, `${repoName}.log`);
    
    if (activeDeployments[repoUrl]?.process) {
        try {
            process.kill(-activeDeployments[repoUrl].process.pid, 'SIGTERM');
            if (activeDeployments[repoUrl].port) releasePort(activeDeployments[repoUrl].port);
        } catch (e) {}
    }
    
    const appendToLog = (data) => {
        const plain = data.toString().replace(/[\u001b\u009b][[()#;?]*.?[0-9]{1,4}(?:;[0-9]{0,4})*.?[0-9A-ORZcf-nqry=><]/g, '');
        logger({ log: plain });
        fs.appendFileSync(logFilePath, plain + '\n');
    };

    let newPort = null;
    try {
        fs.writeFileSync(logFilePath, `--- DEPLOYMENT: ${new Date().toISOString()} ---\n`);
        appendToLog(`Deploying ${repoName} as ${deploymentType}...`);
        
        await fs.promises.rm(cloneDir, { recursive: true, force: true }).catch(() => {});
        const authenticatedUrl = repoUrl.replace('https://', `https://${user.accessToken}@`);
        await execPromise(`git clone --depth 1 "${authenticatedUrl}" "${cloneDir}"`);
        appendToLog('Repo cloned.');
        
        deployment.language = await detectLanguage(cloneDir);
        
        if (buildCommand) {
            appendToLog(`Build command: ${buildCommand}`);
            await new Promise((resolve, reject) => {
                const p = exec(buildCommand, { cwd: cloneDir });
                p.stdout.on('data', appendToLog); p.stderr.on('data', appendToLog);
                p.on('close', code => code === 0 ? resolve() : reject(new Error(`Build failed with exit code: ${code}`)));
            });
        }

        if (deploymentType === 'static') {
            deployment.status = 'running';
            deployment.port = null; // No port for static
            await deployment.save();
            appendToLog('Static deployment successful.');
            const url = `https://${deployment.subdomain}.${BASE_DOMAIN}`;
            if (user.email) await sendEmail(user.email, `Deployment Success: ${repoName}`, getDeploymentSuccessEmailHTML(user.username, repoName, url));
            logger({ log: `🚀 Live at: ${url}`, done: true, deployment: deployment.toObject() });
            delete activeDeployments[repoUrl];
            return;
        }

        // Dynamic (Node.js) deployment continues
        newPort = generateRandomPort();
        deployment.port = newPort;
        appendToLog(`Starting on port ${newPort} with: ${startCommand}`);
        const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
        const processEnv = { ...process.env, ...envVars.reduce((acc, v) => ({ ...acc, [v.key]: v.value }), {}), PORT: newPort };
        const newProcess = spawn(startCommand, [], { cwd: cloneDir, env: processEnv, shell: true, detached: true });
        newProcess.stdout.on('data', appendToLog); newProcess.stderr.on('data', appendToLog);
        
        activeDeployments[repoUrl] = { process: newProcess, port: newPort, status: 'running' };
        newProcess.on('close', async (code) => {
            if (activeDeployments[repoUrl]?.process?.pid === newProcess.pid) {
                delete activeDeployments[repoUrl];
                releasePort(newPort);
                await Deployment.updateOne({ _id: deployment._id }, { status: 'failed' });
            }
        });

        if (!await performHealthCheck(newPort)) throw new Error('Health check failed.');
        
        deployment.status = 'running';
        await deployment.save();
        const url = `https://${deployment.subdomain}.${BASE_DOMAIN}`;
        if (user.email) await sendEmail(user.email, `Deployment Success: ${repoName}`, getDeploymentSuccessEmailHTML(user.username, repoName, url));
        logger({ log: `🚀 Live at: ${url}`, done: true, deployment: deployment.toObject() });

    } catch (error) {
        appendToLog(`DEPLOY FAILED: ${error.message}`);
        if (newPort) releasePort(newPort);
        await Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' });
        logger({ log: `❌ Failed: ${error.message}`, done: true });
        delete activeDeployments[repoUrl];
    }
}

// --- Domain Management & Deletion ---
app.post('/api/deployments/:repoName/domain', ensureAuthenticated, async (req, res) => {
    const { repoName } = req.params;
    const { customDomain } = req.body;
    const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found.' });
    if (customDomain && await Deployment.findOne({ customDomain, _id: { $ne: deployment._id } })) {
        return res.status(409).json({ error: 'Domain already in use.' });
    }
    deployment.customDomain = customDomain || null;
    await deployment.save();
    if (customDomain && req.user.email) {
        await sendEmail(req.user.email, `Domain Connected: ${customDomain}`, getDomainConnectedEmailHTML(req.user.username, repoName, customDomain));
    }
    res.json({ message: 'Domain updated.', deployment });
});

app.delete('/api/deployments/:repoName', ensureAuthenticated, async (req, res) => {
    const { repoName } = req.params;
    const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });
    if (activeDeployments[deployment.repoUrl]?.process) {
        try { process.kill(-activeDeployments[deployment.repoUrl].process.pid, 'SIGTERM'); } catch (e) {}
        delete activeDeployments[deployment.repoUrl];
    }
    await fs.promises.rm(path.join(REPOS_DIR, repoName), { recursive: true, force: true }).catch(() => {});
    await fs.promises.unlink(path.join(LOGS_DIR, `${repoName}.log`)).catch(() => {});
    await EnvironmentVariable.deleteMany({ deploymentId: deployment._id });
    await Deployment.findByIdAndDelete(deployment._id);
    res.json({ message: 'Deployment deleted.' });
});

// --- Domain Check & Logs ---
app.get('/api/check-domain-status/:domain', ensureAuthenticated, async (req, res) => {
    try {
        const cnames = await dnsPromises.resolveCname(req.params.domain);
        res.json({ overall: cnames.some(c => c.includes(BASE_DOMAIN)) ? 'live' : 'dns_pending' });
    } catch (error) {
        res.json({ overall: 'dns_pending' });
    }
});

app.get('/api/logs/:repoName', ensureAuthenticated, async (req, res) => {
    const logPath = path.join(LOGS_DIR, `${req.params.repoName}.log`);
    res.json({ logs: fs.existsSync(logPath) ? await fs.promises.readFile(logPath, 'utf-8') : 'No logs.' });
});

app.get('/api/logs/stream/:repoName', ensureAuthenticated, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    const logPath = path.join(LOGS_DIR, `${req.params.repoName}.log`);
    if (!fs.existsSync(logPath)) return res.end();
    const tail = new Tail(logPath, { fromBeginning: true });
    tail.on("line", data => res.write(`data: ${JSON.stringify({ log: data })}\n\n`));
    req.on('close', () => tail.unwatch());
});

// --- Env Vars ---
app.get('/api/vars/:repoName', ensureAuthenticated, async (req, res) => {
    const deployment = await Deployment.findOne({ repoName: req.params.repoName, userId: req.user._id });
    const vars = deployment ? await EnvironmentVariable.find({ deploymentId: deployment._id }) : [];
    res.json(vars.map(v => ({ key: v.key, value: '••••••••' })));
});

app.post('/api/vars/:repoName', ensureAuthenticated, async (req, res) => {
    const deployment = await Deployment.findOne({ repoName: req.params.repoName, userId: req.user._id });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found.' });
    await EnvironmentVariable.findOneAndUpdate(
        { deploymentId: deployment._id, key: req.body.key },
        { value: req.body.value }, { upsert: true }
    );
    res.status(201).json({ message: 'Variable saved.' });
});

// --- Startup & Server ---
async function redeployOnStartup() {
    console.log('Checking for deployments to restart...');
    try {
        const deploymentsToRestart = await Deployment.find({ status: 'running', deploymentType: 'nodejs' });
        console.log(`Found ${deploymentsToRestart.length} dynamic deployments to restart.`);

        for (const deployment of deploymentsToRestart) {
            try {
                console.log(`Restarting deployment: ${deployment.repoName}`);
                const user = await User.findById(deployment.userId);

                if (!user) {
                    console.warn(`User not found for deployment ${deployment.repoName}, setting to paused.`);
                    await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused' });
                    continue;
                }
                
                await triggerDeployment(deployment, user, (msg) => console.log(`[Startup: ${deployment.repoName}]`, msg.log || msg));
                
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

async function startServer() {
    try {
        console.log('Connecting to MongoDB...');
        await mongoose.connect(MONGODB_URI, {
            serverSelectionTimeoutMS: 30000,
        });
        console.log('MongoDB connected successfully.');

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


startServer();
