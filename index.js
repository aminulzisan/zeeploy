require('dotenv').config(); // Load environment variables from .env file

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
// SECURITY: Import helmet to set various secure HTTP headers
const helmet = require('helmet');
// SECURITY: Import rate-limiter to prevent brute-force attacks
const rateLimit = require('express-rate-limit');
// NEW: Required for getting container stats
const os = require('os');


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
const MONGODB_URI = process.env.MONGODB_URI;
const MAIN_APP_DOMAIN = 'www.zeeploy.xyz';
const BASE_DOMAIN = 'zeeploy.xyz';
const GITHUB_WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET;

// --- Admin Configuration ---
const ADMIN_GITHUB_IDS = ['113408314'];


// --- NOWPayments API Details ---
const NOWPAYMENTS_API_KEY = process.env.NOWPAYMENTS_API_KEY;
const NOWPAYMENTS_IPN_SECRET_KEY = process.env.NOWPAYMENTS_IPN_SECRET_KEY;
const NOWPAYMENTS_API_URL = 'https://api.nowpayments.io/v1';

// NEW: Plan Definitions (FIXED: Hobby plan now has 4 apps to match frontend)
const PLANS = {
    free: {
        name: 'Free',
        price: 0,
        apps: 1,
        ram: '256m',
        cpu: '0.1',
        storage: '500MB',
        bandwidthGB: 5, // Bandwidth in GB
        support: 'Community'
    },
    hobby: {
        name: 'Hobby',
        price: 3,
        apps: 4, // <-- UPDATED: Changed from 5 back to 4 as per your request
        ram: '2g',
        cpu: '1.0',
        storage: '5GB',
        bandwidthGB: 70, // Bandwidth in GB
        support: 'Community + basic email'
    },
    production: {
        name: 'Production',
        price: 10,
        apps: 10,
        ram: '5g',
        cpu: '2.0',
        storage: '15GB',
        bandwidthGB: Infinity, // Unlimited bandwidth
        support: 'Priority email support'
    }
};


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
    limits: {
        fileSize: 100 * 1024 * 1024
    } // 100MB limit
});

const activeDeployments = {};
const portRegistry = new Set();
// NEW: Store container bandwidth history to calculate deltas
const containerBandwidthHistory = {};
// FIX: Define the missing object to prevent shutdown crashes.
const activeBandwidthMonitors = {};


