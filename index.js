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
const jwt = require('jsonwebtoken');

// --- Environment & Setup ---
const execPromise = util.promisify(exec);
const dnsPromises = dns.promises;

const app = express();
const PORT = process.env.PORT || 3000;
const MONGODB_URI = 'REDACTED';
const MAIN_APP_DOMAIN = 'www.zeeploy.xyz';
const BASE_DOMAIN = 'zeeploy.xyz';
const TRIAL_BANDWIDTH_LIMIT = 2 * 1024 * 1024 * 1024;

// --- GitHub App Details & Secrets ---
// NOTE: These are different from the OAuth client secrets.
// You need to generate a private key for your app in GitHub settings.
const GITHUB_APP_ID = '1786166';
const GITHUB_WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET || '94dd23d0843963b902627d7145b8988c0e194746';
// Replace this with the content of the private key file you downloaded from GitHub
const GITHUB_PRIVATE_KEY = `
REDACTED_PRIVATE_KEY_HEADER
...
REDACTED_PRIVATE_KEY_FOOTER
`;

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
    autoRedeployment: (username, repoName, commitMessage, commitAuthor, url) => ({
        subject: `🔄 Auto-Redeployment: ${repoName}`,
        html: `
            <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
                <div style="background-color: #3b82f6; color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0;">Auto-Redeployment Triggered!</h1>
                </div>
                <div style="padding: 20px;">
                    <p>Hi ${username},</p>
                    <p>Your application <strong>${repoName}</strong> has been automatically redeployed due to a new commit.</p>
                    <div style="background-color: #f8f9fa; padding: 15px; border-radius: 5px; margin: 15px 0;">
                        <p style="margin: 5px 0;"><strong>Commit by:</strong> ${commitAuthor}</p>
                        <p style="margin: 5px 0;"><strong>Message:</strong> "${commitMessage}"</p>
                    </div>
                    <p>Your updated application is now live at:</p>
                    <div style="text-align: center; margin: 20px 0;">
                        <a href="${url}" style="background-color: #2563eb; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; font-weight: bold;">View Updated App</a>
                    </div>
                    <p>Happy coding!<br>The Zeeploy Team</p>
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
    installationId: { type: String }, // NEW: Store the GitHub App installation ID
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
    customDomain: { type: String, unique: true, sparse: true },
    autoRedeploy: { type: Boolean, default: true },
    githubWebhookId: { type: String }, // Store webhook ID for cleanup
    lastCommitSha: { type: String }, // Track last deployed commit
}, { timestamps: true });
const Deployment = mongoose.model('Deployment', DeploymentSchema);

const EnvVariableSchema = new mongoose.Schema({
    deploymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Deployment', required: true },
    key: { type: String, required: true },
    value: { type: String, required: true }
});
const EnvironmentVariable = mongoose.model('EnvironmentVariable', EnvVariableSchema);

// --- Middleware ---
app.use('/api/webhook/github', express.raw({ type: 'application/json' })); // Raw body for webhook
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

/**
 * Generates an access token for a specific installation of the GitHub App.
 * This token is required to make API calls on behalf of the installed app.
 * @param {string} installationId - The ID of the app installation.
 * @returns {Promise<string>} The installation access token.
 */
async function getInstallationAccessToken(installationId) {
    const jwt = require('jsonwebtoken');

    const payload = {
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + (10 * 60), // Expires in 10 minutes
        iss: GITHUB_APP_ID
    };

    const privateKey = GITHUB_PRIVATE_KEY;
    const token = jwt.sign(payload, privateKey, { algorithm: 'RS256' });

    const response = await axios.post(
        `https://api.github.com/app/installations/${installationId}/access_tokens`, {},
        {
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/vnd.github.v3+json',
                'User-Agent': 'Zeeploy-App'
            }
        }
    );
    return response.data.token;
}

// --- GitHub Webhook Functions ---
function verifyGitHubWebhook(payload, signature) {
    const hmac = crypto.createHmac('sha256', GITHUB_WEBHOOK_SECRET);
    const digest = 'sha256=' + hmac.update(payload).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(digest));
}

