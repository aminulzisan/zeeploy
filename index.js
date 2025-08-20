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
const https = require('https');
const http = require('http');

// --- Environment & Setup ---
const execPromise = util.promisify(exec);
const dnsPromises = dns.promises;

const app = express();
const PORT = process.env.PORT || 3000;
const MONGODB_URI = 'REDACTED';
const MAIN_APP_DOMAIN = 'www.zeeploy.xyz';
const BASE_DOMAIN = 'zeeploy.xyz'; // Base domain for subdomains
const TRIAL_BANDWIDTH_LIMIT = 2 * 1024 * 1024 * 1024; // 2GB in bytes

// --- NOWPayments API Details ---
const NOWPAYMENTS_API_KEY = 'REDACTED';
const NOWPAYMENTS_IPN_SECRET_KEY = 'REDACTED';
const NOWPAYMENTS_API_URL = 'https://api.nowpayments.io/v1';

// --- Directory Setup ---
const LOGS_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOGS_DIR)) {
    fs.mkdirSync(LOGS_DIR);
}

const activeDeployments = {};
const activeLogTails = {};

// --- Database Schemas ---
const UserSchema = new mongoose.Schema({
    githubId: { type: String, required: true, unique: true },
    username: { type: String, required: true },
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
    status: { type: String, default: 'paused', enum: ['deploying', 'running', 'paused', 'failed'] },
    language: { type: String, default: 'unknown' },
    port: { type: Number },
    subdomain: { type: String, unique: true, sparse: true }, // Changed from previewPath to subdomain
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

// --- Error Handler ---
app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error' });
    }
});

// --- Helper Functions ---
function isSubdomainOfBase(hostname, baseDomain) {
    if (hostname === baseDomain) return false; // Base domain itself is not a subdomain
    return hostname.endsWith('.' + baseDomain);
}

function getSubdomainFromHostname(hostname, baseDomain) {
    if (!isSubdomainOfBase(hostname, baseDomain)) return null;
    return hostname.replace('.' + baseDomain, '');
}

// --- Updated Reverse Proxy Middleware with Subdomain Support ---
app.use(async (req, res, next) => {
    try {
        const hostname = req.hostname;
        let deployment;

        // Check if it's a custom domain (not our base domain or www subdomain)
        if (hostname !== MAIN_APP_DOMAIN && hostname !== BASE_DOMAIN && hostname !== 'localhost' && !hostname.endsWith('.' + BASE_DOMAIN)) {
            deployment = await Deployment.findOne({ customDomain: hostname, status: 'running' }).populate('userId');
        } 
        // Check if it's a subdomain of our base domain
        else if (isSubdomainOfBase(hostname, BASE_DOMAIN)) {
            const subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
            
            // Skip www and other reserved subdomains
            if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                deployment = await Deployment.findOne({ subdomain: subdomain, status: 'running' }).populate('userId');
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
                logLevel: 'silent',
                timeout: 30000,
                proxyTimeout: 30000,
                selfHandleResponse: true,
                onProxyRes: (proxyRes, req, res) => {
                    let body = [];
                    proxyRes.on('data', (chunk) => body.push(chunk));
                    proxyRes.on('end', () => {
                        const totalSize = body.reduce((acc, chunk) => acc + chunk.length, 0);
                        if (user && user.subscriptionStatus === 'trial') {
                            User.findByIdAndUpdate(user._id, { $inc: { bandwidthUsed: totalSize } }).exec();
                        }
                        res.end(Buffer.concat(body));
                    });
                },
                onError: (err, req, res) => {
                    console.error('Proxy Error:', err.message);
                    if (!res.headersSent) {
                        res.status(502).send('Proxy Error: Could not connect to the application.');
                    }
                }
            });
            return proxy(req, res, next);
        }
        next();
    } catch (error) {
        console.error('Proxy middleware error:', error);
        next();
    }
});

app.use(express.static(__dirname));