// --- Nodemailer Transport ---
const transporter = nodemailer.createTransport({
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
        // FIX: The 'from' address must match the authenticated user (SMTP_USER) when using Gmail SMTP.
        // Using a different address can cause emails to be rejected.
        const info = await transporter.sendMail({
            from: `"Zeeploy" <${process.env.SMTP_USER}>`,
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
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 20px auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
                <div style="background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px;">Welcome Aboard!</h1>
                </div>
                <div style="padding: 25px;">
                    <h2 style="color: #8B5CF6;">Hi ${username},</h2>
                    <p>We're thrilled to have you at Zeeploy! You're now ready to deploy your projects with ease and efficiency.</p>
                    <p>To get started, simply log in to your dashboard and connect your first repository. Our goal is to make your deployment process as smooth as possible.</p>
                    <a href="https://${MAIN_APP_DOMAIN}/dashboard" style="display: inline-block; padding: 12px 20px; margin-top: 15px; background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; text-decoration: none; border-radius: 5px; font-weight: bold;">Go to Dashboard</a>
                    <p style="margin-top: 20px; font-size: 0.9em; color: #777;">If you have any questions, feel free to check out our documentation or reach out to our support team.</p>
                </div>
                <div style="background-color: #f7f7f7; padding: 15px; text-align: center; font-size: 0.8em; color: #aaa;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    newTicketAdminNotification: (username, ticketSubject, ticketId) => ({
        subject: `[New Support Ticket] - ${ticketSubject}`,
        html: `
            <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 20px auto; border: 1px solid #e0e0e0; border-radius: 8px;">
                <div style="padding: 20px;">
                    <h2 style="color: #8B5CF6;">New Support Ticket Created</h2>
                    <p>A new support ticket has been submitted by user <strong>${username}</strong>.</p>
                    <ul style="list-style-type: none; padding: 0;">
                        <li><strong>Ticket ID:</strong> #${ticketId.slice(-6)}</li>
                        <li><strong>Subject:</strong> ${ticketSubject}</li>
                    </ul>
                    <p>Please log in to the admin dashboard to review and respond to the ticket.</p>
                    <a href="https://${MAIN_APP_DOMAIN}/support" style="display: inline-block; padding: 10px 15px; background-color: #8B5CF6; color: white; text-decoration: none; border-radius: 5px;">View Ticket</a>
                </div>
            </div>
        `
    }),
    newReplyUserNotification: (username, ticketSubject, ticketId) => ({
        subject: `[Admin Reply] - ${ticketSubject}`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 20px auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
                 <div style="background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px;">We've Replied to Your Ticket</h1>
                </div>
                <div style="padding: 25px;">
                    <h2 style="color: #8B5CF6;">Hi ${username},</h2>
                    <p>We've updated your support ticket (<strong>#${ticketId.slice(-6)}</strong>) regarding: "<strong>${ticketSubject}</strong>".</p>
                    <p>Please log in to view the response from our team and continue the conversation.</p>
                    <a href="https://${MAIN_APP_DOMAIN}/support" style="display: inline-block; padding: 12px 20px; margin-top: 10px; background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; text-decoration: none; border-radius: 5px; font-weight: bold;">View Reply</a>
                </div>
                <div style="background-color: #f7f7f7; padding: 15px; text-align: center; font-size: 0.8em; color: #aaa;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    // FIX: Added the missing email template for domain connection notifications.
    domainConnected: (username, repoName, domain) => ({
        subject: `✅ Your domain for ${repoName} is live!`,
        html: `
             <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 20px auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
                <div style="background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px;">Custom Domain Connected</h1>
                </div>
                <div style="padding: 25px;">
                    <h2 style="color: #8B5CF6;">Hi ${username},</h2>
                    <p>Great news! Your custom domain <strong>${domain}</strong> has been successfully connected to your project: <strong>${repoName}</strong>.</p>
                    <p>It may take a few moments for the SSL certificate to be issued and for the changes to propagate globally.</p>
                    <a href="https://${domain}" style="display: inline-block; padding: 12px 20px; margin-top: 15px; background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; text-decoration: none; border-radius: 5px; font-weight: bold;">Visit Your Site</a>
                </div>
                 <div style="background-color: #f7f7f7; padding: 15px; text-align: center; font-size: 0.8em; color: #aaa;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    // FIX: Added the missing email template for successful deployments.
    deploymentSuccess: (username, repoName, url) => ({
        subject: `🚀 Your project "${repoName}" is live!`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 20px auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
                <div style="background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px;">Deployment Successful!</h1>
                </div>
                <div style="padding: 25px;">
                    <h2 style="color: #8B5CF6;">Hi ${username},</h2>
                    <p>Your project, <strong>${repoName}</strong>, has been successfully built and deployed.</p>
                    <p>It is now live and accessible at the following URL:</p>
                    <a href="${url}" style="display: inline-block; padding: 12px 20px; margin-top: 15px; background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; text-decoration: none; border-radius: 5px; font-weight: bold;">Visit Your Live Site</a>
                </div>
                 <div style="background-color: #f7f7f7; padding: 15px; text-align: center; font-size: 0.8em; color: #aaa;">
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
    console.error("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
    console.error("!! FATAL SECURITY ERROR: ENCRYPTION_KEY environment variable is not set     !!");
    console.error("!! or is not 32 characters long. GitHub tokens will not be encrypted.       !!");
    console.warn("!! For production, generate a secure random 32-character string and set it. !!");
    console.error("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!");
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
        console.error(`Decryption failed: ${error.message}. Hash: ${hash}`);
        // Return null on failure to prevent application crashes from corrupted data
        return null;
    }
}


// --- Database Schemas ---
const UserSchema = new mongoose.Schema({
    googleId: {
        type: String,
        unique: true,
        sparse: true
    },
    githubId: {
        type: String,
        unique: true,
        sparse: true
    },
    username: {
        type: String,
        required: true
    },
    email: {
        type: String,
        unique: true,
        sparse: true
    },
    // SECURITY: The accessToken is now stored encrypted in 'iv:authTag:encrypted' format
    accessToken: {
        type: String,
    },
    plan: {
        type: String,
        default: 'free',
        enum: ['free', 'hobby', 'production']
    },
    subscriptionStatus: {
        type: String,
        default: 'active',
        enum: ['active', 'inactive']
    },
    bandwidthUsed: {
        type: Number,
        default: 0 // Stored in bytes
    },
    bandwidthResetDate: {
        type: Date,
        default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // Default to 30 days from now
    },
    // NEW: Add a field to track when the current paid plan expires.
    planExpiresAt: {
        type: Date
    },
    nowPaymentsInvoiceId: {
        type: String
    },
    role: {
        type: String,
        default: 'user',
        enum: ['user', 'admin']
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
});
const User = mongoose.model('User', UserSchema);

const DeploymentSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    repoUrl: {
        type: String,
        required: true
    },
    repoName: {
        type: String,
        required: true
    },
    source: {
        type: String,
        default: 'github',
        enum: ['github', 'manual']
    },
    buildCommand: {
        type: String
    },
    startCommand: {
        type: String
    },
    isStatic: {
        type: Boolean,
        default: false
    },
    status: {
        type: String,
        default: 'paused',
        enum: ['deploying', 'running', 'paused', 'failed']
    },
    language: {
        type: String,
        default: 'unknown'
    },
    port: {
        type: Number
    },
    subdomain: {
        type: String,
        unique: true,
        sparse: true
    },
    customDomain: {
        type: String,
        unique: true,
        sparse: true
    },
}, {
    timestamps: true,
    indexes: [{
        fields: {
            userId: 1,
            repoUrl: 1
        },
        unique: true
    }]
});
const Deployment = mongoose.model('Deployment', DeploymentSchema);

const EnvVariableSchema = new mongoose.Schema({
    deploymentId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Deployment',
        required: true
    },
    key: {
        type: String,
        required: true
    },
    value: {
        type: String,
        required: true
    }
});
const EnvironmentVariable = mongoose.model('EnvironmentVariable', EnvVariableSchema);

const TicketSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    subject: {
        type: String,
        required: true
    },
    message: {
        type: String,
        required: true
    },
    status: {
        type: String,
        default: 'open',
        enum: ['open', 'in-progress', 'closed']
    },
    replies: [{
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true
        },
        message: {
            type: String,
            required: true
        },
        isAdmin: {
            type: Boolean,
            default: false
        },
        createdAt: {
            type: Date,
            default: Date.now
        }
    }]
}, {
    timestamps: true
});
const Ticket = mongoose.model('Ticket', TicketSchema);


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

async function detectLanguage(projectPath) {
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
        const { stdout } = await execPromise(
            `docker stats ${containerId} --no-stream --format "{{.NetIO}}"`
        );
        
        const networkIO = stdout.trim();
        
        // Handle cases where there's no traffic or the container is just starting
        if (!networkIO || networkIO.toLowerCase().includes('0b / 0b')) {
            return { id: containerId, received: 0, sent: 0, total: 0 };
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
        if (!err.message.toLowerCase().includes('no such object')) {
            console.error(`Failed to get network stats for container ${containerId}:`, err.message);
        }
        return null;
    }
}


/**
 * Tracks bandwidth usage for all active deployments by querying the database.
 * This is the primary, robust method for tracking bandwidth.
 */
async function trackAllContainerBandwidth() {
    console.log('[Bandwidth Tracker] Running periodic check...');
    try {
        const runningDeployments = await Deployment.find({ status: 'running' }).populate('userId');

        if (runningDeployments.length === 0) {
            console.log('[Bandwidth Tracker] No deployments with status "running" found in database.');
            return;
        }
        
        console.log(`[Bandwidth Tracker] Found ${runningDeployments.length} running deployment(s) to check.`);

        for (const deployment of runningDeployments) {
            const user = deployment.userId;
            if (!user) {
                console.log(`[Bandwidth Tracker] Skipping deployment ${deployment.repoName}, user not found.`);
                continue;
            }
            
            // Use the deterministic container name to find the container
            const containerName = `zeeploy-app-${user._id}-${deployment.repoName}`.toLowerCase();
            const stats = await getContainerNetworkStats(containerName);
            
            if (!stats) {
                console.log(`[Bandwidth Tracker] Could not get stats for container ${containerName}. It may be stopped or starting up.`);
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
                console.log(`[Bandwidth] Started tracking container ${containerName} (initial total: ${stats.total} bytes). New usage will be tracked from this point.`);
                
                // FIX: REMOVED the block that incorrectly added the initial total to the user's bandwidth.
                // We only want to record the starting point and track deltas from now on.
                
                continue; // Move to the next container
            }

            const history = containerBandwidthHistory[containerId];
            const delta = stats.total - history.lastTotal;

            // Only update if there's new bandwidth usage
            if (delta > 0) {
                history.lastTotal = stats.total;
                console.log(`[Bandwidth Delta] ${deployment.repoName}: +${delta} bytes (Container Total: ${stats.total})`);
                
                try {
                    const result = await User.findByIdAndUpdate(
                        user._id,
                        { $inc: { bandwidthUsed: delta } },
                        { new: true }
                    );
                    
                    if (result) {
                        console.log(`[Bandwidth Updated] User: ${result.username}, New Total Used: ${result.bandwidthUsed} bytes`);
                    }
                } catch (dbErr) {
                    console.error(`[Bandwidth] Failed to update user bandwidth for ${user.username}:`, dbErr.message);
                }
            }
        }
    } catch (error) {
        console.error('[Bandwidth Tracker] A fatal error occurred in the tracking cycle:', error.message);
    }
}


/**
 * Cleanup bandwidth history when containers are removed
 */
function cleanupContainerBandwidthHistory(containerId) {
    if (containerBandwidthHistory[containerId]) {
        console.log(`[Bandwidth] Cleared history for container ${containerId}`);
        delete containerBandwidthHistory[containerId];
    }
}

// --- Proxy Middleware (Simplified) ---
app.use(async (req, res, next) => {
    try {
        const hostname = req.hostname;

        if (hostname === MAIN_APP_DOMAIN || hostname === BASE_DOMAIN || hostname === 'localhost') {
            return next();
        }

        let runningDeployment;
        let nonRunningDeployment;

        // First, check for a running deployment
        if (!hostname.endsWith('.' + BASE_DOMAIN)) {
            runningDeployment = await Deployment.findOne({
                customDomain: hostname,
                status: 'running'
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

        // If a running deployment is found, proxy to it
        if (runningDeployment && runningDeployment.port) {
            const user = runningDeployment.userId;

            if (user && user.subscriptionStatus === 'inactive') {
                return res.status(403).send('<h1>403 Forbidden</h1><p>This application has been paused due to a subscription issue or exceeded bandwidth limits. Please check your dashboard.</p>');
            }

            const proxy = createProxyMiddleware({
                target: `http://localhost:${runningDeployment.port}`,
                changeOrigin: true,
                ws: true,
                logLevel: 'warn',
                onError: (err, proxyReq, proxyRes) => {
                    console.error(`[Proxy Error] for ${hostname}:`, err.message);
                    if (proxyRes && !proxyRes.headersSent) {
                        proxyRes.status(502).send('<h1>502 Bad Gateway</h1><p>The application is temporarily unavailable.</p>');
                    }
                }
            });

            return proxy(req, res, next);
        }

        // If no running deployment is found, check if ANY deployment exists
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

        // If a non-running deployment exists, serve offline page
        if (nonRunningDeployment) {
            return res.status(503).sendFile(path.join(__dirname, 'offline.html'));
        }

        // If no deployment found, serve 404
        res.status(404).send(`
            <div style="font-family: sans-serif; text-align: center; padding-top: 50px; color: #333;">
                <h1>404 Not Found</h1>
                <p>The domain <strong>${hostname}</strong> is not configured correctly or no deployment was found.</p>
                <p>Please check your settings in the Zeeploy dashboard.</p>
            </div>
        `);

    } catch (error) {
        console.error('[Proxy] Middleware error:', error);
        if (!res.headersSent) {
            res.status(500).send('<h1>500 Internal Server Error</h1><p>An error occurred in the proxy.</p>');
        }
    }
});