async function setupGitHubWebhook(repoUrl, installationId) {
    try {
        // Get the installation token for the app
        const installationToken = await getInstallationAccessToken(installationId);
        
        // Extract owner and repo from URL
        const match = repoUrl.match(/github\.com\/([^\/]+)\/([^\/]+)/);
        if (!match) {
            throw new Error('Invalid GitHub repository URL');
        }
        
        const [, owner, repo] = match;
        const repoName = repo.replace('.git', '');
        
        const webhookUrl = `https://${MAIN_APP_DOMAIN}/api/webhook/github`;
        
        const webhookData = {
            name: 'web',
            active: true,
            events: ['push'],
            config: {
                url: webhookUrl,
                content_type: 'json',
                secret: GITHUB_WEBHOOK_SECRET,
                insecure_ssl: '0'
            }
        };
        
        const response = await axios.post(
            `https://api.github.com/repos/${owner}/${repoName}/hooks`,
            webhookData,
            {
                headers: {
                    'Authorization': `token ${installationToken}`,
                    'Accept': 'application/vnd.github.v3+json',
                    'User-Agent': 'Zeeploy-App'
                }
            }
        );
        
        return response.data.id;
    } catch (error) {
        if (error.response?.status === 422 && error.response?.data?.errors?.some(e => e.message?.includes('already exists'))) {
            const match = repoUrl.match(/github\.com\/([^\/]+)\/([^\/]+)/);
            const [, owner, repo] = match;
            const repoName = repo.replace('.git', '');
            
            try {
                const installationToken = await getInstallationAccessToken(installationId);
                const hooksResponse = await axios.get(
                    `https://api.github.com/repos/${owner}/${repoName}/hooks`,
                    {
                        headers: {
                            'Authorization': `token ${installationToken}`,
                            'Accept': 'application/vnd.github.v3+json',
                            'User-Agent': 'Zeeploy-App'
                        }
                    }
                );
                
                const existingHook = hooksResponse.data.find(hook => 
                    hook.config.url === `https://${MAIN_APP_DOMAIN}/api/webhook/github`
                );
                
                if (existingHook) {
                    return existingHook.id;
                }
            } catch (findError) {
                console.error('Error finding existing webhook:', findError.message);
            }
        }
        
        console.error('Error setting up GitHub webhook:', error.response?.data || error.message);
        throw error;
    }
}

