const express = require('express');
const mongoose = require('mongoose');
const passport = require('passport');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const GitHubStrategy = require('passport-github2').Strategy;
const GoogleStrategy = require('passport-google-oauth20').Strategy;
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
const http = require('http');
const { Server } = require("socket.io");
const multer = require('multer');
const AdmZip = require('adm-zip');
const pidusage = require('pidusage');
const pidtree = require('pidtree');
// SECURITY: Import helmet to set various secure HTTP headers
const helmet = require('helmet');
// SECURITY: Import rate-limiter to prevent brute-force attacks
const rateLimit = require('express-rate-limit');


// --- Environment & Setup ---
const execPromise = util.promisify(exec);
const dnsPromises = dns.promises;

const app = express();
const server = http.createServer(app);

// We assign a unique path to the platform's internal Socket.IO server.
// This prevents it from conflicting with the default '/socket.io/' path
// used by the applications your users deploy.
const io = new Server(server, {
    path: "/platform-socket/", // Use a dedicated path for the platform's dashboard communication
    cors: {
        origin: "*",
        methods: ["GET", "POST"],
        credentials: true
    },
    // FIX: Add robust connection handling to detect and close zombie connections.
    pingInterval: 25000,
    pingTimeout: 20000,
});


const PORT = process.env.PORT || 3000;
const MONGODB_URI = 'REDACTED';
const MAIN_APP_DOMAIN = 'www.zeeploy.xyz';
const BASE_DOMAIN = 'zeeploy.xyz';
const GITHUB_WEBHOOK_SECRET = 'REDACTED';
const TRIAL_DAYS = 3;


// --- NOWPayments API Details ---
const NOWPAYMENTS_API_KEY = 'REDACTED';
const NOWPAYMENTS_IPN_SECRET_KEY = 'REDACTED';
const NOWPAYMENTS_API_URL = 'https://api.nowpayments.io/v1';

// --- Directory & Upload Setup ---
// SECURITY: Base directories are established. User-specific subdirectories will be created inside these.
const LOGS_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR);

const REPOS_DIR = path.join(__dirname, 'repos');
if (!fs.existsSync(REPOS_DIR)) fs.mkdirSync(REPOS_DIR);

const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);

const upload = multer({
    dest: UPLOAD_DIR,
    // SECURITY: Add file size limits and other validations as needed
    limits: { fileSize: 100 * 1024 * 1024 } // 100MB limit
});

const activeDeployments = {};
const activeLogTails = {};
const portRegistry = new Set();
const proxyCache = {};


// --- Nodemailer Transport ---
const transporter = nodemailer.createTransport({
    host: "REDACTED",
    port: 465,
    secure: true,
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
            to: to,
            subject: subject,
            text: text,
            html: html,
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
                        <a href="https://${MAIN_APP_DOMAIN}/dashboard" style="background-color: #7c3aed; color: white; padding: 12px 25px; text-decoration: none; border-radius: 5px; font-weight: bold;">Go to Dashboard</a>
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
    googleId: { type: String, unique: true, sparse: true },
    githubId: { type: String, unique: true, sparse: true },
    username: { type: String, required: true },
    email: { type: String, unique: true, sparse: true },
    accessToken: { type: String, }, // Specific to GitHub for API calls
    subscriptionStatus: { type: String, default: 'trial', enum: ['trial', 'active', 'inactive'] },
    trialEnds: { type: Date },
    nowPaymentsInvoiceId: { type: String },
    createdAt: { type: Date, default: Date.now }
});
const User = mongoose.model('User', UserSchema);

const DeploymentSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    repoUrl: { type: String, required: true }, // Note: This is not unique anymore across all users
    repoName: { type: String, required: true },
    source: { type: String, default: 'github', enum: ['github', 'manual'] },
    buildCommand: { type: String },
    startCommand: { type: String },
    isStatic: { type: Boolean, default: false },
    status: { type: String, default: 'paused', enum: ['deploying', 'running', 'paused', 'failed'] },
    language: { type: String, default: 'unknown' },
    port: { type: Number },
    subdomain: { type: String, unique: true, sparse: true },
    customDomain: { type: String, unique: true, sparse: true },
}, {
    timestamps: true,
    // SECURITY: Create a compound index to ensure a user can't have two deployments with the same repoName
    indexes: [{ fields: { userId: 1, repoName: 1 }, unique: true }]
});
const Deployment = mongoose.model('Deployment', DeploymentSchema);

const EnvVariableSchema = new mongoose.Schema({
    deploymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Deployment', required: true },
    key: { type: String, required: true },
    value: { type: String, required: true }
});
const EnvironmentVariable = mongoose.model('EnvironmentVariable', EnvVariableSchema);

const AnalyticsEventSchema = new mongoose.Schema({
    deploymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Deployment', required: true, index: true },
    type: { type: String, required: true, enum: ['request', 'bandwidth', 'cpu', 'memory'] },
    value: { type: Number, required: true },
    timestamp: { type: Date, default: Date.now, index: true },
});
AnalyticsEventSchema.index({ deploymentId: 1, type: 1, timestamp: -1 });
const AnalyticsEvent = mongoose.model('AnalyticsEvent', AnalyticsEventSchema);


// --- Middleware ---
app.set('trust proxy', 1);

// SECURITY: Use Helmet to set secure HTTP headers
app.use(helmet({
    contentSecurityPolicy: false, // Be cautious with CSP, it can break things. Configure properly if needed.
}));

// SECURITY: Apply a rate limiter to all API requests to prevent abuse
const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100, // Limit each IP to 100 requests per windowMs
    standardHeaders: true,
    legacyHeaders: false,
});
app.use('/api/', apiLimiter);