// This middleware will now only serve files for requests to the MAIN_APP_DOMAIN or BASE_DOMAIN
// because the proxy middleware above will handle all other domains.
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
            console.log(`[GitHub Auth] Attempting login for user: ${profile.username}, email: ${email}`);

            const role = ADMIN_GITHUB_IDS.includes(profile.id) ? 'admin' : 'user';

            const encryptedAccessToken = encrypt(accessToken);

            let user = await User.findOne({
                githubId: profile.id
            });
            if (user) {
                console.log(`[GitHub Auth] Found existing user by GitHub ID: ${user.username}`);
                user.username = profile.username;
                user.accessToken = encryptedAccessToken;
                user.role = role;
                if (email) user.email = email;
                await user.save();
                return done(null, user);
            }

            if (email) {
                user = await User.findOne({
                    email: email
                });
                if (user) {
                    console.log(`[GitHub Auth] Found existing user by email: ${user.username}. Linking GitHub account.`);
                    user.githubId = profile.id;
                    user.accessToken = encryptedAccessToken;
                    user.role = role;
                    await user.save();
                    return done(null, user);
                }
            }

            const newUser = await User.create({
                githubId: profile.id,
                username: profile.username,
                email: email,
                accessToken: encryptedAccessToken,
                role
            });
            console.log(`[GitHub Auth] New user created: ${newUser.username}`);

            // FIX: Send a welcome email to the new user if they have an email.
            if (newUser.email) {
                const { subject, html } = EmailTemplates.welcome(newUser.username);
                // Use setImmediate to avoid holding up the authentication flow.
                setImmediate(() => {
                    sendEmail({ to: newUser.email, subject, html }).catch(console.error);
                });
            }

            return done(null, newUser);

        } catch (err) {
            console.error('GitHub auth error:', err);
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
            console.log(`[Google Auth] Attempting login for email: ${email}`);

            if (!email) {
                console.error('[Google Auth] No email found in Google profile.');
                return done(new Error('No email found in your Google profile.'), null);
            }

            let user = await User.findOne({
                googleId: profile.id
            });
            if (user) {
                console.log(`[Google Auth] Found existing user by Google ID: ${user.username}`);
                user.username = profile.displayName;
                user.email = email;
                await user.save();
                return done(null, user);
            }

            user = await User.findOne({
                email: email
            });
            if (user) {
                console.log(`[Google Auth] Found existing user by email: ${user.username}. Linking Google account.`);
                user.googleId = profile.id;
                await user.save();
                return done(null, user);
            }

            const newUser = await User.create({
                googleId: profile.id,
                username: profile.displayName,
                email: email
            });
            console.log(`[Google Auth] New user created: ${newUser.username}`);

            // FIX: Send a welcome email to the new user.
            const { subject, html } = EmailTemplates.welcome(newUser.username);
            // Use setImmediate to avoid holding up the authentication flow.
            setImmediate(() => {
                sendEmail({ to: newUser.email, subject, html }).catch(console.error);
            });
            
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
    if (req.user && req.user.role === 'admin') {
        return next();
    }
    res.status(403).json({
        error: 'Forbidden: Admin access required.'
    });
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
    const {
        pagename
    } = req.params;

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

// --- Auth Routes ---
app.get('/auth/github', passport.authenticate('github', {
    scope: ['repo', 'user:email']
}));

app.get('/auth/github/callback', passport.authenticate('github', {
    successRedirect: '/dashboard',
    failureRedirect: '/'
}));

app.get('/auth/google', passport.authenticate('google', {
    scope: ['profile', 'email']
}));

app.get('/auth/google/callback', passport.authenticate('google', {
    successRedirect: '/dashboard',
    failureRedirect: '/'
}));

// --- API Routes ---

app.post('/api/github-webhook', express.raw({
    type: 'application/json',
    limit: '10mb'
}), async (req, res) => {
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

            const deployments = await Deployment.find({
                repoUrl
            });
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

                const planLimits = PLANS[user.plan];
                const currentAppCount = await Deployment.countDocuments({ userId: user._id });
                if (currentAppCount > planLimits.apps && user.subscriptionStatus === 'inactive') {
                     console.log(`❌ User ${user.username} is over app limit for free plan, skipping auto-deployment`);
                     continue;
                }
                if (user.subscriptionStatus === 'inactive' && user.plan !== 'free') {
                    console.log(`❌ User ${user.username} has inactive subscription, skipping auto-deployment`);
                    continue;
                }

                console.log(`🚀 Starting auto-deployment for ${user.username}/${deployment.repoName}`);

                await Deployment.findByIdAndUpdate(deployment._id, {
                    status: 'deploying'
                });

                setImmediate(() => {
                    triggerDirectExecutionDeployment(
                        user,
                        deployment.repoUrl,
                        deployment.buildCommand,
                        deployment.startCommand,
                        deployment.customDomain
                    ).catch(err => {
                        console.error(`[FATAL] Unhandled error in webhook-triggered deployment for ${repoUrl}:`, err);
                        Deployment.findByIdAndUpdate(deployment._id, {
                            status: 'failed'
                        }).catch(console.error);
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

app.post('/api/nowpayments-webhook', express.raw({
    type: 'application/json'
}), async (req, res) => {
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

        const {
            payment_status,
            invoice_id,
            order_id
        } = body;
        if (payment_status === 'finished') {
            const orderParts = order_id.split('-');
            if (orderParts.length < 4) {
                console.error(`[Webhook] Invalid order_id format: ${order_id}`);
                return res.status(400).send('Invalid order format.');
            }

            const userId = orderParts[1];
            const plan = orderParts[2];

            if (!PLANS[plan]) {
                console.error(`[Webhook] Invalid plan in order_id: ${plan}`);
                return res.status(400).send('Invalid plan in order.');
            }

            const user = await User.findById(userId);
            if (user) {
                user.subscriptionStatus = 'active';
                user.plan = plan;
                user.nowPaymentsInvoiceId = invoice_id;
                user.bandwidthUsed = 0;
                user.bandwidthResetDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
                // NEW: Set the plan expiration date to 30 days from payment.
                user.planExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
                await user.save();
                console.log(`[Webhook] User ${user.username} successfully subscribed to ${plan} plan. Expiry set and bandwidth reset.`);
                await enforcePlanLimits(user._id, true);
            } else {
                console.error(`[Webhook] User not found for ID: ${userId}`);
            }
        }
        res.status(200).send('Webhook processed successfully.');
    } catch (error) {
        console.error('NOWPayments webhook error:', error);
        res.status(500).send('Internal Server Error');
    }
});


app.use(express.json({
    limit: '10mb'
}));
app.use(express.urlencoded({
    extended: true,
    limit: '10mb'
}));

app.post('/api/upload/manual', ensureApiAuthenticated, upload.single('projectZip'), async (req, res) => {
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


    if (!projectName || !req.file) {
        return res.status(400).json({
            error: 'Project name and zip file are required.'
        });
    }
    if (!/^[a-zA-Z0-9-_]+$/.test(projectName)) {
        return res.status(400).json({
            error: 'Invalid project name. Use letters, numbers, hyphens, and underscores only.'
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
            return res.status(403).json({
                error: error.message
            });
        }
        res.status(500).json({
            error: 'Failed to process project upload.'
        });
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
        res.status(500).json({
            error: 'Internal server error'
        });
    }
});

app.post('/api/user/email', ensureApiAuthenticated, async (req, res) => {
    const {
        email
    } = req.body;
    if (!email || !/\S+@\S+\.\S+/.test(email)) {
        return res.status(400).json({
            error: 'Invalid email format.'
        });
    }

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
        console.error('Error saving email:', error);
        res.status(500).json({
            error: 'Failed to save email.'
        });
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
    const {
        plan
    } = req.body;

    if (!plan || !PLANS[plan] || PLANS[plan].price === 0) {
        return res.status(400).json({
            error: 'Invalid plan selected for payment.'
        });
    }

    const selectedPlan = PLANS[plan];

    try {
        const orderId = `sub-${req.user.id}-${plan}-${Date.now()}`;
        const ipnCallbackUrl = `https://${req.get('host')}/api/nowpayments-webhook`;
        const successUrl = `https://${req.get('host')}/confirmation`;

        const invoiceData = {
            price_amount: selectedPlan.price,
            price_currency: 'usd',
            order_id: orderId,
            ipn_callback_url: ipnCallbackUrl,
            success_url: successUrl,
        };

        const response = await axios.post(`${NOWPAYMENTS_API_URL}/invoice`, invoiceData, {
            headers: {
                'x-api-key': NOWPAYMENTS_API_KEY
            },
            timeout: 10000
        });

        if (response.data && response.data.id) {
            await User.findByIdAndUpdate(req.user.id, {
                nowPaymentsInvoiceId: response.data.id
            });
            res.json({
                invoiceUrl: response.data.invoice_url
            });
        } else {
            throw new Error('Invalid response from NOWPayments API');
        }
    } catch (error) {
        console.error('Create invoice error:', error.message);
        res.status(500).json({
            error: 'Failed to create payment invoice.'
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
        res.status(500).json({
            error: 'Failed to get webhook configuration'
        });
    }
});


app.get('/api/deployments/:repoName/status', ensureApiAuthenticated, async (req, res) => {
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
        res.status(500).json({
            error: 'Failed to fetch deployments'
        });
    }
});

app.get('/api/repos', ensureApiAuthenticated, async (req, res) => {
    try {
        const decryptedToken = decrypt(req.user.accessToken);
        if (!decryptedToken) {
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
        console.error('GitHub repo fetch error:', error.message);
        res.status(500).json({
            error: 'Failed to fetch repositories from GitHub.'
        });
    }
});

app.post('/api/deploy', ensureApiAuthenticated, async (req, res) => {
    const {
        repoUrl,
        buildCommand,
        startCommand,
        customDomain
    } = req.body;

    console.log(`[${new Date().toISOString()}] Received deployment request for: ${repoUrl}`);

    if (!repoUrl) {
        return res.status(400).json({
            error: 'Repository URL is required.'
        });
    }

    const user = await User.findById(req.user.id);
    const isNewDeployment = !(await Deployment.findOne({
        repoUrl: repoUrl,
        userId: user._id
    }));

    if (isNewDeployment) {
        const planLimits = PLANS[user.plan];
        const currentAppCount = await Deployment.countDocuments({
            userId: user._id
        });
        if (currentAppCount >= planLimits.apps) {
            return res.status(403).json({
                error: `You have reached the limit of ${planLimits.apps} app(s) for the '${user.plan}' plan. Please upgrade your plan to deploy more projects.`
            });
        }
    }


    if (customDomain && !/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(customDomain.trim())) {
        return res.status(400).json({
            error: 'Invalid custom domain format.'
        });
    }

    const repoName = repoUrl.startsWith('manual:') ?
        repoUrl.split(':')[2] :
        repoUrl.split('/').pop().replace('.git', '');


    res.status(202).json({
        message: 'Deployment process started.',
        repoName: repoName
    });

    const userSpecificRoom = `${req.user.id}-${repoName}`;
    io.to(userSpecificRoom).emit('log', {
        log: 'Deployment request received. Starting process...',
        timestamp: Date.now()
    });

    triggerDirectExecutionDeployment(user, repoUrl, buildCommand, startCommand, customDomain)
        .catch(err => {
            console.error(`[FATAL] Unhandled error in deployment trigger for ${repoUrl}:`, err);
            io.to(userSpecificRoom).emit('deployment-failed', {
                log: `Fatal error: ${err.message}`,
                error: err.message
            });
        });
});

function generateDockerfileContent(language, buildCommand, startCommand, envVars, repoName) {
    const envLines = envVars.map(v => `ENV ${v.key}="${v.value}"`).join('\n');

    switch (language) {
        case 'nodejs':
            return `
FROM node:20-alpine
RUN apk add --no-cache build-base g++ python3 python3-dev py3-pip git && \\
    apk add --no-cache cairo-dev jpeg-dev pango-dev giflib-dev
WORKDIR /app
COPY package*.json ./
RUN ${buildCommand}
COPY . .
ENV PORT=8080
${envLines}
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
ENV PORT=8080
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
ENV PORT=8080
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
ENV PORT=8080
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
ENV PORT=8080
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
ENV PORT=8080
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
# Apache runs on port 80 by default in the container. No CMD needed.
`;

        case 'static':
            return `
FROM node:20-alpine
WORKDIR /app
COPY . .
RUN npm install -g serve
ENV PORT=8080
${envLines}
CMD ["serve", "-s", ".", "-l", "8080"]
`;

        default:
            return `
FROM node:20-alpine
RUN apk add --no-cache build-base g++ cairo-dev jpeg-dev pango-dev giflib-dev python3 python3-dev py3-pip make git
WORKDIR /app
COPY . .
${buildCommand ? `RUN ${buildCommand}` : ''}
ENV PORT=8080
${envLines}
CMD ["/bin/sh", "-c", "${startCommand}"]
`;
    }
}


async function triggerDirectExecutionDeployment(user, repoUrl, buildCommand, startCommand, customDomain, sendSuccessEmail = true) {
    const isManualUpload = repoUrl.startsWith('manual:');
    const repoName = isManualUpload ? repoUrl.split(':')[2] : repoUrl.split('/').pop().replace('.git', '');

    const userLogDir = path.join(LOGS_DIR, user.id.toString());
    if (!fs.existsSync(userLogDir)) fs.mkdirSync(userLogDir, {
        recursive: true
    });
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
    let containerId = null;
    const newPort = generateRandomPort();
    const imageName = `zeeploy-app-${user.id}-${repoName}`.toLowerCase();
    const containerName = imageName;

    const deploymentAttemptId = Date.now();

    const cloneRepo = async () => {
        const decryptedToken = decrypt(user.accessToken);
        if (!decryptedToken) {
            appendToLog('FATAL ERROR: Could not decrypt access token. The user may need to re-authenticate with GitHub.');
            throw new Error('Failed to decrypt GitHub access token for cloning.');
        }

        const authenticatedUrl = repoUrl.replace('https://', `https://${decryptedToken}@`);
        appendToLog(`Cloning repository from: ${repoUrl}...`);

        await fs.promises.mkdir(path.dirname(projectRoot), {
            recursive: true
        });
        await execPromise(`git clone --depth 1 ${authenticatedUrl} "${projectRoot}"`);
        appendToLog('Repository cloned successfully.');
    };

    try {
        appendToLog(`--- NEW DEPLOYMENT: ${new Date().toISOString()} ---`);

        const oldDeployment = activeDeployments[repoUrl];
        if (oldDeployment) {
            if (oldDeployment.logStreamProcess) {
                oldDeployment.logStreamProcess.kill('SIGTERM');
                appendToLog('Stopped previous log stream.');
            }
            if (oldDeployment.port) {
                releasePort(oldDeployment.port);
                appendToLog(`Released old port from registry: ${oldDeployment.port}`);
            }
        }

        try {
            appendToLog(`Ensuring no old container named '${containerName}' exists...`);
            await execPromise(`docker rm -f ${containerName}`);
            appendToLog(`Cleanup successful. Any pre-existing container was removed.`);
        } catch (err) {
            appendToLog(`No old container found. Ready to proceed.`);
        }

        appendToLog(`Starting deployment for ${repoName} on port ${newPort}...`);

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

            if (customDomain && customDomain.trim() !== '') {
                if(user.plan === 'free'){
                    throw new Error("Custom domains require a paid plan.");
                }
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
                status: 'deploying',
                port: newPort,
                source: 'github'
            };

            if (customDomain && customDomain.trim() !== '' && user.plan !== 'free') newDeploymentData.customDomain = customDomain.trim();

            deployment = await Deployment.create(newDeploymentData);
            appendToLog(`Deployment record created with subdomain: ${subdomain}`);
        } else {
            appendToLog('Updating existing deployment record...');

            if (customDomain && customDomain.trim() !== '') {
                 if(user.plan === 'free'){
                    throw new Error("Custom domains require a paid plan.");
                }
                const existingDomainDeployment = await Deployment.findOne({
                    customDomain: customDomain.trim(),
                    _id: {
                        $ne: deployment._id
                    }
                });
                if (existingDomainDeployment) throw new Error(`Custom domain '${customDomain.trim()}' is already in use.`);
            }

            deployment.buildCommand = buildCommand || deployment.buildCommand;
            deployment.startCommand = startCommand || deployment.startCommand;
            deployment.status = 'deploying';
            deployment.port = newPort;

            if (customDomain !== undefined) {
                 if(user.plan !== 'free'){
                    deployment.customDomain = (customDomain && customDomain.trim() !== '') ? customDomain.trim() : undefined;
                 } else {
                    deployment.customDomain = undefined;
                 }
            }

            await deployment.save();
            appendToLog('Deployment record updated.');
        }

        const planLimits = PLANS[user.plan];
        appendToLog(`Deploying under '${user.plan}' plan limits (CPU: ${planLimits.cpu}, RAM: ${planLimits.ram}).`);


        const envVars = await EnvironmentVariable.find({
            deploymentId: deployment._id
        });
        appendToLog(`Found ${envVars.length} environment variables.`);

        if (!isManualUpload) {
            const projectExists = fs.existsSync(projectRoot);
            if (projectExists) {
                appendToLog('Project directory exists. Pulling latest changes...');
                try {
                    await execPromise('git stash', {
                        cwd: projectRoot
                    });
                    await execPromise('git pull', {
                        cwd: projectRoot
                    });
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
                appendToLog('Project directory not found. Cloning repository...');
                await cloneRepo();
            }
        }

        const detectedLanguage = await detectLanguage(projectRoot);
        deployment.language = detectedLanguage;
        appendToLog(`Detected language: ${detectedLanguage}`);

        let finalStartCommand = startCommand;
        let finalBuildCommand = buildCommand;
        let isStatic = false;

        if (detectedLanguage === 'nodejs') {
            finalBuildCommand = buildCommand || 'npm install';
            finalStartCommand = startCommand || 'npm start';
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
            finalStartCommand = startCommand || 'bundle exec rackup -p 8080';
        } else if (detectedLanguage === 'rust') {
            finalBuildCommand = buildCommand || 'cargo build --release';
            finalStartCommand = startCommand || `./target/release/${repoName}`;
        } else if (detectedLanguage === 'java') {
            finalBuildCommand = buildCommand || 'mvn package -DskipTests';
            finalStartCommand = startCommand || `java -jar app.jar`;
        } else if (detectedLanguage === 'static') {
            isStatic = true;
            finalBuildCommand = buildCommand || '';
            finalStartCommand = startCommand || `serve -s . -l 8080`;
        } else if (!finalStartCommand) {
            throw new Error("Could not determine a start command. Please provide one.");
        }

        deployment.isStatic = isStatic;
        await deployment.save();

        const dockerfileContent = generateDockerfileContent(
            detectedLanguage,
            finalBuildCommand,
            finalStartCommand,
            envVars,
            repoName
        );
        fs.writeFileSync(path.join(projectRoot, 'Dockerfile'), dockerfileContent);
        appendToLog('Generated optimized Dockerfile for a wide range of languages.');

        appendToLog(`Building Docker image: ${imageName}...`);
        await execPromise(`docker build -t ${imageName} .`, {
            cwd: projectRoot
        });
        appendToLog('Docker image built successfully.');

        appendToLog(`Starting container ${containerName}...`);
        const dockerRunCommand = `docker run -d --name ${containerName} --memory="${planLimits.ram}" --cpus="${planLimits.cpu}" -p ${newPort}:8080 ${imageName}`;
        const {
            stdout: containerIdStdout
        } = await execPromise(dockerRunCommand);
        containerId = containerIdStdout.trim();

        if (!containerId) throw new Error('Failed to start Docker container.');

        appendToLog(`Container started with ID: ${containerId}`);

        const logStreamProcess = spawn('docker', ['logs', '-f', containerName]);
        logStreamProcess.stdout.on('data', (data) => appendToLog(data.toString()));
        logStreamProcess.stderr.on('data', (data) => appendToLog(data.toString()));

        activeDeployments[repoUrl] = {
            ...activeDeployments[repoUrl],
            containerId,
            containerName,
            logStreamProcess
        };

        appendToLog('Performing health check...');
        await new Promise(resolve => setTimeout(resolve, 15000));

        const isHealthy = await new Promise((resolve) => {
            const socket = new net.Socket();
            const onError = () => {
                socket.destroy();
                resolve(false);
            };
            socket.setTimeout(4000);
            socket.once('error', onError);
            socket.once('timeout', onError);
            socket.connect(newPort, '127.0.0.1', () => {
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
                containerLogs = await execPromise(`docker logs ${containerName}`);
            } catch (logErr) {
                console.error(`Failed to retrieve logs for container ${containerName}:`, logErr.message);
                appendToLog(`Warning: Could not retrieve logs for the failed container.`);
            }

            appendToLog("--- CONTAINER LOGS ---");
            appendToLog(containerLogs.stderr || containerLogs.stdout);
            appendToLog("--- END CONTAINER LOGS ---");
            throw new Error(`Application failed health check. Review logs for errors.`);
        }

        appendToLog('✅ Health check passed!');

        deployment.status = 'running';
        await deployment.save();
        activeDeployments[repoUrl].status = 'running';

        const finalUrl = deployment.customDomain ?
            `https://${deployment.customDomain}` :
            `https://${deployment.subdomain}.${BASE_DOMAIN}`;

        const successLog = `🚀 Deployment successful! Your app is now live at: ${finalUrl}`;
        appendToLog(successLog);

        io.to(`${user.id}-${repoName}`).emit('deployment-success', {
            log: successLog,
            deployment: { ...deployment.toObject(),
                subdomainUrl: finalUrl
            }
        });

        // FIX: Send a success email to the user if their email exists and this isn't a startup redeploy.
        if (sendSuccessEmail && user.email) {
            const { subject, html } = EmailTemplates.deploymentSuccess(user.username, repoName, finalUrl);
            // Use setImmediate to send the email in the background without blocking.
            setImmediate(() => {
                sendEmail({ to: user.email, subject, html }).catch(console.error);
            });
        }

    } catch (error) {
        appendToLog(`❌ DEPLOYMENT FAILED: ${error.message}`);
        console.error(`[DEPLOYMENT ERROR] ${repoUrl}:`, error);

        const currentDeployment = activeDeployments[repoUrl];
        if (currentDeployment && currentDeployment.logStreamProcess) {
            currentDeployment.logStreamProcess.kill('SIGTERM');
        }

        if (containerName) {
            try {
                await execPromise(`docker rm -f ${containerName}`);
                appendToLog('Stopped and removed failed container.');
                cleanupContainerBandwidthHistory(containerId); // ADD THIS LINE
            } catch (e) {
                appendToLog('Cleanup: Could not remove failed container.');
            }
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
            error: error.message
        });
    }
}


app.post('/api/deployments/:repoName/domain', ensureApiAuthenticated, ensurePaidSubscription, ensureEmailProvided, async (req, res) => {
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

        const previewUrl = `${deployment.subdomain}.${BASE_DOMAIN}`;

        if (customDomain && customDomain.trim() !== '') {
            const trimmedDomain = customDomain.trim();
            if (!/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmedDomain)) {
                return res.status(400).json({
                    error: 'Invalid domain format provided.'
                });
            }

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

            try {
                const cnameRecords = await dnsPromises.resolveCname(trimmedDomain);
                const isValid = cnameRecords.includes(previewUrl);

                if (!isValid) {
                    return res.status(400).json({
                        error: `CNAME record for ${trimmedDomain} must point to ${previewUrl}.`
                    });
                }
            } catch (error) {
                return res.status(400).json({
                    error: `Could not verify CNAME record for ${trimmedDomain}. This can happen due to DNS propagation delays. Please ensure the record is set up correctly and try again in a few minutes.`
                });
            }

            const oldDomain = deployment.customDomain;
            deployment.customDomain = trimmedDomain;
            await deployment.save();

            if (trimmedDomain !== oldDomain && req.user.email) {
                // FIX: Correctly call the now-existing email template function.
                const {
                    subject,
                    html
                } = EmailTemplates.domainConnected(req.user.username, deployment.repoName, trimmedDomain);
                await sendEmail({
                    to: req.user.email,
                    subject,
                    html
                });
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
        res.status(500).json({
            error: 'Failed to set custom domain.'
        });
    }
});


app.delete('/api/deployments/:repoName', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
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
                console.log(`Starting background cleanup for project: ${repoName}`);

                const active = activeDeployments[deployment.repoUrl];
                if (active) {
                    if (active.logStreamProcess) {
                        active.logStreamProcess.kill('SIGTERM');
                        console.log(`Stopped log stream for ${repoName}`);
                    }
                    if (active.containerName) {
                        try {
                            await execPromise(`docker stop ${active.containerName}`);
                            console.log(`Stopped container for ${repoName}`);
                        } catch (err) {
                            console.warn(`Could not stop container for ${repoName}: ${err.message}`);
                        }
                    }
                    if (active.containerId) {
                        cleanupContainerBandwidthHistory(active.containerId); // ADD THIS
                    }
                    if (active.port) releasePort(active.port);
                    delete activeDeployments[deployment.repoUrl];
                }

                const cloneDir = getSafePath(req.user.id, repoName);
                const logFilePath = path.join(LOGS_DIR, req.user.id.toString(), `${repoName}.log`);

                fs.promises.rm(cloneDir, {
                        recursive: true,
                        force: true
                    })
                    .then(() => console.log(`Deleted project directory: ${cloneDir}`))
                    .catch(err => console.warn(`Failed to remove clone directory ${cloneDir}:`, err));

                if (fs.existsSync(logFilePath)) {
                    fs.promises.unlink(logFilePath)
                        .then(() => console.log(`Deleted log file: ${logFilePath}`))
                        .catch(err => console.warn(`Failed to remove log file ${logFilePath}:`, err));
                }

                await EnvironmentVariable.deleteMany({
                    deploymentId: deployment._id
                });
                await Deployment.findByIdAndDelete(deployment._id);
                console.log(`Successfully cleaned up database records for project: ${repoName}`);

            } catch (cleanupError) {
                console.error(`[FATAL] Error during background cleanup for ${repoName}:`, cleanupError);
            }
        });

    } catch (error) {
        if (error.message.includes('Access denied')) {
            return res.status(403).json({
                error: error.message
            });
        }
        res.status(500).json({
            error: 'Failed to initiate deployment deletion.'
        });
    }
});

app.get('/api/check-domain-status/:domain', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
    const {
        domain
    } = req.params;
    try {
        const cnameRecords = await dnsPromises.resolveCname(domain);

        let overallStatus = 'dns_pending';
        if (cnameRecords.some(cname => cname.includes(BASE_DOMAIN))) {
            overallStatus = 'live';
        }

        res.json({
            overall: overallStatus
        });

    } catch (error) {
        if (['ENOTFOUND', 'ENODATA', 'NODATA'].includes(error.code)) {
            const deployment = await Deployment.findOne({
                customDomain: domain,
                userId: req.user._id
            });
            if (deployment) {
                res.json({
                    overall: 'dns_pending'
                });
            } else {
                res.json({
                    overall: 'not_configured'
                });
            }
        } else {
            res.status(500).json({
                overall: 'error'
            });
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
        io.to(userSpecificRoom).emit('log', {
            log: plainMessage,
            timestamp: Date.now()
        });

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
app.get('/api/vars/:repoName', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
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
            value: '••••••••'
        })));
    } catch (error) {
        res.status(500).json({
            error: 'Failed to get environment variables'
        });
    }
});

app.post('/api/vars/:repoName', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        // FIX: Get repoUrl from the request body
        const {
            key,
            value,
            repoUrl
        } = req.body;
        const {
            repoName
        } = req.params;

        if (!key || !value) {
            return res.status(400).json({
                error: 'Key and value are required'
            });
        }
        if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
            return res.status(400).json({
                error: 'Invalid environment variable key.'
            });
        }

        // FIX: Find the deployment
        let deployment = await Deployment.findOne({
            repoName,
            userId: req.user._id
        });
        
        // FIX: If deployment doesn't exist, create it.
        // This handles adding vars *before* the first deploy.
        if (!deployment) {
            if (!repoUrl) {
                return res.status(400).json({ error: 'repoUrl is required for new deployments.' });
            }

            // Check app limits before creating a new deployment record
            const user = await User.findById(req.user.id);
            const planLimits = PLANS[user.plan];
            const currentAppCount = await Deployment.countDocuments({ userId: user._id });
            if (currentAppCount >= planLimits.apps) {
                    return res.status(403).json({
                    error: `You have reached the limit of ${planLimits.apps} app(s) for the '${user.plan}' plan.`
                });
            }

            console.log(`[EnvVar] Deployment ${repoName} not found. Creating new record...`);
            const subdomain = await generateUniqueSubdomain(repoName);
            deployment = await Deployment.create({
                userId: req.user._id,
                repoUrl: repoUrl, // Use the repoUrl from the body
                repoName: repoName,
                subdomain: subdomain,
                status: 'paused', // Start as paused, deploy will activate it
                source: repoUrl.startsWith('manual:') ? 'manual' : 'github'
            });
            console.log(`[EnvVar] Created new deployment record ${deployment._id} for ${repoName}`);
        }

        // Now save the variable with the (either found or new) deploymentId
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
        console.error('Failed to save env var:', error);
        res.status(500).json({
            error: 'Failed to save environment variable'
        });
    }
});