async function removeGitHubWebhook(repoUrl, installationId, webhookId) {
    try {
        if (!webhookId) return;
        
        const installationToken = await getInstallationAccessToken(installationId);
        const match = repoUrl.match(/github\.com\/([^\/]+)\/([^\/]+)/);
        if (!match) return;
        
        const [, owner, repo] = match;
        const repoName = repo.replace('.git', '');
        
        await axios.delete(
            `https://api.github.com/repos/${owner}/${repoName}/hooks/${webhookId}`,
            {
                headers: {
                    'Authorization': `token ${installationToken}`,
                    'Accept': 'application/vnd.github.v3+json',
                    'User-Agent': 'Zeeploy-App'
                }
            }
        );
        
        console.log(`Webhook ${webhookId} removed successfully`);
    } catch (error) {
        console.error('Error removing webhook:', error.response?.data || error.message);
    }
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
    clientID: process.env.GITHUB_CLIENT_ID || 'Iv23liQi38a1BlM01xHf',
    clientSecret: process.env.GITHUB_CLIENT_SECRET || '94dd23d0843963b902627d7145b8988c0e194746',
    callbackURL: `https://${MAIN_APP_DOMAIN}/auth/github/callback`,
    scope: ['repo', 'user']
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

// --- GitHub Webhook Route ---
app.post('/api/webhook/github', async (req, res) => {
    try {
        const signature = req.headers['x-hub-signature-256'];
        const event = req.headers['x-github-event'];
        
        if (!signature) {
            return res.status(401).send('No signature provided');
        }
        
        if (!verifyGitHubWebhook(req.body, signature)) {
            return res.status(401).send('Invalid signature');
        }
        
        const payload = JSON.parse(req.body.toString());
        const installationId = payload.installation.id;

        if (event !== 'push') {
            return res.status(200).send('Event not handled');
        }
        
        const repoUrl = payload.repository.clone_url;
        const commitSha = payload.head_commit?.id;
        const commitMessage = payload.head_commit?.message || 'No commit message';
        const commitAuthor = payload.head_commit?.author?.name || 'Unknown';
        const branch = payload.ref?.replace('refs/heads/', '') || 'main';
        
        // Only process main/master branch pushes
        if (branch !== 'main' && branch !== 'master') {
            return res.status(200).send('Non-main branch push ignored');
        }
        
        console.log(`Webhook received for ${repoUrl}, commit: ${commitSha}`);
        
        // Find deployment for this repository
        const deployment = await Deployment.findOne({ repoUrl }).populate('userId');
        
        if (!deployment) {
            console.log(`No deployment found for ${repoUrl}`);
            return res.status(200).send('No deployment found');
        }
        
        if (!deployment.autoRedeploy) {
            console.log(`Auto-redeploy disabled for ${repoUrl}`);
            return res.status(200).send('Auto-redeploy disabled');
        }
        
        if (deployment.lastCommitSha === commitSha) {
            console.log(`Commit ${commitSha} already deployed`);
            return res.status(200).send('Commit already deployed');
        }
        
        const user = deployment.userId;
        
        // Check subscription status
        if (user.subscriptionStatus === 'inactive' || (user.subscriptionStatus === 'trial' && new Date() >= new Date(user.trialEnds))) {
            console.log(`User ${user.username} subscription inactive, skipping auto-redeploy`);
            return res.status(200).send('Subscription inactive');
        }
        
        console.log(`Starting auto-redeploy for ${deployment.repoName}`);
        
        // Update last commit SHA
        await Deployment.findByIdAndUpdate(deployment._id, { 
            lastCommitSha: commitSha 
        });
        
        // Trigger redeployment in background
        setImmediate(async () => {
            try {
                const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
                const consoleLogger = (msg) => {
                    const logMessage = typeof msg === 'string' ? msg : (msg.log || JSON.stringify(msg));
                    console.log(`[Auto-Redeploy: ${deployment.repoName}]`, logMessage);
                };
                
                await triggerDirectExecutionDeployment(
                    deployment, 
                    user, 
                    envVars, 
                    consoleLogger, 
                    deployment.buildCommand, 
                    deployment.startCommand,
                    true, // isAutoRedeploy flag
                    { commitMessage, commitAuthor }
                );
            } catch (error) {
                console.error(`Auto-redeploy failed for ${deployment.repoName}:`, error.message);
            }
        });
        
        res.status(200).send('Webhook processed');
        
    } catch (error) {
        console.error('Webhook error:', error);
        res.status(500).send('Internal Server Error');
    }
});

// --- Routes ---
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.get('/auth/github', passport.authenticate('github', { scope: ['repo', 'user'] }));
app.get('/auth/github/callback', passport.authenticate('github', { 
    failureRedirect: '/' 
}), (req, res) => {
    try {
        if (!req.user || !req.user.githubId) {
            console.error('Passport failed to serialize user or githubId is missing.');
            return res.status(500).json({ error: 'Authentication failed. Please try again.' });
        }
        // After successful OAuth, redirect user to the app installation page
        const appInstallationUrl = `https://github.com/apps/zeeploy-xyz/installations/new?target_id=${req.user.githubId}`;
        res.redirect(appInstallationUrl);
    } catch (error) {
        console.error('Redirect to app installation page failed:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// NEW: Route to handle GitHub App Installation callback
app.get('/auth/github-app/callback', async (req, res) => {
    try {
        const { installation_id, setup_action, code } = req.query;

        if (!installation_id) {
            return res.status(400).json({ error: 'Installation ID is missing.' });
        }
        
        // Find the user associated with this installation callback.
        // We'll use the 'code' parameter to find the user via the OAuth flow.
        const response = await axios.post(
            'https://github.com/login/oauth/access_token',
            {
                client_id: process.env.GITHUB_CLIENT_ID || 'Iv23liQi38a1BlM01xHf',
                client_secret: process.env.GITHUB_CLIENT_SECRET || '94dd23d0843963b902627d7145b8988c0e194746',
                code: code,
            },
            { headers: { Accept: 'application/json' } }
        );
        const userResponse = await axios.get('https://api.github.com/user', {
            headers: {
                Authorization: `token ${response.data.access_token}`,
                'User-Agent': 'Zeeploy-App',
            },
        });

        const user = await User.findOne({ githubId: userResponse.data.id });
        
        if (!user) {
            return res.status(401).json({ error: 'User not found in database.' });
        }

        // Save the installation_id to the user's document in the database
        await User.findByIdAndUpdate(user._id, { installationId: installation_id });
        
        res.redirect('/?appInstalled=true'); // Redirect to dashboard or a success page
    } catch (error) {
        console.error('GitHub App installation callback error:', error);
        res.status(500).json({ error: 'Failed to process app installation.' });
    }
});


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
        // You can use the installation token here to list repos the app has access to.
        if (!req.user.installationId) {
            return res.status(403).json({ error: 'App not installed on any repository.' });
        }
        const installationToken = await getInstallationAccessToken(req.user.installationId);
        
        const response = await axios.get('https://api.github.com/installation/repositories', {
            headers: {
                'Authorization': `token ${installationToken}`,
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
        
        // Ensure user has installed the app
        if (!req.user.installationId) {
            logger({ log: "Please install the GitHub App first on a repository to deploy.", done: true });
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
                
                if (existingDeployment.githubWebhookId && existingDeployment.userId?.installationId) {
                    await removeGitHubWebhook(existingDeployment.repoUrl, existingDeployment.userId.installationId, existingDeployment.githubWebhookId);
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
                customDomain: customDomain || null,
                buildCommand: buildCommand || null,
                startCommand: startCommand || null,
                status: 'deploying',
                autoRedeploy: true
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

        // Setup GitHub webhook using the installation ID
        try {
            logger({ log: 'Setting up GitHub webhook for auto-redeployment...' });
            const webhookId = await setupGitHubWebhook(deployment.repoUrl, req.user.installationId);
            await Deployment.findByIdAndUpdate(deployment._id, { githubWebhookId: webhookId });
            logger({ log: 'GitHub webhook configured successfully.' });
        } catch (webhookError) {
            logger({ log: `Warning: Failed to setup GitHub webhook: ${webhookError.message}` });
        }

        const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
        
        activeDeployments[repoUrl] = { status: 'deploying' };
        await triggerDirectExecutionDeployment(deployment, req.user, envVars, logger, buildCommand, startCommand);

    } catch (error) {
        logger({ log: `Error starting deployment: ${error.message}`, done: true });
        if (req.query.repoUrl) delete activeDeployments[req.query.repoUrl];
    }
});

async function triggerDirectExecutionDeployment(deployment, user, envVars, logger, buildCommand, startCommand, isAutoRedeploy = false, commitInfo = null) {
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
        const deploymentType = isAutoRedeploy ? 'AUTO-REDEPLOYMENT' : 'DEPLOYMENT';
        fs.writeFileSync(logFilePath, `--- NEW ${deploymentType}: ${new Date().toISOString()} ---\n`);
        
        if (isAutoRedeploy && commitInfo) {
            appendToLog(`🔄 Auto-redeployment triggered by commit from ${commitInfo.commitAuthor}`);
            appendToLog(`📝 Commit message: "${commitInfo.commitMessage}"`);
        }
        
        appendToLog(`Starting ${deploymentType.toLowerCase()} for ${repoName} on port ${newPort}...`);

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
        const displayUrl = deployment.customDomain ? `https://${deployment.customDomain}` : subdomainUrl;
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
        const successMessage = isAutoRedeploy ? 
            `🔄 Auto-redeployment completed successfully! Your app is now live at: ${displayUrl}` :
            `🚀 Deployment completed successfully! Your app is now live at: ${displayUrl}`;
        appendToLog(successMessage);
        
        // Send appropriate email notification
        if (user.email) {
            if (isAutoRedeploy && commitInfo) {
                const { subject, html } = EmailTemplates.autoRedeployment(
                    user.username, 
                    repoName, 
                    commitInfo.commitMessage, 
                    commitInfo.commitAuthor, 
                    displayUrl
                );
                await sendEmail({ to: user.email, subject, html });
            } else {
                const { subject, html } = EmailTemplates.deploymentSuccess(user.username, repoName, displayUrl);
                await sendEmail({ to: user.email, subject, html });
            }
        }
        
        if (logger) {
            const updatedDeployment = await Deployment.findById(deployment._id);
            logger({ 
                log: successMessage, 
                done: true, 
                deployment: {
                    ...updatedDeployment.toObject(),
                    subdomainUrl
                }
            });
        }

    } catch (error) {
        const errorType = isAutoRedeploy ? 'AUTO-REDEPLOYMENT' : 'DEPLOYMENT';
        appendToLog(`${errorType} FAILED: ${error.message}`);
        
        if (newProcess) {
            try { 
                process.kill(-newProcess.pid, 'SIGTERM'); 
            } catch (e) { 
                console.error('Error killing failed process:', e);
            }
        }
        
        releasePort(newPort);
        await Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' });
        
        const failMessage = isAutoRedeploy ? 
            `❌ Auto-redeployment failed: ${error.message}` : 
            `❌ Deployment failed: ${error.message}`;
        
        if (logger) logger({ log: failMessage, done: true });
        delete activeDeployments[repoUrl];
    }
}

// --- Auto-Redeploy Settings Routes ---
app.patch('/api/deployments/:repoName/auto-redeploy', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { repoName } = req.params;
        const { autoRedeploy } = req.body;
        
        if (typeof autoRedeploy !== 'boolean') {
            return res.status(400).json({ error: 'autoRedeploy must be a boolean value.' });
        }

        const deployment = await Deployment.findOne({ 
            userId: req.user._id,
            repoName: repoName
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found.' });
        }

        deployment.autoRedeploy = autoRedeploy;
        await deployment.save();

        res.json({ 
            message: `Auto-redeploy ${autoRedeploy ? 'enabled' : 'disabled'} for ${repoName}`,
            autoRedeploy: deployment.autoRedeploy
        });

    } catch (error) {
        console.error('Error updating auto-redeploy setting:', error);
        res.status(500).json({ error: 'Failed to update auto-redeploy setting.' });
    }
});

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

        // Remove GitHub webhook
        if (deployment.githubWebhookId && deployment.userId?.installationId) {
            try {
                await removeGitHubWebhook(deployment.repoUrl, deployment.userId.installationId, deployment.githubWebhookId);
            } catch (webhookError) {
                console.error('Error removing webhook during deployment deletion:', webhookError);
            }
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

// --- Manual Redeploy Route ---
app.post('/api/deployments/:repoName/redeploy', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({ 
            userId: req.user._id,
            repoName: repoName
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found.' });
        }

        if (activeDeployments[deployment.repoUrl] && activeDeployments[deployment.repoUrl].status === 'deploying') {
            return res.status(409).json({ error: 'A deployment for this repository is already in progress.' });
        }

        // Check subscription status
        if (req.user.subscriptionStatus === 'inactive' || 
            (req.user.subscriptionStatus === 'trial' && new Date() >= new Date(req.user.trialEnds))) {
            return res.status(402).json({ error: 'Your subscription is inactive or your trial has expired. Please upgrade.' });
        }

        // Trigger redeployment in background
        setImmediate(async () => {
            try {
                const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
                const consoleLogger = (msg) => {
                    const logMessage = typeof msg === 'string' ? msg : (msg.log || JSON.stringify(msg));
                    console.log(`[Manual Redeploy: ${deployment.repoName}]`, logMessage);
                };
                
                await triggerDirectExecutionDeployment(
                    deployment, 
                    req.user, 
                    envVars, 
                    consoleLogger, 
                    deployment.buildCommand, 
                    deployment.startCommand
                );
            } catch (error) {
                console.error(`Manual redeploy failed for ${deployment.repoName}:`, error.message);
            }
        });

        res.json({ 
            message: `Manual redeployment started for ${repoName}`,
            deployment: {
                ...deployment.toObject(),
                subdomainUrl: `https://${deployment.subdomain}.${BASE_DOMAIN}`
            }
        });

    } catch (error) {
        console.error('Error starting manual redeployment:', error);
        res.status(500).json({ error: 'Failed to start redeployment.' });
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
        portsInUse: Array.from(portRegistry).length,
        webhookEndpoint: `https://${MAIN_APP_DOMAIN}/api/webhook/github`
    });
});

// --- Webhook Management Routes ---
app.get('/api/deployments/:repoName/webhook-status', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({ 
            userId: req.user._id,
            repoName: repoName
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found.' });
        }
        
        if (!req.user.installationId) {
            return res.json({ 
                webhookConfigured: false, 
                error: 'App not installed' 
            });
        }

        const installationToken = await getInstallationAccessToken(req.user.installationId);
        const match = deployment.repoUrl.match(/github\.com\/([^\/]+)\/([^\/]+)/);
        if (!match) {
            return res.json({ 
                webhookConfigured: false, 
                error: 'Invalid GitHub repository URL' 
            });
        }

        const [, owner, repo] = match;
        const repoNameClean = repo.replace('.git', '');

        try {
            const response = await axios.get(
                `https://api.github.com/repos/${owner}/${repoNameClean}/hooks`,
                {
                    headers: {
                        'Authorization': `token ${installationToken}`,
                        'Accept': 'application/vnd.github.v3+json',
                        'User-Agent': 'Zeeploy-App'
                    }
                }
            );

            const webhookExists = response.data.some(hook => 
                hook.config.url === `https://${MAIN_APP_DOMAIN}/api/webhook/github`
            );

            res.json({
                webhookConfigured: webhookExists,
                autoRedeploy: deployment.autoRedeploy,
                githubWebhookId: deployment.githubWebhookId
            });

        } catch (error) {
            res.json({
                webhookConfigured: false,
                autoRedeploy: deployment.autoRedeploy,
                error: 'Unable to check webhook status'
            });
        }

    } catch (error) {
        console.error('Error checking webhook status:', error);
        res.status(500).json({ error: 'Failed to check webhook status.' });
    }
});

app.post('/api/deployments/:repoName/setup-webhook', ensureAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({ 
            userId: req.user._id,
            repoName: repoName
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found.' });
        }

        if (!req.user.installationId) {
            return res.status(403).json({ error: 'Please install the GitHub App first.' });
        }

        try {
            const webhookId = await setupGitHubWebhook(deployment.repoUrl, req.user.installationId);
            await Deployment.findByIdAndUpdate(deployment._id, { 
                githubWebhookId: webhookId,
                autoRedeploy: true
            });

            res.json({ 
                message: 'GitHub webhook configured successfully',
                webhookId: webhookId,
                autoRedeploy: true
            });

        } catch (error) {
            res.status(500).json({ 
                error: `Failed to setup GitHub webhook: ${error.message}` 
            });
        }

    } catch (error) {
        console.error('Error setting up webhook:', error);
        res.status(500).json({ error: 'Failed to setup webhook.' });
    }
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
            console.log(`🪝 Webhook endpoint: https://${MAIN_APP_DOMAIN}/api/webhook/github`);
            console.log(`🔑 Webhook secret: ${GITHUB_WEBHOOK_SECRET.substring(0, 8)}...`);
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