// --- SESSION FIX: Ensure a persistent session secret ---
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET) {
    console.error("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
    console.error("!! FATAL ERROR: SESSION_SECRET environment variable is not set. !!");
    console.warn("!! Using a temporary, insecure secret for this session.       !!");
    console.warn("!! All user logins will be lost on the next server restart.   !!");
    console.warn("!! For production, set a long, random string as SESSION_SECRET. !!");
    console.error("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
}


const sessionMiddleware = session({
    // Use the persistent secret from env vars, or a temporary one with a warning.
    secret: SESSION_SECRET || 'temporary_insecure_secret_for_dev_only_12345',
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
        domain: process.env.NODE_ENV === 'production' ? '.zeeploy.xyz' : undefined,
        sameSite: 'lax' // SECURITY: Mitigate CSRF attacks
    }
});

app.use(sessionMiddleware);
app.use(passport.initialize());
app.use(passport.session());

// --- Socket.io Setup ---
const wrap = middleware => (socket, next) => middleware(socket.request, {}, next);
io.use(wrap(sessionMiddleware));
io.use(wrap(passport.initialize()));
io.use(wrap(passport.session()));

io.use((socket, next) => {
    if (socket.request.user) {
        next();
    } else {
        console.log(`Socket connection rejected: unauthorized.`);
        next(new Error("unauthorized"));
    }
});

io.on('connection', (socket) => {
    console.log(`Socket connected: ${socket.id} for user: ${socket.request.user.username}`);

    socket.on('join-room', (repoName) => {
        console.log(`User ${socket.request.user.username} joining room for ${repoName}`);

        socket.rooms.forEach(room => {
            if (room !== socket.id) {
                socket.leave(room);
            }
        });
        const userSpecificRoom = `${socket.request.user.id}-${repoName}`;
        socket.join(userSpecificRoom);
        socket.emit('room-joined', { repoName });

        const activeDeployment = Object.values(activeDeployments).find(deployment => {
             return deployment.repoName === repoName && deployment.userId === socket.request.user.id.toString();
        });

        if (activeDeployment) {
            socket.emit('deployment-status', {
                repoName,
                status: activeDeployment.status,
                port: activeDeployment.port
            });
        }
    });

    socket.on('disconnect', (reason) => {
        console.log(`Socket ${socket.id} disconnected: ${reason}`);
    });

    socket.on('error', (error) => {
        console.error(`Socket ${socket.id} error:`, error);
    });
});


// --- Helper Functions ---

function getSafePath(userId, repoName, relativePath = '') {
    const safeRepoName = path.normalize(repoName).replace(/^(\.\.[\/\\])+/, '');
    if (safeRepoName.includes('..')) {
        throw new Error('Invalid repository name format.');
    }

    const userRepoBaseDir = path.resolve(REPOS_DIR, userId.toString(), safeRepoName);

    const finalPath = path.resolve(userRepoBaseDir, relativePath);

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

async function detectLanguage(projectPath) {
    const files = await fs.promises.readdir(projectPath);
    if (files.includes('package.json')) return 'nodejs';
    if (files.includes('requirements.txt') || files.includes('Pipfile') || files.includes('setup.py')) return 'python';
    if (files.includes('go.mod')) return 'go';
    if (files.includes('composer.json') || files.includes('index.php')) return 'php';
    if (files.includes('index.html')) return 'static';
    return 'unknown';
}

// Optional: Add bandwidth limit enforcement
const checkBandwidthLimit = async (deploymentId, userId) => {
    try {
        const user = await User.findById(userId);
        if (!user || user.subscriptionStatus === 'inactive') return false;

        let bandwidthLimitBytes;
        switch (user.subscriptionStatus) {
            case 'trial':
                bandwidthLimitBytes = 1000 * 1024 * 1024; // 1GB
                break;
            case 'active':
                bandwidthLimitBytes = 100 * 1024 * 1024 * 1024; // 100GB
                break;
            default:
                return false;
        }

        // Check current month usage
        const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
        const monthlyUsage = await AnalyticsEvent.aggregate([
            { 
                $match: { 
                    deploymentId: deploymentId, 
                    type: 'bandwidth', 
                    timestamp: { $gte: startOfMonth } 
                } 
            },
            { $group: { _id: null, total: { $sum: "$value" } } }
        ]);

        const totalUsage = monthlyUsage.length > 0 ? monthlyUsage[0].total : 0;
        return totalUsage < bandwidthLimitBytes;

    } catch (error) {
        console.error('Error checking bandwidth limit:', error);
        return true; // Allow on error
    }
};

// --- Proxy Middleware ---
app.use(async (req, res, next) => {
    try {
        const hostname = req.hostname;

        if (hostname === MAIN_APP_DOMAIN || hostname === BASE_DOMAIN || hostname === 'localhost') {
            return next();
        }

        let deployment;
        if (!hostname.endsWith('.' + BASE_DOMAIN)) {
            deployment = await Deployment.findOne({ customDomain: hostname, status: 'running' }).populate('userId');
        } else if (isSubdomainOfBase(hostname, BASE_DOMAIN)) {
            const subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
            if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
                deployment = await Deployment.findOne({ subdomain: subdomain, status: 'running' }).populate('userId');
            }
        }

        if (deployment && deployment.port) {
            const user = deployment.userId;

            // Log request analytic (existing)
            AnalyticsEvent.create({ deploymentId: deployment._id, type: 'request', value: 1 });
            
            if (user && user.subscriptionStatus === 'inactive') {
                 return res.status(403).send('<h1>403 Forbidden</h1><p>This application has been paused. Please upgrade your plan to reactivate it.</p>');
            }

            // Track bandwidth for incoming request
            const requestSize = parseInt(req.get('content-length')) || 0;
            if (requestSize > 0) {
                AnalyticsEvent.create({ 
                    deploymentId: deployment._id, 
                    type: 'bandwidth', 
                    value: requestSize 
                });
            }

            const proxy = createProxyMiddleware({
                target: `http://localhost:${deployment.port}`,
                changeOrigin: true,
                ws: true,
                logLevel: 'warn',
                onProxyRes: (proxyRes, req, res) => {
                    // Track outgoing bandwidth (response size)
                    const originalWrite = res.write;
                    const originalEnd = res.end;
                    let responseSize = 0;

                    res.write = function(chunk) {
                        if (chunk) {
                            responseSize += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
                        }
                        return originalWrite.apply(this, arguments);
                    };

                    res.end = function(chunk) {
                        if (chunk) {
                            responseSize += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
                        }
                        
                        // Log response bandwidth
                        if (responseSize > 0) {
                            AnalyticsEvent.create({ 
                                deploymentId: deployment._id, 
                                type: 'bandwidth', 
                                value: responseSize 
                            }).catch(console.error);
                        }
                        
                        return originalEnd.apply(this, arguments);
                    };
                },
                onError: (err, req, res) => {
                    console.error(`[Proxy Error] for ${hostname}:`, err.message);
                    if (res && !res.headersSent) {
                        res.status(502).send('<h1>502 Bad Gateway</h1><p>The application is temporarily unavailable.</p>');
                    }
                }
            });

            return proxy(req, res, next);
        }

        next();
    } catch (error) {
        console.error('[Proxy] Middleware error:', error);
        next(error);
    }
});


app.use(express.static(__dirname));

// --- Passport Configuration ---
passport.use(new GitHubStrategy({
    clientID: process.env.GITHUB_CLIENT_ID || 'REDACTED',
    clientSecret: process.env.GITHUB_CLIENT_SECRET || 'REDACTED',
    callbackURL: `https://${MAIN_APP_DOMAIN}/auth/github/callback`,
    scope: ['repo', 'user:email']
},
async (accessToken, refreshToken, profile, done) => {
    try {
        const email = profile.emails && profile.emails[0] ? profile.emails[0].value : null;
        console.log(`[GitHub Auth] Attempting login for user: ${profile.username}, email: ${email}`);

        let user = await User.findOne({ githubId: profile.id });
        if (user) {
            console.log(`[GitHub Auth] Found existing user by GitHub ID: ${user.username}`);
            user.username = profile.username;
            user.accessToken = accessToken;
            if (email) user.email = email;
            await user.save();
            return done(null, user);
        }

        if (email) {
            console.log(`[GitHub Auth] No user found with GitHub ID. Checking for existing user with email: ${email}`);
            user = await User.findOne({ email: email });
            if (user) {
                console.log(`[GitHub Auth] Found existing user by email: ${user.username}. Linking GitHub account.`);
                user.githubId = profile.id;
                user.accessToken = accessToken;
                await user.save();
                return done(null, user);
            }
        }

        console.log(`[GitHub Auth] No existing user found. Creating a new user.`);
        const newUser = await User.create({
            githubId: profile.id,
            username: profile.username,
            email: email,
            accessToken,
            trialEnds: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000)
        });
        console.log(`[GitHub Auth] New user created: ${newUser.username}`);
        return done(null, newUser);

    } catch (err) {
        console.error('GitHub auth error:', err);
        return done(err, null);
    }
}));
passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID || 'REDACTED',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || 'REDACTED',
    callbackURL: `https://${MAIN_APP_DOMAIN}/auth/google/callback`
},
async (accessToken, refreshToken, profile, done) => {
    try {
        const email = profile.emails && profile.emails[0] ? profile.emails[0].value : null;
        console.log(`[Google Auth] Attempting login for email: ${email}`);

        if (!email) {
            console.error('[Google Auth] No email found in Google profile.');
            return done(new Error('No email found in your Google profile.'), null);
        }

        let user = await User.findOne({ googleId: profile.id });
        if (user) {
            console.log(`[Google Auth] Found existing user by Google ID: ${user.username}`);
            user.username = profile.displayName;
            user.email = email;
            await user.save();
            return done(null, user);
        }

        console.log(`[Google Auth] No user found with Google ID. Checking for existing user with email: ${email}`);
        user = await User.findOne({ email: email });
        if (user) {
            console.log(`[Google Auth] Found existing user by email: ${user.username}. Linking Google account.`);
            user.googleId = profile.id;
            await user.save();
            return done(null, user);
        }

        console.log(`[Google Auth] No existing user found. Creating a new user.`);
        const newUser = await User.create({
            googleId: profile.id,
            username: profile.displayName,
            email: email,
            trialEnds: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000)
        });
        console.log(`[Google Auth] New user created: ${newUser.username}`);
        return done(null, newUser);

    } catch (err) {
        console.error('Google auth error:', err);
        return done(err, null);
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

// --- Authentication Middleware ---
function ensureAuthenticated(req, res, next) {
    if (req.isAuthenticated()) {
        return next();
    }
    res.redirect('/');
}

function ensureApiAuthenticated(req, res, next) {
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

function checkSubscriptionStatus(req, res, next) {
    if (req.user && req.user.subscriptionStatus === 'inactive') {
        return res.status(403).json({ error: 'Your trial has expired. Please upgrade to Pro.' });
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

app.get('/confirmation', ensureAuthenticated, (req, res) => {
    res.sendFile(path.join(__dirname, 'confirmation.html'));
});
app.get('/docs', ensureAuthenticated, (req, res) => {
    res.sendFile(path.join(__dirname, 'docs.html'));
});
app.get('/about', ensureAuthenticated, (req, res) => {
    res.sendFile(path.join(__dirname, 'about.html'));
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
    const { pagename } = req.params;

    const safePageName = path.normalize(pagename.replace(/\.html$/, ''))
                           .replace(/^(\.\.[\/\\])+/, '');

    const blogPath = path.join(__dirname, 'blogs', `${safePageName}.html`);

    if (fs.existsSync(blogPath)) {
        res.sendFile(blogPath);
    } else {
        res.status(404).send('Blog post not found');
    }
});

app.get('/api/blogs', (req, res) => {
    const blogsDir = path.join(__dirname, 'blogs');

    fs.readdir(blogsDir, (err, files) => {
        if (err) {
            console.error("Could not list the directory.", err);
            return res.status(500).json({ error: 'Failed to retrieve blog list.' });
        }

        const blogList = files
            .filter(file => file.endsWith('.html'))
            .map(file => file.slice(0, -5));

        res.json(blogList);
    });
});

// --- Auth Routes ---
app.get('/auth/github', passport.authenticate('github', { scope: ['repo', 'user:email'] }));

app.get('/auth/github/callback', passport.authenticate('github', {
    successRedirect: '/dashboard',
    failureRedirect: '/'
}));

app.get('/auth/google', passport.authenticate('google', { scope: ['profile', 'email'] }));

app.get('/auth/google/callback', passport.authenticate('google', {
    successRedirect: '/dashboard',
    failureRedirect: '/'
}));

// --- API Routes ---

app.post('/api/github-webhook', express.raw({ type: 'application/json', limit: '10mb' }), async (req, res) => {
    try {
        console.log('GitHub webhook received:', {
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
                console.warn('Webhook secret is configured but no signature received.');
                return res.status(401).send('Signature required.');
            }

            const hmac = crypto.createHmac('sha256', GITHUB_WEBHOOK_SECRET);
            hmac.update(req.body);
            const calculatedSignature = `sha256=${hmac.digest('hex')}`;

            if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(calculatedSignature))) {
                console.warn('Invalid webhook signature received.');
                return res.status(401).send('Invalid signature.');
            }
            console.log('Webhook signature verified successfully.');
        } else {
            console.warn('No webhook secret configured. Accepting webhook without signature verification.');
        }

        let payload;
        try {
            payload = JSON.parse(req.body.toString());
        } catch (parseError) {
            console.error('Failed to parse webhook payload:', parseError);
            return res.status(400).send('Invalid JSON payload.');
        }

        console.log('Webhook payload processed:', {
            event: req.headers['x-github-event'],
            repository: payload.repository?.full_name,
            ref: payload.ref,
            defaultBranch: payload.repository?.default_branch
        });

        if (req.headers['x-github-event'] !== 'push') {
            console.log(`Ignoring ${req.headers['x-github-event']} event`);
            return res.status(200).send('Event ignored - not a push event.');
        }

        if (!payload.repository || !payload.repository.clone_url) {
            console.error('Invalid payload: missing repository information');
            return res.status(400).send('Invalid payload: missing repository information.');
        }

        const repoUrl = payload.repository.clone_url;
        const defaultBranch = payload.repository.default_branch || 'main';
        const pushedBranch = payload.ref ? payload.ref.replace('refs/heads/', '') : null;

        if (!pushedBranch) {
            console.error('Invalid payload: missing ref information');
            return res.status(400).send('Invalid payload: missing ref information.');
        }

        console.log('Branch analysis:', {
            pushedBranch,
            defaultBranch,
            isDefaultBranch: pushedBranch === defaultBranch,
            ref: payload.ref
        });

        if (payload.ref === `refs/heads/${defaultBranch}`) {
            console.log(`✅ Push to default branch '${defaultBranch}' detected for ${repoUrl}`);

            const deployments = await Deployment.find({ repoUrl });
            if (!deployments.length) {
                console.log(`❌ No deployment found for repository: ${repoUrl}`);
                return res.status(200).send('No deployment configured for this repository.');
            }

            for (const deployment of deployments) {
                console.log(`📦 Found deployment: ${deployment.repoName} (${deployment._id})`);

                const user = await User.findById(deployment.userId);
                if (!user) {
                    console.error(`❌ User not found for deployment: ${deployment._id}`);
                    continue;
                }

                console.log(`👤 Found user: ${user.username} (subscription: ${user.subscriptionStatus})`);

                if (user.subscriptionStatus === 'inactive') {
                    console.log(`❌ User ${user.username} has inactive subscription, skipping auto-deployment`);
                    continue;
                }

                console.log(`🚀 Starting auto-deployment for ${user.username}/${deployment.repoName}`);

                await Deployment.findByIdAndUpdate(deployment._id, { status: 'deploying' });

                setImmediate(() => {
                    triggerDirectExecutionDeployment(
                        user,
                        deployment.repoUrl,
                        deployment.buildCommand,
                        deployment.startCommand,
                        deployment.customDomain
                    ).catch(err => {
                        console.error(`[FATAL] Unhandled error in webhook-triggered deployment for ${repoUrl}:`, err);
                        Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' }).catch(console.error);
                    });
                });
            }


            res.status(202).json({
                message: 'Deployment process initiated for all configured projects.',
                repository: repoUrl,
            });

        } else {
            console.log(`⏭️  Push to non-default branch '${pushedBranch}' ignored (default: '${defaultBranch}')`);
            res.status(200).send(`Ignored: Push to '${pushedBranch}' branch. Only '${defaultBranch}' branch triggers deployment.`);
        }

    } catch (error) {
        console.error('❌ Error processing GitHub webhook:', error);
        res.status(500).json({
            error: 'Internal Server Error',
            message: error.message
        });
    }
});

app.post('/api/nowpayments-webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    try {
        const receivedSignature = req.headers['x-nowpayments-sig'];
        if (!receivedSignature) {
            return res.status(401).send('No signature provided.');
        }

        const body = JSON.parse(req.body.toString());
        const sortObject = (obj) => {
            if (typeof obj !== 'object' || obj === null) return obj;
            return Object.keys(obj).sort().reduce((result, key) => {
                result[key] = sortObject(obj[key]);
                return result;
            }, {});
        };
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


app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

app.post('/api/upload/manual', ensureApiAuthenticated, checkSubscriptionStatus, upload.single('projectZip'), async (req, res) => {
    const { projectName } = req.body;
    const user = req.user;
    
     const existingDeployments = await Deployment.countDocuments({ userId: user._id });
    if (user.subscriptionStatus === 'trial' && existingDeployments >= 1) {
        return res.status(403).json({ error: 'Trial plan is limited to 1 project. Please upgrade.' });
    }

    if (!projectName || !req.file) {
        return res.status(400).json({ error: 'Project name and zip file are required.' });
    }
    if (!/^[a-zA-Z0-9-_]+$/.test(projectName)) {
        return res.status(400).json({ error: 'Invalid project name. Use letters, numbers, hyphens, and underscores only.' });
    }

    const repoName = projectName;
    const repoUrl = `manual:${user._id}:${repoName}`;

    try {
        const cloneDir = getSafePath(user.id, repoName);

        const existingDeployment = await Deployment.findOne({ userId: user._id, repoName });
        if (existingDeployment) {
            fs.unlinkSync(req.file.path);
            return res.status(409).json({ error: 'A project with this name already exists.' });
        }

        await fs.promises.mkdir(cloneDir, { recursive: true });
        const zip = new AdmZip(req.file.path);
        zip.extractAllTo(cloneDir, true);
        fs.unlinkSync(req.file.path);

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
        console.error('Manual upload error:', error);
        if (req.file && fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
        }
        if (error.message.includes('Access denied')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Failed to process project upload.' });
    }
});


app.get('/api/user', async (req, res) => {
    try {
        if (req.isAuthenticated()) {
            const user = await User.findById(req.user.id);
            if (!user) return res.status(404).json({ error: 'User not found' });
            
            if (user.subscriptionStatus === 'trial' && new Date() > new Date(user.trialEnds)) {
                await User.findByIdAndUpdate(user._id, { subscriptionStatus: 'inactive' });
                user.subscriptionStatus = 'inactive';
            }
            const userObject = user.toObject();
            delete userObject.accessToken;
            res.json(userObject);
        } else {
            res.status(401).json({ error: 'Not authenticated' });
        }
    } catch (error) {
        res.status(500).json({ error: 'Internal server error' });
    }
});

app.post('/api/user/email', ensureApiAuthenticated, async (req, res) => {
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

app.post('/api/create-invoice', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const orderId = `sub-${req.user.id}-${Date.now()}`;
        const ipnCallbackUrl = `https://${req.get('host')}/api/nowpayments-webhook`;
        const successUrl = `https://${req.get('host')}/confirmation`;

        const invoiceData = {
            price_amount: 3.00,
            price_currency: 'usd',
            order_id: orderId,
            ipn_callback_url: ipnCallbackUrl,
            success_url: successUrl,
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


app.get('/api/github-webhook/config', ensureApiAuthenticated, async (req, res) => {
    try {
        const userDeployments = await Deployment.find({ userId: req.user._id });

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
        res.status(500).json({ error: 'Failed to get webhook configuration' });
    }
});


app.get('/api/deployments/:repoName/status', ensureApiAuthenticated, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({
            repoName,
            userId: req.user._id
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found' });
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
        res.status(500).json({ error: 'Failed to get deployment status' });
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

    while (await Deployment.findOne({ subdomain: uniqueSubdomain })) {
        count++;
        uniqueSubdomain = `${subdomain}-${count}`;
    }

    return uniqueSubdomain;
}

async function performHealthCheck(port, appendToLog, repoUrl, expectedAttemptId, retries = 30, delay = 5000) {
    for (let i = 1; i <= retries; i++) {
        const currentDeployment = activeDeployments[repoUrl];
        if (!currentDeployment || currentDeployment.attemptId !== expectedAttemptId) {
            appendToLog(`Health check cancelled by a newer deployment.`);
            return false;
        }

        try {
            await axios.get(`http://localhost:${port}`, { timeout: 4000 });
            appendToLog(`Health check passed on attempt ${i}/${retries}.`);
            return true;
        } catch (error) {
            if (i < retries) {
                appendToLog(`Health check attempt ${i}/${retries} failed. Retrying in ${delay / 1000}s...`);
                await new Promise(resolve => setTimeout(resolve, delay));
            } else {
                appendToLog(`Health check failed after ${retries} attempts.`);
            }
        }
    }
    return false;
}


app.get('/api/deployments', ensureApiAuthenticated, checkSubscriptionStatus, async (req, res) => {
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

app.get('/api/repos', ensureApiAuthenticated, checkSubscriptionStatus, async (req, res) => {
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

app.post('/api/deploy', ensureApiAuthenticated, checkSubscriptionStatus, async (req, res) => {
    const { repoUrl, buildCommand, startCommand, customDomain } = req.body;

    console.log(`[${new Date().toISOString()}] Received deployment request for: ${repoUrl}`);

    if (!repoUrl) {
        return res.status(400).json({ error: 'Repository URL is required.' });
    }
    
    const user = await User.findById(req.user.id);
    const existingDeployments = await Deployment.countDocuments({ userId: user._id });
    const isNewDeployment = !(await Deployment.findOne({ repoUrl: repoUrl, userId: user._id }));

    if (user.subscriptionStatus === 'trial' && isNewDeployment && existingDeployments >= 1) {
        return res.status(403).json({ error: 'Trial plan is limited to 1 project. Please upgrade.' });
    }


    if (customDomain && !/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(customDomain.trim())) {
        return res.status(400).json({ error: 'Invalid custom domain format.' });
    }

    const repoName = repoUrl.startsWith('manual:')
        ? repoUrl.split(':')[2]
        : repoUrl.split('/').pop().replace('.git', '');


    res.status(202).json({
        message: 'Deployment process started.',
        repoName: repoName
    });

    const userSpecificRoom = `${req.user.id}-${repoName}`;
    io.to(userSpecificRoom).emit('log', {
        log: 'Deployment request received. Starting process...',
        timestamp: Date.now()
    });

    triggerDirectExecutionDeployment(req.user, repoUrl, buildCommand, startCommand, customDomain)
        .catch(err => {
            console.error(`[FATAL] Unhandled error in deployment trigger for ${repoUrl}:`, err);
            io.to(userSpecificRoom).emit('deployment-failed', {
                log: `Fatal error: ${err.message}`,
                error: err.message
            });
        });
});

const monitorProcess = (pid, deploymentId) => {
    const interval = setInterval(async () => {
        try {
            // Get all child processes including the root
            const pids = await pidtree(pid, { root: true });
            if (!pids || pids.length === 0) {
                clearInterval(interval);
                return;
            }

            // Get usage for all processes in the tree
            const stats = await pidusage(pids);
            
            // Sum the usage
            const totalCpu = Object.values(stats).reduce((sum, process) => sum + process.cpu, 0);
            const totalMemory = Object.values(stats).reduce((sum, process) => sum + process.memory, 0);

            if (stats) {
                await AnalyticsEvent.create([
                    { deploymentId, type: 'cpu', value: totalCpu },
                    { deploymentId, type: 'memory', value: totalMemory / (1024 * 1024) } // in MB
                ]);
            }
        } catch (error) {
            // If pidtree or pidusage fails, the process likely doesn't exist anymore.
            if (error instanceof pidtree.Error || (error.message && error.message.includes('No matching pid found'))) {
                 clearInterval(interval);
            } else {
                console.error(`[Monitor] Error getting process stats for PID ${pid}:`, error.message);
            }
        }
    }, 10000); // Record every 10 seconds
    return interval;
};


async function triggerDirectExecutionDeployment(user, repoUrl, buildCommand, startCommand, customDomain, sendSuccessEmail = true) {
    const isManualUpload = repoUrl.startsWith('manual:');
    const repoName = isManualUpload ? repoUrl.split(':')[2] : repoUrl.split('/').pop().replace('.git', '');
    
    const userLogDir = path.join(LOGS_DIR, user.id.toString());
    if (!fs.existsSync(userLogDir)) fs.mkdirSync(userLogDir, { recursive: true });
    const logFilePath = path.join(userLogDir, `${repoName}.log`);

    let projectRoot;
    try {
        projectRoot = getSafePath(user.id, repoName);
    } catch (e) {
        console.error(`[SECURITY] Invalid path for deployment: ${e.message}`);
        return;
    }


    try {
        fs.writeFileSync(logFilePath, '');
        console.log(`Cleared previous logs for ${repoName}`);
    } catch (err) {
        console.error(`Could not clear log file for ${repoName}:`, err);
    }

    const appendToLog = createLogAppender(logFilePath, user.id, repoName);

    let deployment;
    let newProcess = null;
    const newPort = generateRandomPort();

    const deploymentAttemptId = Date.now();

    const cloneRepo = async () => {
        const authenticatedUrl = repoUrl.replace('https://', `https://${user.accessToken}@`);
        appendToLog(`Cloning repository from: ${repoUrl}...`);
        
        await fs.promises.mkdir(path.dirname(projectRoot), { recursive: true });
        await execPromise(`git clone --depth 1 ${authenticatedUrl} "${projectRoot}"`);
        appendToLog('Repository cloned successfully.');
    };

    try {
        appendToLog(`--- NEW DEPLOYMENT: ${new Date().toISOString()} ---`);
        appendToLog(`Starting deployment for ${repoName} on port ${newPort}...`);

        if (activeDeployments[repoUrl] && activeDeployments[repoUrl].process) {
            appendToLog(`A new deployment has been triggered. Terminating the previous process (PID: ${activeDeployments[repoUrl].process.pid})...`);
            try {
                const oldDeployment = activeDeployments[repoUrl];
                if (oldDeployment.monitorInterval) clearInterval(oldDeployment.monitorInterval);
                process.kill(-oldDeployment.process.pid, 'SIGTERM');
                if (oldDeployment.port) {
                    releasePort(oldDeployment.port);
                    appendToLog(`Released old port: ${oldDeployment.port}`);
                }
                await new Promise(resolve => setTimeout(resolve, 2000));
                appendToLog('Previous process terminated.');
            } catch (e) {
                appendToLog(`Could not terminate the previous process: ${e.message}. It might have already finished.`);
            }
            delete activeDeployments[repoUrl];
        }

        activeDeployments[repoUrl] = { status: 'deploying', port: newPort, attemptId: deploymentAttemptId, repoName: repoName, userId: user.id.toString() };
        
        deployment = await Deployment.findOne({ repoName, userId: user._id });

       if (!deployment) {
            if (isManualUpload) throw new Error('Manual deployment record not found. This should not happen.');

            appendToLog('Creating new deployment record...');

            if (customDomain && customDomain.trim() !== '') {
                const existingDomainDeployment = await Deployment.findOne({ customDomain: customDomain.trim() });
                if (existingDomainDeployment) throw new Error(`Custom domain '${customDomain.trim()}' is already in use.`);
            }

            const subdomain = await generateUniqueSubdomain(repoName);
            const newDeploymentData = {
                userId: user._id, repoUrl, repoName, subdomain,
                buildCommand: buildCommand || null, startCommand: startCommand || null,
                status: 'deploying', port: newPort, source: 'github'
            };

            if (customDomain && customDomain.trim() !== '') newDeploymentData.customDomain = customDomain.trim();

            deployment = await Deployment.create(newDeploymentData);
            appendToLog(`Deployment record created with subdomain: ${subdomain}`);
        } else {
            appendToLog('Updating existing deployment record...');

            if (customDomain && customDomain.trim() !== '') {
                const existingDomainDeployment = await Deployment.findOne({
                    customDomain: customDomain.trim(), _id: { $ne: deployment._id }
                });
                if (existingDomainDeployment) throw new Error(`Custom domain '${customDomain.trim()}' is already in use.`);
            }

            deployment.buildCommand = buildCommand || deployment.buildCommand;
            deployment.startCommand = startCommand || deployment.startCommand;
            deployment.status = 'deploying';
            deployment.port = newPort;

            if (customDomain !== undefined) {
                deployment.customDomain = (customDomain && customDomain.trim() !== '') ? customDomain.trim() : undefined;
            }

            await deployment.save();
            appendToLog('Deployment record updated.');
        }

        const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
        appendToLog(`Found ${envVars.length} environment variables.`);

        let needsRebuild = false;

        if (!isManualUpload) {
            const projectExists = fs.existsSync(projectRoot);

            if (projectExists) {
                appendToLog('Project directory exists. Pulling latest changes...');
                try {
                    await execPromise('git stash', { cwd: projectRoot });
                    const { stdout: pullStdout, stderr: pullStderr } = await execPromise('git pull', { cwd: projectRoot });
                    if (pullStderr) appendToLog(`Git pull stderr: ${pullStderr}`);
                    if (pullStdout) appendToLog(`Git pull stdout: ${pullStdout}`);
                    appendToLog('Successfully pulled latest changes.');

                    try {
                        // FIX: Use ORIG_HEAD instead of HEAD~1.
                        // The repository is a shallow clone (--depth 1), so HEAD~1 (the parent commit)
                        // often does not exist, causing an error. `git pull` sets ORIG_HEAD to point
                        // to the commit before the pull, making this a reliable way to diff the changes.
                        const { stdout: diffOutput } = await execPromise('git diff --name-only ORIG_HEAD HEAD', { cwd: projectRoot });
                        const changedFiles = diffOutput.split('\n').filter(Boolean);
                        appendToLog(`Files changed in last commit: ${changedFiles.join(', ')}`);

                        const detectedLanguage = await detectLanguage(projectRoot);
                        const dependencyFiles = {
                            nodejs: ['package.json', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'],
                            python: ['requirements.txt', 'Pipfile', 'Pipfile.lock', 'pyproject.toml'],
                            go: ['go.mod', 'go.sum'],
                            php: ['composer.json', 'composer.lock']
                        };

                        if (dependencyFiles[detectedLanguage] && changedFiles.some(file => dependencyFiles[detectedLanguage].includes(path.basename(file)))) {
                            needsRebuild = true;
                            appendToLog(`Dependency file changed. A full clean and rebuild is required.`);
                        }
                    } catch (diffError) {
                        appendToLog(`Could not determine file changes: ${diffError.message}. Defaulting to rebuild.`);
                        needsRebuild = true;
                    }

                    if (needsRebuild) {
                        appendToLog('Cleaning workspace for rebuild...');
                        await execPromise('git clean -fdx', { cwd: projectRoot });
                        appendToLog('Workspace cleaned.');
                    } else {
                        appendToLog('No dependency changes. Resetting tracked files only.');
                        await execPromise('git reset --hard HEAD', { cwd: projectRoot });
                    }

                } catch (gitError) {
                    appendToLog(`Git operation failed: ${gitError.message}. Deleting directory and re-cloning as a fallback.`);
                    await fs.promises.rm(projectRoot, { recursive: true, force: true });
                    await cloneRepo();
                    needsRebuild = true;
                }
            } else {
                appendToLog('Project directory not found. Cloning repository for the first time...');
                await cloneRepo();
                needsRebuild = true;
            }
        } else {
            appendToLog('Starting deployment from manually uploaded files.');
            const topLevelFiles = fs.readdirSync(projectRoot);
            if (topLevelFiles.length === 1 && fs.statSync(path.join(projectRoot, topLevelFiles[0])).isDirectory()) {
                appendToLog(`Detected single root directory: ${topLevelFiles[0]}. Setting as project root.`);
                projectRoot = path.join(projectRoot, topLevelFiles[0]);
            }
            needsRebuild = true;
        }

        const detectedLanguage = await detectLanguage(projectRoot);
        appendToLog(`Detected language: ${detectedLanguage}`);

        let finalStartCommand = startCommand;
        let isStatic = false;

        // --- FIX: The condition `!startCommand` was the problem on redeploy. ---
        // The new logic checks if the language is PHP and if the existing start command
        // is the default one we auto-generate. If so, it FORCES a regeneration of
        // the command using the NEW port, solving the health check failure.
        // Custom user commands (e.g., `php artisan serve`) are not affected.
        if (detectedLanguage === 'php' && (!startCommand || startCommand.includes('php -S 0.0.0.0:'))) {
            const phpExecutablePath = "/usr/bin/php"; // Common path for PHP

            if (fs.existsSync(phpExecutablePath)) {
                appendToLog(`PHP executable found at: ${phpExecutablePath}. Starting PHP development server on new port ${newPort}.`);
                const publicDirExists = fs.existsSync(path.join(projectRoot, 'public'));
                const documentRoot = publicDirExists ? 'public' : '.';
                appendToLog(`Serving files from document root: '${documentRoot}'`);
                finalStartCommand = `${phpExecutablePath} -S 0.0.0.0:${newPort} -t ${documentRoot}`;
            } else {
                throw new Error(
                    `PHP application detected, but the PHP executable was not found at '${phpExecutablePath}'. ` +
                    "Please provide a custom start command or ensure PHP is installed in the environment."
                );
            }
        } else if (detectedLanguage === 'static' && !startCommand) {
            isStatic = true;
            appendToLog('Static site detected. Serving with a static file server.');

            const serveConfig = {
                rewrites: [
                    { "source": "/**", "destination": "/index.html" }
                ]
            };
            const serveConfigPath = path.join(projectRoot, 'serve.json');
            fs.writeFileSync(serveConfigPath, JSON.stringify(serveConfig, null, 2));
            appendToLog('Created serve.json to handle default routing to index.html.');
            
            const publicDirExists = fs.existsSync(path.join(projectRoot, 'public'));
            const documentRoot = publicDirExists ? 'public' : '.';
            appendToLog(`Serving files from: '${documentRoot}'`);
            
            finalStartCommand = `npx serve -l ${newPort} ${documentRoot}`;
        } else if (!startCommand) {
            if (detectedLanguage === 'nodejs') throw new Error("Start command is required. Try: 'npm start' or 'node server.js'");
            else if (detectedLanguage === 'python') throw new Error("Start command is required. Try: 'python app.py' or 'gunicorn app:app'");
            else throw new Error("Start command is required for this project type.");
        }

        deployment.language = detectedLanguage;
        deployment.isStatic = isStatic;
        deployment.startCommand = finalStartCommand;
        await deployment.save();

        if (buildCommand && buildCommand.trim() !== '' && needsRebuild) {
            appendToLog(`Running build command: ${buildCommand}`);
            const buildProcess = spawn(buildCommand, { cwd: projectRoot, shell: true });

            buildProcess.stdout.on('data', (data) => appendToLog(data.toString()));
            buildProcess.stderr.on('data', (data) => appendToLog(data.toString()));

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
        } else if (buildCommand && buildCommand.trim() !== '') {
            appendToLog('Build command specified, but no dependency changes detected. Skipping build phase.');
        } else {
            appendToLog('No build command specified, skipping build phase.');
        }

        appendToLog(`Starting application with command: ${finalStartCommand}`);

        const finalUrl = deployment.customDomain
            ? `https://${deployment.customDomain}`
            : `https://${deployment.subdomain}.${BASE_DOMAIN}`;

        const processEnv = {
            ...process.env,
            PORT: newPort.toString(),
            NODE_ENV: 'production',

            ZEEPLOY_URL: finalUrl,
            URL: finalUrl,
            HOST: finalUrl,
            HOSTNAME: finalUrl,
            APP_URL: finalUrl,
            PUBLIC_URL: finalUrl,
            WEBSITE_URL: finalUrl,
            PREVIEW_URL: finalUrl,
            VERCEL_URL: finalUrl,
            RENDER_EXTERNAL_URL: finalUrl,
            DEPLOY_URL: finalUrl,
            RAILWAY_STATIC_URL: finalUrl,

            ...envVars.reduce((acc, v) => ({ ...acc, [v.key]: v.value }), {}),
        };

        newProcess = spawn(finalStartCommand, [], {
            cwd: projectRoot, env: processEnv, shell: true,
            detached: true, stdio: ['ignore', 'pipe', 'pipe']
        });

        if (!newProcess || !newProcess.pid) throw new Error('Failed to spawn application process');

        appendToLog(`Process started with PID: ${newProcess.pid}`);
        
        const monitorInterval = monitorProcess(newProcess.pid, deployment._id);

        newProcess.stdout.on('data', (data) => appendToLog(data.toString()));
        newProcess.stderr.on('data', (data) => appendToLog(data.toString()));

        activeDeployments[repoUrl] = { process: newProcess, port: newPort, status: 'starting', attemptId: deploymentAttemptId, repoName: repoName, userId: user.id.toString(), monitorInterval };

        newProcess.on('close', async (code, signal) => {
            appendToLog(`Process exited with code ${code}, signal ${signal}`);
            const currentActive = activeDeployments[repoUrl];
            if (currentActive && currentActive.process && currentActive.process.pid === newProcess.pid) {
                if (currentActive.monitorInterval) clearInterval(currentActive.monitorInterval);
                delete activeDeployments[repoUrl];
                releasePort(newPort);
                await Deployment.updateOne({ _id: deployment._id }, { status: 'failed' });
                appendToLog(`Deployment status set to 'failed'.`);
                io.to(`${user.id}-${repoName}`).emit('deployment-failed', { log: `Process exited unexpectedly with code ${code}` });
            }
        });

        newProcess.on('error', async (err) => {
            appendToLog(`Process error: ${err.message}`);
            if(activeDeployments[repoUrl]?.monitorInterval) clearInterval(activeDeployments[repoUrl].monitorInterval);
            await Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' });
            delete activeDeployments[repoUrl];
            releasePort(newPort);
            io.to(`${user.id}-${repoName}`).emit('deployment-failed', { log: `Process error: ${err.message}` });
        });

        appendToLog(`Application process started. Waiting for it to bind to port ${newPort}...`);

        const isHealthy = await performHealthCheck(newPort, appendToLog, repoUrl, deploymentAttemptId);

        if (!isHealthy) {
            const currentDeployment = activeDeployments[repoUrl];
            if (currentDeployment && currentDeployment.attemptId === deploymentAttemptId) {
                 throw new Error(`Application failed health check on port ${newPort}. Please check your start command and ensure your app listens on the PORT environment variable. Review the logs for startup errors.`);
            } else {
                appendToLog('This deployment attempt was superseded. Halting execution.');
                return;
            }
        }

        deployment.status = 'running';
        await deployment.save();

        activeDeployments[repoUrl].status = 'running';

        const subdomainUrl = `https://${deployment.subdomain}.${BASE_DOMAIN}`;
        appendToLog('Health check passed successfully!');
        appendToLog(`Deployment completed successfully. Application is live at: ${finalUrl}`);

        if (sendSuccessEmail && user.email) {
            try {
                const { subject, html } = EmailTemplates.deploymentSuccess(user.username, repoName, finalUrl);
                await sendEmail({ to: user.email, subject, html });
                appendToLog('Success email sent.');
            } catch (emailError) {
                appendToLog(`Warning: Could not send success email: ${emailError.message}`);
            }
        }

        io.to(`${user.id}-${repoName}`).emit('deployment-success', {
            log: `🚀 Deployment successful! Your app is now live at: ${finalUrl}`,
            deployment: { ...deployment.toObject(), subdomainUrl }
        });

        appendToLog('Deployment process completed successfully.');

    } catch (error) {
        appendToLog(`DEPLOYMENT FAILED: ${error.message}`);
        console.error(`[DEPLOYMENT ERROR] ${repoUrl}:`, error);

        if (newProcess && newProcess.pid) {
            try {
                process.kill(-newProcess.pid, 'SIGTERM');
                appendToLog('Terminated failed process.');
            } catch (e) {
                console.error('Error killing failed process:', e);
                try {
                    process.kill(newProcess.pid, 'SIGKILL');
                    appendToLog('Force killed failed process.');
                } catch (e2) {
                    console.error('Error force killing failed process:', e2);
                }
            }
        }
        
        if (activeDeployments[repoUrl] && activeDeployments[repoUrl].monitorInterval) {
            clearInterval(activeDeployments[repoUrl].monitorInterval);
        }

        releasePort(newPort);

        if (deployment) {
            await Deployment.findByIdAndUpdate(deployment._id, { status: 'failed' });
            appendToLog('Deployment status updated to failed.');
        }

        delete activeDeployments[repoUrl];

        io.to(`${user.id}-${repoName}`).emit('deployment-failed', {
            log: `❌ Deployment failed: ${error.message}`,
            error: error.message
        });

        appendToLog('Deployment cleanup completed.');
    }
}


app.post('/api/deployments/:repoName/domain', ensureApiAuthenticated, checkSubscriptionStatus, ensureEmailProvided, async (req, res) => {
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

        const previewUrl = `${deployment.subdomain}.${BASE_DOMAIN}`;

        if (customDomain && customDomain.trim() !== '') {
            const trimmedDomain = customDomain.trim();
            if (!/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmedDomain)) {
                return res.status(400).json({ error: 'Invalid domain format provided.' });
            }

            const existingDeployment = await Deployment.findOne({
                customDomain: trimmedDomain,
                _id: { $ne: deployment._id }
            });
            if (existingDeployment) {
                return res.status(409).json({ error: 'This domain is already in use by another deployment.' });
            }

            try {
                const cnameRecords = await dnsPromises.resolveCname(trimmedDomain);
                if (!cnameRecords.includes(previewUrl) && !cnameRecords.includes(MAIN_APP_DOMAIN)) {
                     return res.status(400).json({ error: `CNAME record for ${trimmedDomain} does not point to ${previewUrl}.` });
                }
            } catch (error) {
                 return res.status(400).json({ error: `Could not verify CNAME record for ${trimmedDomain}. Please ensure it is set up correctly.` });
            }

            const oldDomain = deployment.customDomain;
            deployment.customDomain = trimmedDomain;
            await deployment.save();

            if (trimmedDomain !== oldDomain && req.user.email) {
                const { subject, html } = EmailTemplates.domainConnected(req.user.username, deployment.repoName, trimmedDomain);
                await sendEmail({ to: req.user.email, subject, html });
            }

            res.json({
                message: `Custom domain set to ${trimmedDomain}`,
                deployment: {
                    ...deployment.toObject(),
                    subdomainUrl: `https://${deployment.subdomain}.${BASE_DOMAIN}`
                }
            });

        } else { 
            deployment.customDomain = null;
            await deployment.save();
            res.json({
                message: 'Custom domain removed',
                deployment: {
                    ...deployment.toObject(),
                    subdomainUrl: `https://${deployment.subdomain}.${BASE_DOMAIN}`
                }
            });
        }

    } catch (error) {
        console.error('Error setting custom domain:', error);
        res.status(500).json({ error: 'Failed to set custom domain.' });
    }
});


app.delete('/api/deployments/:repoName', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

        const active = activeDeployments[deployment.repoUrl];
        if (active && active.process) {
            try {
                if(active.monitorInterval) clearInterval(active.monitorInterval);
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

        if (deployment.subdomain) {
            delete proxyCache[`${deployment.subdomain}.${BASE_DOMAIN}`];
        }
        if (deployment.customDomain) {
            delete proxyCache[deployment.customDomain];
        }

        const cloneDir = getSafePath(req.user.id, repoName);
        const logFilePath = path.join(LOGS_DIR, req.user.id.toString(), `${repoName}.log`);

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

        await AnalyticsEvent.deleteMany({ deploymentId: deployment._id });
        await EnvironmentVariable.deleteMany({ deploymentId: deployment._id });
        await Deployment.findByIdAndDelete(deployment._id);

        res.json({ message: 'Deployment deleted successfully.' });
    } catch (error) {
        if (error.message.includes('Access denied')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Failed to delete deployment.' });
    }
});

app.get('/api/check-domain-status/:domain', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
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

app.get('/api/logs/:repoName', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        if (!deployment) return res.status(404).json({ error: 'Deployment not found' });
        
        const logFilePath = path.join(LOGS_DIR, req.user.id.toString(), `${repoName}.log`);
        let logs = 'No logs found for this deployment.';
        if (fs.existsSync(logFilePath)) {
            logs = await fs.promises.readFile(logFilePath, 'utf-8');
        }
        res.json({ logs });
    } catch (error) {
        res.status(500).json({ error: 'Failed to retrieve logs.' });
    }
});

app.get('/api/deployments/:repoName/analytics', ensureApiAuthenticated, checkSubscriptionStatus, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

        const now = new Date();
        
        // Requests (Last 24 Hours) - existing code
        const twentyFourHoursAgo = new Date(now);
        twentyFourHoursAgo.setHours(now.getHours() - 24);
        const requestEvents = await AnalyticsEvent.aggregate([
             { $match: { deploymentId: deployment._id, type: 'request', timestamp: { $gte: twentyFourHoursAgo } } },
             { $group: {
                 _id: { $hour: "$timestamp" },
                 count: { $sum: 1 }
             }},
             { $sort: { _id: 1 }}
        ]);
        
        // Bandwidth (Last 24 Hours) - NEW
        const bandwidthEvents = await AnalyticsEvent.aggregate([
            { $match: { deploymentId: deployment._id, type: 'bandwidth', timestamp: { $gte: twentyFourHoursAgo } } },
            { $group: {
                _id: { $hour: "$timestamp" },
                totalBytes: { $sum: "$value" }
            }},
            { $sort: { _id: 1 }}
        ]);

        // Total bandwidth usage - NEW
        const totalBandwidthToday = await AnalyticsEvent.aggregate([
            { $match: { 
                deploymentId: deployment._id, 
                type: 'bandwidth', 
                timestamp: { $gte: new Date(now.getFullYear(), now.getMonth(), now.getDate()) }
            }},
            { $group: { _id: null, total: { $sum: "$value" } }}
        ]);

        const requestsData = {
            labels: Array.from({ length: 24 }, (_, i) => {
                 const hour = (now.getHours() - (23 - i) + 24) % 24;
                 return `${hour}:00`;
            }),
            data: Array(24).fill(0)
        };
        const hourMap = new Map(requestEvents.map(item => [item._id, item.count]));
        requestsData.labels.forEach((label, index) => {
            const hour = parseInt(label.split(':')[0]);
            if(hourMap.has(hour)) {
                requestsData.data[index] = hourMap.get(hour);
            }
        });

        // Bandwidth data - NEW
        const bandwidthData = {
            labels: Array.from({ length: 24 }, (_, i) => {
                const hour = (now.getHours() - (23 - i) + 24) % 24;
                return `${hour}:00`;
            }),
            data: Array(24).fill(0)
        };
        const bandwidthHourMap = new Map(bandwidthEvents.map(item => [item._id, Math.round(item.totalBytes / (1024 * 1024) * 100) / 100])); // Convert to MB
        bandwidthData.labels.forEach((label, index) => {
            const hour = parseInt(label.split(':')[0]);
            if(bandwidthHourMap.has(hour)) {
                bandwidthData.data[index] = bandwidthHourMap.get(hour);
            }
        });

        // CPU & Memory (Last 2 minutes, every 10 seconds) - existing code
        const twoMinutesAgo = new Date(now);
        twoMinutesAgo.setMinutes(now.getMinutes() - 2);
        const resourceEvents = await AnalyticsEvent.find({
            deploymentId: deployment._id,
            type: { $in: ['cpu', 'memory'] },
            timestamp: { $gte: twoMinutesAgo }
        }).sort({ timestamp: -1 }).limit(24);

        const cpuData = { labels: [], data: [] };
        const memoryData = { labels: [], data: [] };
        resourceEvents.reverse().forEach(event => {
            const label = new Date(event.timestamp).toLocaleTimeString('en-US', { minute: '2-digit', second: '2-digit' });
            if (event.type === 'cpu' && !cpuData.labels.includes(label)) {
                cpuData.labels.push(label);
                cpuData.data.push(event.value);
            } else if (event.type === 'memory' && !memoryData.labels.includes(label)) {
                 memoryData.labels.push(label);
                 memoryData.data.push(event.value);
            }
        });

        res.json({
            requests: requestsData,
            bandwidth: bandwidthData, // NEW
            totalBandwidthToday: totalBandwidthToday.length > 0 ? Math.round(totalBandwidthToday[0].total / (1024 * 1024) * 100) / 100 : 0, // NEW (in MB)
            cpu: cpuData,
            memory: memoryData
        });

    } catch (error) {
        console.error("Analytics Error:", error);
        res.status(500).json({ error: 'Failed to retrieve analytics data.' });
    }
});

// Add a new endpoint for bandwidth limits/monitoring
app.get('/api/deployments/:repoName/bandwidth-usage', ensureApiAuthenticated, checkSubscriptionStatus, async (req, res) => {
    try {
        const { repoName } = req.params;
        const { period = '30d' } = req.query; // Support different periods
        
        const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

        const now = new Date();
        let startDate;

        switch (period) {
            case '24h':
                startDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
                break;
            case '7d':
                startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
                break;
            case '30d':
            default:
                startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
                break;
        }

        const bandwidthUsage = await AnalyticsEvent.aggregate([
            { 
                $match: { 
                    deploymentId: deployment._id, 
                    type: 'bandwidth', 
                    timestamp: { $gte: startDate } 
                } 
            },
            {
                $group: {
                    _id: {
                        year: { $year: "$timestamp" },
                        month: { $month: "$timestamp" },
                        day: { $dayOfMonth: "$timestamp" }
                    },
                    totalBytes: { $sum: "$value" },
                    requestCount: { $sum: 1 }
                }
            },
            { $sort: { "_id.year": 1, "_id.month": 1, "_id.day": 1 } }
        ]);

        const totalUsage = await AnalyticsEvent.aggregate([
            { 
                $match: { 
                    deploymentId: deployment._id, 
                    type: 'bandwidth', 
                    timestamp: { $gte: startDate } 
                } 
            },
            { $group: { _id: null, total: { $sum: "$value" } } }
        ]);

        // Convert bytes to MB and format data
        const dailyUsage = bandwidthUsage.map(day => ({
            date: `${day._id.year}-${String(day._id.month).padStart(2, '0')}-${String(day._id.day).padStart(2, '0')}`,
            bandwidthMB: Math.round(day.totalBytes / (1024 * 1024) * 100) / 100,
            requests: day.requestCount
        }));

        const totalMB = totalUsage.length > 0 ? Math.round(totalUsage[0].total / (1024 * 1024) * 100) / 100 : 0;

        // Define bandwidth limits based on subscription
        const user = await User.findById(req.user._id);
        let bandwidthLimitMB;
        switch (user.subscriptionStatus) {
            case 'trial':
                bandwidthLimitMB = 1000; // 1GB for trial
                break;
            case 'active':
                bandwidthLimitMB = 100000; // 100GB for paid
                break;
            default:
                bandwidthLimitMB = 0;
                break;
        }

        res.json({
            period,
            dailyUsage,
            totalUsageMB: totalMB,
            bandwidthLimitMB,
            usagePercentage: bandwidthLimitMB > 0 ? Math.round((totalMB / bandwidthLimitMB) * 100) : 0,
            isNearLimit: bandwidthLimitMB > 0 && (totalMB / bandwidthLimitMB) > 0.8
        });

    } catch (error) {
        console.error("Bandwidth usage error:", error);
        res.status(500).json({ error: 'Failed to retrieve bandwidth usage.' });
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
            console.error(`Error truncating log file ${logFilePath}:`, err);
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
        io.to(userSpecificRoom).emit('log', { log: plainMessage, timestamp: Date.now() });

        try {
            fs.appendFileSync(logFilePath, timestampedMessage + '\n');
            truncateLogFile(logFilePath).catch(err => {
                console.error("Background log truncation failed:", err);
            });
        } catch (err) {
            console.error('Error writing to log file:', logFilePath, err);
        }
    };
};
app.get('/api/vars/:repoName', ensureApiAuthenticated, checkSubscriptionStatus, ensureEmailProvided, async (req, res) => {
    try {
        const deployment = await Deployment.findOne({ repoName: req.params.repoName, userId: req.user._id });
        if (!deployment) return res.json([]);
        const vars = await EnvironmentVariable.find({ deploymentId: deployment._id });
        res.json(vars.map(v => ({ key: v.key, value: '••••••••' })));
    } catch (error) {
        res.status(500).json({ error: 'Failed to get environment variables' });
    }
});

app.post('/api/vars/:repoName', ensureApiAuthenticated, checkSubscriptionStatus, ensureEmailProvided, async (req, res) => {
    try {
        const { key, value } = req.body;
        const { repoName } = req.params;

        if (!key || !value) {
            return res.status(400).json({ error: 'Key and value are required' });
        }
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
            return res.status(400).json({ error: 'Invalid environment variable key.' });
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

app.post('/api/files/:repoName/new-file', ensureApiAuthenticated, checkSubscriptionStatus, async (req, res) => {
    const { repoName } = req.params;
    const { newPath } = req.body;

    if (!newPath) {
        return res.status(400).json({ error: 'New file path is required.' });
    }

    try {
        const fullPath = getSafePath(req.user.id, repoName, newPath);
        if (fs.existsSync(fullPath)) {
            return res.status(409).json({ error: 'File already exists.' });
        }
        fs.mkdirSync(path.dirname(fullPath), { recursive: true });
        fs.writeFileSync(fullPath, '', 'utf-8');
        res.status(201).json({ message: 'File created successfully.' });
    } catch (error) {
        console.error("Create file error:", error);
        if (error.message.includes('Access denied')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Failed to create file.' });
    }
});

app.post('/api/files/:repoName/new-folder', ensureApiAuthenticated, checkSubscriptionStatus, async (req, res) => {
    const { repoName } = req.params;
    const { newPath } = req.body;

    if (!newPath) {
        return res.status(400).json({ error: 'New folder path is required.' });
    }

    try {
        const fullPath = getSafePath(req.user.id, repoName, newPath);
        if (fs.existsSync(fullPath)) {
            return res.status(409).json({ error: 'Folder already exists.' });
        }
        fs.mkdirSync(fullPath, { recursive: true });
        res.status(201).json({ message: 'Folder created successfully.' });
    } catch (error) {
        console.error("Create folder error:", error);
        if (error.message.includes('Access denied')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Failed to create folder.' });
    }
});

app.post('/api/files/:repoName/delete', ensureApiAuthenticated, checkSubscriptionStatus, async (req, res) => {
    const { repoName } = req.params;
    const { path: itemPath } = req.body;

    if (!itemPath) {
        return res.status(400).json({ error: 'Item path is required.' });
    }

    try {
        const fullPath = getSafePath(req.user.id, repoName, itemPath);
        if (!fs.existsSync(fullPath)) {
            return res.status(404).json({ error: 'Item not found.' });
        }

        const stats = fs.lstatSync(fullPath);
        if (stats.isDirectory()) {
            fs.rmSync(fullPath, { recursive: true, force: true });
        } else {
            fs.unlinkSync(fullPath);
        }

        res.json({ message: 'Item deleted successfully.' });
    } catch (error) {
        console.error("Delete item error:", error);
        if (error.message.includes('Access denied')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Failed to delete item.' });
    }
});

app.get('/api/files/:repoName', ensureApiAuthenticated, checkSubscriptionStatus, async (req, res) => {
    const { repoName } = req.params;

    try {
        const repoPath = getSafePath(req.user.id, repoName);
        if (!fs.existsSync(repoPath)) {
            return res.status(404).json({ error: 'Project directory not found.' });
        }

        const readDir = (dir) => {
            const entries = fs.readdirSync(dir, { withFileTypes: true });
            return entries
                .filter(entry => entry.name !== '.git')
                .map(entry => {
                    const fullPath = path.join(dir, entry.name);
                    return {
                        name: entry.name,
                        path: path.relative(repoPath, fullPath).replace(/\\/g, '/'),
                        isDirectory: entry.isDirectory(),
                        children: entry.isDirectory() ? readDir(fullPath) : []
                    };
                });
        };

        const fileTree = readDir(repoPath);
        res.json(fileTree);
    } catch (error) {
        console.error("File tree reading error:", error);
        if (error.message.includes('Access denied')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Failed to read project files.' });
    }
});

app.get('/api/download/:repoName', ensureApiAuthenticated, async (req, res) => {
    try {
        const { repoName } = req.params;
        const deployment = await Deployment.findOne({ repoName, userId: req.user._id });
        if (!deployment) {
            return res.status(404).send('Deployment not found.');
        }

        const repoPath = getSafePath(req.user.id, repoName);
        if (!fs.existsSync(repoPath)) {
            return res.status(404).send('Project directory not found.');
        }

        const zip = new AdmZip();
        zip.addLocalFolder(repoPath);
        const zipBuffer = zip.toBuffer();

        res.set('Content-Type', 'application/zip');
        res.set('Content-Disposition', `attachment; filename=${repoName}.zip`);
        res.send(zipBuffer);
    } catch (error) {
        console.error('Error creating zip for download:', error);
        if (error.message.includes('Access denied')) {
            return res.status(403).send(error.message);
        }
        res.status(500).send('Failed to create project archive.');
    }
});

app.get('/api/files/:repoName/*', ensureApiAuthenticated, checkSubscriptionStatus, async (req, res) => {
    const { repoName } = req.params;
    const filePath = req.params[0];

    try {
        const fullPath = getSafePath(req.user.id, repoName, filePath);
        if (!fs.existsSync(fullPath) || fs.lstatSync(fullPath).isDirectory()) {
            return res.status(404).json({ error: 'File not found.' });
        }
        const content = fs.readFileSync(fullPath, 'utf-8');
        res.type('text/plain').send(content);
    } catch (error) {
        if (error.message.includes('Access denied')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Failed to read file content.' });
    }
});

app.post('/api/files/:repoName/*', ensureApiAuthenticated, checkSubscriptionStatus, express.text({ type: '*/*' }), async (req, res) => {
    const { repoName } = req.params;
    const filePath = req.params[0];
    const content = req.body;

    try {
        const fullPath = getSafePath(req.user.id, repoName, filePath);
        fs.writeFileSync(fullPath, content, 'utf-8');
        res.json({ message: 'File saved successfully.' });
    } catch (error) {
        if (error.message.includes('Access denied')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Failed to save file.' });
    }
});


async function stopAllUserApps(userId) {
    const deploymentsToStop = await Deployment.find({ userId: userId, status: 'running' });
    console.log(`Found ${deploymentsToStop.length} running deployments to stop for inactive user ${userId}`);

    for (const deployment of deploymentsToStop) {
        const active = activeDeployments[deployment.repoUrl];
        if (active && active.process) {
            console.log(`Stopping process for ${deployment.repoName} (PID: ${active.process.pid})`);
            try {
                if(active.monitorInterval) clearInterval(active.monitorInterval);
                process.kill(-active.process.pid, 'SIGTERM');
                if (active.port) releasePort(active.port);
            } catch (err) {
                 console.error(`Failed to stop process for ${deployment.repoName}: ${err.message}`);
            }
             delete activeDeployments[deployment.repoUrl];
        }
        deployment.status = 'paused';
        await deployment.save();
    }
}


async function checkExpiredTrials() {
    console.log('Checking for expired trials...');
    try {
        const expiredUsers = await User.find({
            subscriptionStatus: 'trial',
            trialEnds: { $lt: new Date() }
        });

        if (expiredUsers.length > 0) {
            console.log(`Found ${expiredUsers.length} expired trial users.`);
            for (const user of expiredUsers) {
                user.subscriptionStatus = 'inactive';
                await user.save();
                await stopAllUserApps(user._id);
                console.log(`Deactivated account and stopped apps for user ${user.username}`);
            }
        }
    } catch (error) {
        console.error('Error checking for expired trials:', error);
    }
}

async function redeployOnStartup() {
    console.log('Checking for deployments to restart...');
    try {
        const deploymentsToRestart = await Deployment.find({ status: 'running' });
        console.log(`Found ${deploymentsToRestart.length} deployments to restart sequentially.`);

        for (const deployment of deploymentsToRestart) {
            console.log(`Restarting deployment: ${deployment.repoName}`);
            try {
                const user = await User.findById(deployment.userId);

                if (!user) {
                    console.log(`User for deployment ${deployment.repoName} not found, pausing.`);
                    await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused' });
                    continue;
                }
                
                if (user.subscriptionStatus === 'inactive') {
                    console.log(`User ${user.username} has an inactive subscription, pausing deployment ${deployment.repoName}.`);
                    await Deployment.findByIdAndUpdate(deployment._id, { status: 'paused' });
                    continue;
                }

                await triggerDirectExecutionDeployment(
                    user,
                    deployment.repoUrl,
                    deployment.buildCommand,
                    deployment.startCommand,
                    deployment.customDomain,
                    false // Do not send email on startup
                );

                console.log(`Finished restarting ${deployment.repoName}. Waiting before next.`);
                await new Promise(resolve => setTimeout(resolve, 5000));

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

app.get('/api/deployments/debug', ensureApiAuthenticated, async (req, res) => {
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

app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    if (!res.headersSent) {
        res.status(500).json({ error: 'Internal server error' });
    }
});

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
                if(dep.monitorInterval) clearInterval(dep.monitorInterval);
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

async function startServer() {
    try {
        console.log('Connecting to MongoDB...');
        await mongoose.connect(MONGODB_URI, {
            connectTimeoutMS: 30000,
            socketTimeoutMS: 45000,
            serverSelectionTimeoutMS: 45000,
        });
        console.log('MongoDB connected successfully.');

        transporter.verify(function (error, success) {
            if (error) {
                console.error("SMTP Connection Error:", error);
            } else {
                console.log("📧 SMTP Server is ready to take our messages");
            }
        });
        
        setInterval(checkExpiredTrials, 1000 * 60 * 60); // Check every hour
        checkExpiredTrials();

        server.listen(PORT, () => {
            console.log(`🚀 Server running on http://localhost:${PORT}`);
            console.log(`📱 Main app: https://${MAIN_APP_DOMAIN}`);
            console.log(`🌐 Subdomains: *.${BASE_DOMAIN}`);
            console.log('🔄 Starting deployment recovery...');

            setTimeout(redeployOnStartup, 5000);
        });

    } catch (err) {
        console.error('Failed to start server:', err);
        process.exit(1);
    }
}

startServer();

module.exports = app;