// *** NEW: ADDED DELETE ROUTE FOR ENV VARS ***
app.delete('/api/vars/:repoName', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { key } = req.body;
        const { repoName } = req.params;

        if (!key) {
            return res.status(400).json({ error: 'Key is required' });
        }

        const deployment = await Deployment.findOne({
            repoName: repoName,
            userId: req.user._id
        });

        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found' });
        }

        const result = await EnvironmentVariable.findOneAndDelete({
            deploymentId: deployment._id,
            key: key
        });

        if (!result) {
            return res.status(404).json({ error: 'Environment variable not found' });
        }

        res.status(200).json({ message: 'Variable deleted successfully.' });

    } catch (error) {
        console.error('Failed to delete env var:', error);
        res.status(500).json({ error: 'Failed to delete environment variable' });
    }
});
// *** END OF NEW ROUTE ***


// --- Support Ticket API Routes ---

app.post('/api/tickets', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
    const {
        subject,
        message
    } = req.body;
    if (!subject || !message) {
        return res.status(400).json({
            error: 'Subject and message are required.'
        });
    }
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

        // Find all admin users to notify them
        const admins = await User.find({
            role: 'admin'
        });
        const adminEmails = admins.map(admin => admin.email).filter(Boolean); // Get emails and filter out any null/undefined

        if (adminEmails.length > 0) {
            const {
                subject: emailSubject,
                html
            } = EmailTemplates.newTicketAdminNotification(req.user.username, ticket.subject, ticket._id.toString().slice(-6));
            // Send email to all admins
            await sendEmail({
                to: adminEmails.join(','),
                subject: emailSubject,
                html
            });
        }

        res.status(201).json(ticket);
    } catch (error) {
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
        res.status(500).json({
            error: 'Failed to retrieve tickets.'
        });
    }
});