// --- Passport GitHub Authentication ---
passport.use(new GitHubStrategy({
    clientID: process.env.GITHUB_CLIENT_ID || 'REDACTED',
    clientSecret: process.env.GITHUB_CLIENT_SECRET || 'REDACTED',
    callbackURL: `https://${MAIN_APP_DOMAIN}/auth/github/callback`
},
async (accessToken, refreshToken, profile, done) => {
    try {
        let user = await User.findOne({ githubId: profile.id });
        if (!user) {
            user = await User.create({
                githubId: profile.id,
                username: profile.username,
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
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

// --- Auth Routes ---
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

// --- Subscription & Webhook Routes ---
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

// --- Helper function to generate unique subdomain ---
async function generateUniqueSubdomain(baseName) {
    let subdomain = baseName.toLowerCase()
        .replace(/[^a-z0-9-]/g, '-')
        .replace(/^-+|-+$/g, '') // Remove leading/trailing dashes
        .replace(/--+/g, '-')    // Replace multiple dashes with single dash
        .substring(0, 20);       // Limit length
    
    // Ensure it doesn't start with a number or dash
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

// --- Deployment Routes ---
app.get('/api/deployments', ensureAuthenticated, async (req, res) => {
    try {
        const deployments = await Deployment.find({ userId: req.user._id });
        // Transform the response to include subdomain URLs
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
                // Client disconnected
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
        if (!repoUrl || !startCommand) {
            logger({ log: 'Error: Repository URL and Start Command are required.', done: true });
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
                status: 'deploying'
            });
        } else {
            if (!deployment.subdomain) {
                deployment.subdomain = await generateUniqueSubdomain(deployment.repoName);
            }
            deployment.status = 'deploying';
            await deployment.save();
        }

        const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
        
        activeDeployments[repoUrl] = { status: 'deploying' };
        triggerDirectExecutionDeployment(deployment, req.user, envVars, logger, buildCommand, startCommand);

    } catch (error) {
        console.error('Deploy error:', error);
        logger({ log: `Error starting deployment: ${error.message}`, done: true });
        if (req.query.repoUrl) delete activeDeployments[req.query.repoUrl];
    }
});

// Updated domain management endpoints
app.post('/api/deployments/:repoName/domain', ensureAuthenticated, async (req, res) => {
    try {
        const { repoName } = req.params;
        const { customDomain } = req.body;

        let deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        
        if (!deployment) {
             const repoUrl = req.body.repoUrl; 
            if (repoUrl) {
                const subdomain = await generateUniqueSubdomain(repoName);
                deployment = await Deployment.create({
                    userId: req.user._id,
                    repoUrl,
                    repoName,
                    subdomain,
                    status: 'paused',
                    customDomain: customDomain || null
                });
                
                return res.json({ 
                    message: 'Deployment created with custom domain.',
                    deployment: {
                        ...deployment.toObject(),
                        subdomainUrl: `https://${deployment.subdomain}.${BASE_DOMAIN}`
                    }
                });
            } else {
                return res.status(404).json({ 
                    error: 'Deployment not found. Please provide repository URL for new deployments.' 
                });
            }
        }

        if (customDomain && !/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(customDomain)) {
            return res.status(400).json({ error: 'Invalid domain format provided.' });
        }

        if (customDomain) {
            const existingDeployment = await Deployment.findOne({ customDomain });
            if (existingDeployment && existingDeployment.repoName !== repoName) {
                return res.status(409).json({ error: 'This domain is already in use.' });
            }
        }

        deployment.customDomain = customDomain || null;
        await deployment.save();

        res.json({ 
            message: 'Custom domain updated.',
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
            } catch (err) {
                console.error('Error killing process:', err);
                active.process.kill('SIGKILL');
            }
            delete activeDeployments[deployment.repoUrl];
        }

        const cloneDir = path.join(__dirname, 'repos', repoName);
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

        deployment.customDomain = customDomain || null;
        await deployment.save();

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

app.get('/api/check-domain/:domain', ensureAuthenticated, async (req, res) => {
    const { domain } = req.params;
    try {
        const addresses = await dnsPromises.resolveCname(domain);
        const targetDomain = BASE_DOMAIN;
        if (addresses && addresses.some(addr => addr.includes('zeeploy.xyz') || addr === targetDomain)) {
            res.json({ status: 'live' });
        } else {
            res.json({ status: 'pending' });
        }
    } catch (error) {
        if (['ENOTFOUND', 'ENODATA', 'NODATA'].includes(error.code)) {
            res.json({ status: 'pending' });
        } else {
            console.error(`DNS lookup error for ${domain}:`, error);
            res.status(500).json({ error: 'Error checking domain status.' });
        }
    }
});

// --- Updated Caddy On-Demand TLS "ask" endpoint ---
app.get('/api/check-domain-tls', async (req, res) => {
    const domain = req.query.domain;
    const timestamp = new Date().toISOString();
    
    if (!domain) {
        console.log(`[${timestamp}] Caddy TLS Ask: Denying request with no domain.`);
        return res.status(400).send("Bad Request: Domain query parameter is required.");
    }

    const domainRegex = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9](?:\.[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9])*$/;
    if (!domainRegex.test(domain)) {
        console.log(`[${timestamp}] Caddy TLS Ask: Invalid domain format: ${domain}`);
        return res.status(400).send("Bad Request: Invalid domain format.");
    }

    try {
        let deployment;
        
        // Check if it's a custom domain
        if (!domain.endsWith('.' + BASE_DOMAIN)) {
            deployment = await Deployment.findOne({ 
                customDomain: domain,
                status: 'running'
            }).populate('userId');
        } else {
            // Check if it's a subdomain deployment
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
                console.log(`[${timestamp}] Caddy TLS Ask: Denying certificate for ${domain} - User subscription inactive`);
                return res.status(403).send("User subscription inactive.");
            }
            console.log(`[${timestamp}] Caddy TLS Ask: Allowing certificate for ${domain}`);
            return res.status(200).end();
        } else {
            console.log(`[${timestamp}] Caddy TLS Ask: Denying certificate for unknown domain ${domain}`);
            return res.status(404).send("Domain not found.");
        }
    } catch (error) {
        console.error(`[${timestamp}] Caddy TLS Ask Error for ${domain}:`, error);
        res.status(500).send("Internal Server Error");
    }
});

app.get('/api/domain-debug/:domain', ensureAuthenticated, async (req, res) => {
    const { domain } = req.params;
    const debug = { domain, timestamp: new Date().toISOString(), checks: {} };

    try {
        let deployment;
        
        // Check both custom domain and subdomain
        if (domain.endsWith('.' + BASE_DOMAIN)) {
            const subdomain = getSubdomainFromHostname(domain, BASE_DOMAIN);
            deployment = await Deployment.findOne({ subdomain: subdomain }).populate('userId');
        } else {
            deployment = await Deployment.findOne({ customDomain: domain }).populate('userId');
        }
        
        debug.checks.databaseRecord = deployment ? {
            found: true,
            repoName: deployment.repoName,
            status: deployment.status,
            port: deployment.port,
            subdomain: deployment.subdomain,
            customDomain: deployment.customDomain,
            userId: deployment.userId._id,
            userStatus: deployment.userId.subscriptionStatus
        } : { found: false };

        try {
            const cnameRecords = await dnsPromises.resolveCname(domain);
            debug.checks.dns = {
                cnameResolved: true,
                records: cnameRecords,
                pointsToCorrectTarget: cnameRecords.some(record => 
                    record.includes('zeeploy.xyz') || record === BASE_DOMAIN
                )
            };
        } catch (dnsError) {
            debug.checks.dns = { cnameResolved: false, error: dnsError.message, code: dnsError.code };
        }

        if (deployment && deployment.port) {
            try {
                await axios.get(`http://localhost:${deployment.port}`, { timeout: 5000 });
                debug.checks.applicationRunning = true;
            } catch (appError) {
                debug.checks.applicationRunning = false;
                debug.checks.applicationError = appError.message;
            }
        }

        res.json(debug);
    } catch (error) {
        debug.error = error.message;
        res.status(500).json(debug);
    }
});

app.get('/api/check-domain-status/:domain', ensureAuthenticated, async (req, res) => {
    const { domain } = req.params;
    const status = { domain, timestamp: new Date().toISOString(), overall: 'checking', checks: {} };

    try {
        let deployment;
        
        // Check if it's a subdomain or custom domain
        if (domain.endsWith('.' + BASE_DOMAIN)) {
            const subdomain = getSubdomainFromHostname(domain, BASE_DOMAIN);
            deployment = await Deployment.findOne({ subdomain: subdomain, userId: req.user._id });
        } else {
            deployment = await Deployment.findOne({ customDomain: domain, userId: req.user._id });
        }
        
        status.checks.database = { configured: !!deployment, status: deployment?.status || 'not_found' };

        if (!deployment) {
            status.overall = 'not_configured';
            return res.json(status);
        }

        try {
            const cnameRecords = await dnsPromises.resolveCname(domain);
            const correctTarget = BASE_DOMAIN;
            status.checks.dns = {
                resolved: true,
                pointsToZeeploy: cnameRecords.some(r => r === correctTarget || r.endsWith('.zeeploy.xyz'))
            };
        } catch (dnsError) {
            status.checks.dns = { resolved: false, error: dnsError.code };
        }

        try {
            await axios.get(`https://${domain}`, { timeout: 10000 });
            status.checks.ssl = { working: true };
        } catch (sslError) {
            status.checks.ssl = { working: false, error: sslError.message };
        }

        const dnsOk = status.checks.dns?.pointsToZeeploy;
        const sslOk = status.checks.ssl?.working;

        if (dnsOk && sslOk) status.overall = 'live';
        else if (dnsOk) status.overall = 'ssl_pending';
        else status.overall = 'dns_pending';

        res.json(status);

    } catch (error) {
        console.error('Domain status check error:', error);
        status.overall = 'error';
        status.error = error.message;
        res.status(500).json(status);
    }
});

// --- Logs and Env Vars Routes ---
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

app.get('/api/vars/:repoName', ensureAuthenticated, async (req, res) => {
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
        console.error('Save env var error:', error);
        res.status(500).json({ error: 'Failed to save environment variable' });
    }
});

// --- Health Check Helper ---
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

// --- Core Deployment Logic ---
// --- Core Deployment Logic ---
async function triggerDirectExecutionDeployment(deployment, user, envVars, logger, buildCommand, startCommand) {
    const { repoUrl, repoName } = deployment;
    const cloneDir = path.join(__dirname, 'repos', repoName);
    const logFilePath = path.join(LOGS_DIR, `${repoName}.log`);
    
    const newPort = 4000 + Math.floor(Math.random() * 5000);
    let newProcess = null;

    const appendToLog = (data) => {
        const plainMessage = data.toString().replace(/[\u001b\u009b][[()#;?]*.?[0-9]{1,4}(?:;[0-9]{0,4})*.?[0-9A-ORZcf-nqry=><]/g, '');
        if (logger) logger({ log: plainMessage });
        fs.appendFileSync(logFilePath, plainMessage + '\n');
    };

    try {
        fs.writeFileSync(logFilePath, `--- NEW DEPLOYMENT ATTEMPT: ${new Date().toISOString()} ---\n`);
        appendToLog(`Starting deployment for ${repoName} on new port ${newPort}...`);

        // Update deployment status to deploying immediately
        await Deployment.findByIdAndUpdate(deployment._id, {
            status: 'deploying',
            port: newPort
        });

        await fs.promises.rm(cloneDir, { recursive: true, force: true }).catch(err => {});
        
        const authenticatedUrl = repoUrl.replace('https://', `https://${user.accessToken}@`);
        appendToLog(`Cloning repository...`);
        await execPromise(`git clone --depth 1 ${authenticatedUrl} ${cloneDir}`);
        appendToLog('Repository cloned.');
        
        const effectiveBuildCommand = buildCommand || 'echo "No build command provided"';
        appendToLog(`Using Build Command: ${effectiveBuildCommand}`);
        const buildProcess = exec(effectiveBuildCommand, { cwd: cloneDir });
        buildProcess.stdout.on('data', appendToLog);
        buildProcess.stderr.on('data', appendToLog);

        await new Promise((resolve, reject) => {
            buildProcess.on('close', code => code === 0 ? resolve() : reject(new Error(`Build process failed with code ${code}.`)));
            buildProcess.on('error', err => reject(new Error(`Build process error: ${err.message}`)));
        });

        appendToLog(`Using Start Command: ${startCommand}`);
        const processEnv = { 
            ...process.env, 
            ...envVars.reduce((acc, v) => ({ ...acc, [v.key]: v.value }), {}), 
            PORT: newPort, 
            NODE_ENV: 'production' 
        };

        newProcess = spawn(startCommand, [], { 
            cwd: cloneDir, 
            env: processEnv, 
            shell: true, 
            detached: true, 
            stdio: ['ignore', 'pipe', 'pipe'] 
        });
        
        newProcess.stdout.on('data', appendToLog);
        newProcess.stderr.on('data', appendToLog);

        // Update the deployment status to running as soon as the process starts
        // This makes the app immediately available through the reverse proxy
        await Deployment.findByIdAndUpdate(deployment._id, {
            status: 'running',
            port: newPort
        });
        
        // Log the subdomain URL immediately so it's visible to the user
        const subdomainUrl = `https://${deployment.subdomain}.${BASE_DOMAIN}`;
        appendToLog(`Application starting. It will be available at: ${subdomainUrl}`);
        
        if (logger) {
            logger({ 
                log: `Application starting. It will be available at: ${subdomainUrl}`,
                deployment: {
                    ...deployment.toObject(),
                    subdomainUrl,
                    status: 'running',
                    port: newPort
                }
            });
        }

        // Monitor the process for unexpected exits
        newProcess.on('close', (code, signal) => {
            appendToLog(`\n--- APPLICATION EXITED ---\nProcess for ${repoName} on port ${newPort} exited with code ${code}, signal ${signal}.`);
            const currentActive = activeDeployments[repoUrl];
            // Only update status if this specific process was the active one
            if (currentActive && currentActive.process && currentActive.process.pid === newProcess.pid) {
                delete activeDeployments[repoUrl];
                Deployment.updateOne({ _id: deployment._id }, { status: 'failed' }).exec();
                appendToLog(`Set deployment status to 'failed'.`);
            }
        });

        newProcess.on('error', (err) => {
            appendToLog(`\n--- FAILED TO START APPLICATION: ${err.message} ---\n`);
            Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' }).exec();
        });

        // Store the process in active deployments immediately
        activeDeployments[repoUrl] = { process: newProcess, port: newPort };

        appendToLog(`Waiting for application on port ${newPort} to become healthy...`);
        if (!await performHealthCheck(newPort)) {
            throw new Error(`Application failed to start or respond to health checks on port ${newPort}.`);
        }
        appendToLog('Health check passed. Application is running.');

        appendToLog('Deployment completed successfully.');
        
        if (logger) {
            const updatedDeployment = await Deployment.findById(deployment._id);
            logger({ 
                log: `Deployment finished. App is live at: ${subdomainUrl}`, 
                done: true, 
                deployment: {
                    ...updatedDeployment.toObject(),
                    subdomainUrl
                }
            });
        }

    } catch (error) {
        appendToLog(`\n--- DEPLOYMENT FAILED ---\nError: ${error.message}`);
        if (newProcess) {
            try { process.kill(-newProcess.pid, 'SIGTERM'); } catch (e) { /* Ignore */ }
        }
        await Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' });
        if (logger) logger({ log: `Deployment failed: ${error.message}`, done: true });
        delete activeDeployments[repoUrl];
    }
}

// --- Server Startup Logic ---
async function redeployOnStartup() {
    console.log('Checking for deployments to restart...');
    try {
        const deploymentsToRestart = await Deployment.find({ status: 'running' });
        console.log(`Found ${deploymentsToRestart.length} deployments to restart.`);

        const restartPromises = deploymentsToRestart.map(async (deployment) => {
            try {
                console.log(`Restarting deployment for: ${deployment.repoName}`);
                const user = await User.findById(deployment.userId);

                if (!user) {
                    console.warn(`User not found for deployment ${deployment.repoName}, skipping.`);
                    await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused' });
                    return;
                }

                const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
                const consoleLogger = (msg) => console.log(`[Startup Deploy: ${deployment.repoName}]`, msg.log || msg);
                
                await triggerDirectExecutionDeployment(
                    deployment, user, envVars, consoleLogger, deployment.buildCommand, deployment.startCommand
                );
            } catch (restartError) {
                console.error(`Error restarting deployment ${deployment.repoName}:`, restartError);
                await Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' });
            }
        });
        await Promise.all(restartPromises);
        console.log('Finished startup redeployment process.');

    } catch (error) {
        console.error('Error during startup redeployment:', error);
    }
}

// --- Global Error Handlers & Graceful Shutdown ---
process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));
process.on('unhandledRejection', (reason, promise) => console.error('Unhandled Rejection at:', promise, 'reason:', reason));

const cleanup = async () => {
    console.log('Shutting down gracefully...');
    Object.values(activeDeployments).forEach(dep => {
        if (dep.process) {
            try { process.kill(-dep.process.pid, 'SIGTERM'); } catch (e) {}
        }
    });
    await mongoose.connection.close();
    process.exit(0);
};
process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);

// --- Health Check Route ---
app.get('/health', (req, res) => {
    res.status(200).json({
        uptime: process.uptime(),
        message: 'OK',
        activeDeployments: Object.keys(activeDeployments).length,
        mongoStatus: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected'
    });
});

// --- DEBUGGING ENDPOINT ---
app.get('/api/deployments/debug', ensureAuthenticated, async (req, res) => {
    try {
        const deployments = await Deployment.find({ userId: req.user._id }).select('_id repoName subdomain repoUrl customDomain status port');
        res.json({
            userId: req.user._id,
            deployments: deployments.map(deployment => ({
                ...deployment.toObject(),
                subdomainUrl: deployment.subdomain ? `https://${deployment.subdomain}.${BASE_DOMAIN}` : null
            })),
            activeDeployments: Object.keys(activeDeployments).map(repoUrl => ({
                repoUrl,
                port: activeDeployments[repoUrl].port,
                pid: activeDeployments[repoUrl].process?.pid
            }))
        });
    } catch (error) {
        console.error('Debug endpoint error:', error);
        res.status(500).json({ error: 'Failed to fetch debug info' });
    }
});

// --- Main function to start the application ---
async function startServer() {
    try {
        console.log('Attempting to connect to MongoDB...');
        await mongoose.connect(MONGODB_URI, {
            serverSelectionTimeoutMS: 30000,
        });
        console.log('MongoDB connected successfully.');

        const server = app.listen(PORT, () => {
            console.log(`Server running on http://localhost:${PORT}`);
            console.log(`Subdomain deployments will be available at: *.${BASE_DOMAIN}`);
            redeployOnStartup();
        });

        server.timeout = 0;
        server.keepAliveTimeout = 0;
        server.headersTimeout = 0;

    } catch (err) {
        console.error('Failed to connect to MongoDB on startup:', err);
        process.exit(1);
    }
}

startServer();

module.exports = app;