app.get('/api/tickets/:id', ensureApiAuthenticated, async (req, res) => {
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
        res.status(500).json({
            error: 'Failed to retrieve ticket.'
        });
    }
});

app.post('/api/tickets/:id/reply', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const {
            message
        } = req.body;
        if (!message) {
            return res.status(400).json({
                error: 'Reply message cannot be empty.'
            });
        }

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

        // FIX: The check for prior admin replies was flawed. 
        // It must happen *before* the new reply is added to the array.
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

        // Now the condition `!hasPriorAdminReply` will correctly trigger on the first admin reply.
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
        res.status(500).json({
            error: 'Failed to add reply.'
        });
    }
});

app.put('/api/tickets/:id/status', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const {
            status
        } = req.body;
        if (!['open', 'in-progress', 'closed'].includes(status)) {
            return res.status(400).json({
                error: 'Invalid status.'
            });
        }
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
        res.status(500).json({
            error: 'Failed to update ticket status.'
        });
    }
});

// --- Admin Analytics Route ---
app.get('/api/admin/stats', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const totalUsers = await User.countDocuments();
        const userStats = await User.aggregate([{
            $group: {
                _id: '$subscriptionStatus',
                count: {
                    $sum: 1
                }
            }
        }]);

        const totalDeployments = await Deployment.countDocuments();
        const deploymentStats = await Deployment.aggregate([{
            $group: {
                _id: '$status',
                count: {
                    $sum: 1
                }
            }
        }]);

        const openTickets = await Ticket.countDocuments({
            status: {
                $in: ['open', 'in-progress']
            }
        });

        const recentDeployments = await Deployment.find()
            .sort({
                createdAt: -1
            })
            .limit(5)
            .populate('userId', 'username');

        const activeProcesses = Object.keys(activeDeployments).length;

        res.json({
            totalUsers,
            usersByStatus: userStats.reduce((acc, stat) => {
                acc[stat._id] = stat.count;
                return acc;
            }, {}),
            totalDeployments,
            deploymentsByStatus: deploymentStats.reduce((acc, stat) => {
                acc[stat._id] = stat.count;
                return acc;
            }, {}),
            openTickets,
            activeProcesses,
            recentDeployments,
        });

    } catch (error) {
        console.error('Admin stats error:', error);
        res.status(500).json({
            error: 'Failed to retrieve platform statistics.'
        });
    }
});


// NEW: Helper function to enforce plan limits by pausing/resuming apps
async function enforcePlanLimits(userId, shouldResume = false) {
    const user = await User.findById(userId);
    if (!user) return;

    const planLimits = PLANS[user.plan];
    const userDeployments = await Deployment.find({ userId: user._id }).sort({ createdAt: -1 });
    
    // Pause excess deployments if user is over the app limit for their plan
    if (userDeployments.length > planLimits.apps) {
        console.log(`[Limits] User ${user.username} is over the app limit for the '${user.plan}' plan. Pausing excess apps.`);
        const deploymentsToPause = userDeployments.slice(planLimits.apps);
        for (const deployment of deploymentsToPause) {
            if (deployment.status === 'running') {
                const active = activeDeployments[deployment.repoUrl];
                if (active && active.containerName) {
                    try {
                        await execPromise(`docker stop ${active.containerName}`);
                        if (active.port) releasePort(active.port);
                        delete activeDeployments[deployment.repoUrl];
                        deployment.status = 'paused';
                        await deployment.save();
                        console.log(`[Limits] Paused excess deployment: ${deployment.repoName}`);
                    } catch(err) {
                        console.error(`[Limits] Failed to stop container for app limit enforcement: ${deployment.repoName}`);
                    }
                }
            }
        }
    } 
    // Resume paused deployments if the user upgraded and is now under the app limit
    else if (shouldResume && userDeployments.length <= planLimits.apps) {
        console.log(`[Limits] User ${user.username} is under the app limit for the '${user.plan}' plan. Resuming paused apps.`);
        const deploymentsToResume = userDeployments.filter(d => d.status === 'paused').slice(0, planLimits.apps);
        for (const deployment of deploymentsToResume) {
             console.log(`[Limits] Attempting to resume deployment: ${deployment.repoName}`);
             triggerDirectExecutionDeployment(
                user,
                deployment.repoUrl,
                deployment.buildCommand,
                deployment.startCommand,
                deployment.customDomain,
                false
            ).catch(err => console.error(`[Limits] Failed to resume ${deployment.repoName}: ${err.message}`));
        }
    }
}


// NEW: A separate background job to handle the expiration of paid plans.
async function checkExpiredSubscriptions() {
    console.log('[Subscription] Checking for expired paid plans...');
    const now = new Date();
    try {
        // Find users with a paid plan whose expiration date is in the past.
        const expiredUsers = await User.find({
            plan: { $ne: 'free' }, // Exclude free plan users
            planExpiresAt: { $lte: now }
        });

        if (expiredUsers.length > 0) {
            console.log(`[Subscription] Found ${expiredUsers.length} user(s) with expired plans.`);
            for (const user of expiredUsers) {
                console.log(`[Subscription] Downgrading user ${user.username} to the free plan.`);
                
                // Downgrade the user to the free plan
                user.plan = 'free';
                user.planExpiresAt = undefined; // Clear the expiration date
                user.subscriptionStatus = 'active'; // The free plan is active by default
                
                // Reset their bandwidth for the new free cycle
                user.bandwidthUsed = 0;
                user.bandwidthResetDate = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
                
                await user.save();
                
                // Re-check and enforce the limits of the new (free) plan.
                // This will pause any apps that exceed the free tier's app limit.
                await enforcePlanLimits(user._id, false);
            }
        } else {
            console.log('[Subscription] No expired plans found.');
        }
    } catch (error) {
        console.error('Error in subscription expiration check job:', error);
    }
}


async function checkBandwidthUsage() {
    console.log('Checking user bandwidth usage...');
    const now = new Date();
    try {
        const usersToReset = await User.find({
            bandwidthResetDate: {
                $lte: now
            }
        });
        for (const user of usersToReset) {
            console.log(`Resetting bandwidth for ${user.username}`);
            user.bandwidthUsed = 0;
            user.bandwidthResetDate = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
            user.subscriptionStatus = 'active';
            await user.save();
            await enforcePlanLimits(user._id, true);
        }

        const activeUsers = await User.find({
            subscriptionStatus: 'active'
        });
        for (const user of activeUsers) {
            const plan = PLANS[user.plan];
            if (plan.bandwidthGB === Infinity) continue;

            const limitInBytes = plan.bandwidthGB * 1024 * 1024 * 1024;
            if (user.bandwidthUsed > limitInBytes) {
                console.log(`User ${user.username} exceeded bandwidth limit. Pausing account.`);
                user.subscriptionStatus = 'inactive';
                await user.save();
                
                const userDeployments = await Deployment.find({ userId: user._id, status: 'running' });
                for (const deployment of userDeployments) {
                    const active = activeDeployments[deployment.repoUrl];
                    if (active && active.containerName) {
                        try {
                            cleanupContainerBandwidthHistory(active.containerId);
                            await execPromise(`docker stop ${active.containerName}`);
                            if (active.port) releasePort(active.port);
                            delete activeDeployments[deployment.repoUrl];
                            deployment.status = 'paused';
                            await deployment.save();
                        } catch(err) {
                            console.error(`Failed to stop container for bandwidth limit: ${deployment.repoName}`);
                        }
                    }
                }
            }
        }
    } catch (error) {
        console.error('Error in bandwidth check job:', error);
    }
}


async function redeployOnStartup() {
    console.log('Checking for deployments to restart...');
    try {
        const deploymentsToRestart = await Deployment.find({
            status: 'running'
        });
        console.log(`Found ${deploymentsToRestart.length} deployments to restart sequentially.`);

        for (const deployment of deploymentsToRestart) {
            console.log(`Restarting deployment: ${deployment.repoName}`);
            try {
                const user = await User.findById(deployment.userId);

                if (!user) {
                    console.log(`User for deployment ${deployment.repoName} not found, pausing.`);
                    await Deployment.findByIdAndUpdate(deployment._id, {
                        status: 'paused'
                    });
                    continue;
                }

                if (user.subscriptionStatus === 'inactive') {
                    console.log(`User ${user.username} has an inactive subscription, pausing deployment ${deployment.repoName}.`);
                    await Deployment.findByIdAndUpdate(deployment._id, {
                        status: 'paused'
                    });
                    continue;
                }

                await triggerDirectExecutionDeployment(
                    user,
                    deployment.repoUrl,
                    deployment.buildCommand,
                    deployment.startCommand,
                    deployment.customDomain,
                    false
                );

                console.log(`Finished restarting ${deployment.repoName}. Waiting before next.`);
                await new Promise(resolve => setTimeout(resolve, 5000));

            } catch (restartError) {
                console.error(`Error restarting deployment ${deployment.repoName}:`, restartError);
                await Deployment.findByIdAndUpdate(deployment._id, {
                    status: 'failed'
                });
            }
        }
        console.log('Finished startup redeployment process.');

    } catch (error) {
        console.error('Error during startup redeployment:', error);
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
        res.status(500).json({
            error: 'Failed to fetch debug info'
        });
    }
});

// =====================================================
// Add a debug endpoint to check bandwidth stats
// =====================================================

app.get('/api/bandwidth-stats', ensureApiAuthenticated, async (req, res) => {
    try {
        const user = await User.findById(req.user._id);
        const deployments = await Deployment.find({ userId: req.user._id });
        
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
        
        const plan = PLANS[user.plan];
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
        res.status(500).json({ error: 'Failed to get bandwidth stats' });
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
        res.status(500).json({
            error: 'Internal server error'
        });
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
    
    // FIX: Removed reference to non-existent variable.
    Object.values(activeDeployments).forEach(dep => {
        if (dep.logStreamProcess) {
            dep.logStreamProcess.kill('SIGTERM');
        }
        if (dep.containerName) {
            try {
                exec(`docker stop ${dep.containerName}`);
            } catch (e) {
                console.error('Error stopping container during cleanup:', e);
            }
        }
    });

    await mongoose.connection.close();
    process.exit(0);
};

process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);

async function runDataMigration() {
    console.log('Running one-time data migration for user schema...');
    try {
        const result = await User.updateMany(
            {},
            [
                {
                    $set: {
                        plan: { $ifNull: ["$plan", "free"] },
                        subscriptionStatus: {
                            $cond: {
                                if: { $eq: ["$subscriptionStatus", "trial"] },
                                then: "active",
                                else: { $ifNull: ["$subscriptionStatus", "active"] }
                            }
                        },
                        bandwidthUsed: { $ifNull: ["$bandwidthUsed", 0] },
                        bandwidthResetDate: { $ifNull: ["$bandwidthResetDate", new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)] },
                    }
                },
                {
                    $unset: "trialEnds"
                }
            ]
        );
        console.log(`Data migration completed. Matched: ${result.matchedCount}, Modified: ${result.modifiedCount}.`);
        console.log("IMPORTANT: You can now remove the 'runDataMigration()' call from your startup code if you wish.");
    } catch (error) {
        console.error('Data migration failed:', error);
    }
}

async function startServer() {
    try {
        console.log('Connecting to MongoDB...');
        await mongoose.connect(MONGODB_URI, {
            connectTimeoutMS: 30000,
            socketTimeoutMS: 45000,
            serverSelectionTimeoutMS: 45000,
        });
        console.log('MongoDB connected successfully.');

        await runDataMigration();

        transporter.verify(function(error, success) {
            if (error) {
                console.error("SMTP Connection Error:", error);
            } else {
                console.log("📧 SMTP Server is ready to take our messages");
            }
        });

        // MODIFIED: Replaced old bandwidth check with new Docker-based tracker.
        setInterval(trackAllContainerBandwidth, 30 * 1000); // Schedule bandwidth tracking
        setInterval(checkBandwidthUsage, 1000 * 60 * 60); // Keep hourly check for resets and enforcement
        // NEW: Add a separate hourly check for plan expirations.
        setInterval(checkExpiredSubscriptions, 1000 * 60 * 60);
        
        // Run checks on startup
        setTimeout(() => {
            console.log('[System] Starting initial background checks...');
            trackAllContainerBandwidth();
            checkBandwidthUsage();
            checkExpiredSubscriptions();
        }, 5000);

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
