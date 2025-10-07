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
const net = require('net'); // For TCP-based health checks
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

// --- Admin Configuration ---
const ADMIN_GITHUB_IDS = ['113408314'];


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


// --- Nodemailer Transport ---
const transporter = nodemailer.createTransport({
    host: "REDACTED",
    port: 465,
    secure: true,
    auth: {
        user: "REDACTED",
        pass: "REDACTED",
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
    deploymentSuccess: (username, repoName, url) => ({
        subject: `🚀 Deployment Successful: ${repoName}`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 20px auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
                <div style="background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px;">Deployment Successful!</h1>
                </div>
                <div style="padding: 25px;">
                    <h2 style="color: #8B5CF6;">Congratulations, ${username}!</h2>
                    <p>Your project, <strong>${repoName}</strong>, has been successfully deployed and is now live.</p>
                    <p>You can access your application at the following URL:</p>
                    <a href="${url}" style="display: inline-block; padding: 12px 20px; margin-top: 10px; background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; text-decoration: none; border-radius: 5px; font-weight: bold;">View Your Live Site</a>
                    <p style="margin-top: 20px; font-size: 0.9em; color: #777;">You can manage your deployment settings and view logs from your dashboard.</p>
                </div>
                <div style="background-color: #f7f7f7; padding: 15px; text-align: center; font-size: 0.8em; color: #aaa;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    deploymentFailed: (username, repoName, logUrl) => ({
        subject: `❌ Deployment Failed: ${repoName}`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 20px auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
                <div style="background-color: #EF4444; color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px;">Deployment Failed</h1>
                </div>
                <div style="padding: 25px;">
                    <h2 style="color: #EF4444;">Hi ${username},</h2>
                    <p>We're sorry, but the deployment for your project, <strong>${repoName}</strong>, encountered an error and could not be completed.</p>
                    <p>Please review the deployment logs to diagnose the issue. Our team is here to help if you get stuck.</p>
                    <a href="${logUrl}" style="display: inline-block; padding: 12px 20px; margin-top: 10px; background-color: #EF4444; color: white; text-decoration: none; border-radius: 5px; font-weight: bold;">View Deployment Logs</a>
                    <p style="margin-top: 20px; font-size: 0.9em; color: #777;">Common issues include missing dependencies, incorrect build commands, or application startup errors.</p>
                </div>
                <div style="background-color: #f7f7f7; padding: 15px; text-align: center; font-size: 0.8em; color: #aaa;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    domainConnected: (username, repoName, customDomain) => ({
        subject: `✅ Domain Connected: ${customDomain}`,
        html: `
             <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 20px auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
                <div style="background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px;">Domain Connected!</h1>
                </div>
                <div style="padding: 25px;">
                    <h2 style="color: #8B5CF6;">Hi ${username},</h2>
                    <p>Your custom domain, <strong>${customDomain}</strong>, has been successfully connected to your project, <strong>${repoName}</strong>.</p>
                    <p>Please allow some time for DNS propagation. Your site should be accessible at the new domain shortly.</p>
                    <a href="https://${customDomain}" style="display: inline-block; padding: 12px 20px; margin-top: 10px; background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; text-decoration: none; border-radius: 5px; font-weight: bold;">Visit Your Domain</a>
                </div>
                <div style="background-color: #f7f7f7; padding: 15px; text-align: center; font-size: 0.8em; color: #aaa;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
    passwordReset: (username, resetLink) => ({
        subject: '🔒 Your Password Reset Request',
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 20px auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
                <div style="background-color: #6B7280; color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px;">Password Reset</h1>
                </div>
                <div style="padding: 25px;">
                    <h2 style="color: #6B7280;">Hi ${username},</h2>
                    <p>We received a request to reset your password. Click the button below to choose a new one.</p>
                    <p>This link will expire in 1 hour.</p>
                    <a href="${resetLink}" style="display: inline-block; padding: 12px 20px; margin-top: 10px; background-color: #6B7280; color: white; text-decoration: none; border-radius: 5px; font-weight: bold;">Reset Your Password</a>
                    <p style="margin-top: 20px; font-size: 0.9em; color: #777;">If you did not request a password reset, you can safely ignore this email.</p>
                </div>
                 <div style="background-color: #f7f7f7; padding: 15px; text-align: center; font-size: 0.8em; color: #aaa;">
                    &copy; ${new Date().getFullYear()} Zeeploy. All rights reserved.
                </div>
            </div>
        `
    }),
     trialExpirationWarning: (username, daysLeft) => ({
        subject: `Your Zeeploy Trial is Ending in ${daysLeft} Days!`,
        html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 20px auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
                <div style="background-color: #F59E0B; color: white; padding: 20px; text-align: center;">
                    <h1 style="margin: 0; font-size: 24px;">Your Trial is Ending Soon!</h1>
                </div>
                <div style="padding: 25px;">
                    <h2 style="color: #F59E0B;">Hi ${username},</h2>
                    <p>Just a friendly reminder that your Zeeploy free trial will expire in <strong>${daysLeft} days</strong>.</p>
                    <p>To ensure your projects remain online and to unlock all of our premium features, please upgrade your plan.</p>
                    <a href="https://${MAIN_APP_DOMAIN}/pricing" style="display: inline-block; padding: 12px 20px; margin-top: 10px; background: linear-gradient(90deg, #8B5CF6, #EC4899); color: white; text-decoration: none; border-radius: 5px; font-weight: bold;">Upgrade to Pro</a>
                     <p style="margin-top: 20px; font-size: 0.9em; color: #777;">If you don't upgrade, your running projects will be paused at the end of the trial period.</p>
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
};


// --- SECURITY: Encryption Configuration for GitHub Access Tokens ---
const ENCRYPTION_KEY = "f4a7d2b91c8e3f6a5d9c7b2e8a4f1d0c"; // MUST be a 32-character (256-bit) string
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
        // Using a partial index for more robust uniqueness. This ensures the
        // unique constraint is only applied when the field exists and is a string.
        index: {
            unique: true,
            partialFilterExpression: { googleId: { $type: 'string' } }
        }
    },
    githubId: {
        type: String,
        // This prevents errors when multiple users sign up with one provider (e.g., Google),
        // which would otherwise result in multiple documents with a 'null' githubId,
        // violating a simple unique index.
        index: {
            unique: true,
            partialFilterExpression: { githubId: { $type: 'string' } }
        }
    },
    username: { type: String, required: true },
    email: {
        type: String,
        // Applying the same partial index strategy to email for consistency.
        index: {
            unique: true,
            partialFilterExpression: { email: { $type: 'string' } }
        }
    },
    // SECURITY: The accessToken is now stored encrypted in 'iv:authTag:encrypted' format
    accessToken: { type: String, },
    subscriptionStatus: { type: String, default: 'trial', enum: ['trial', 'active', 'inactive'] },
    trialEnds: { type: Date },
    nowPaymentsInvoiceId: { type: String },
    role: { type: String, default: 'user', enum: ['user', 'admin'] },
    createdAt: { type: Date, default: Date.now }
});
const User = mongoose.model('User', UserSchema);

// --- Function to Synchronize Database Indexes ---
// This function will run on startup to ensure the database indexes match the schema,
// preventing duplicate key errors when users sign up with different OAuth providers.
async function syncUserIndexes() {
    try {
        console.log('[DB Sync] Starting user index synchronization...');

        // Mongoose's syncIndexes() can be unreliable. We will manually drop and create.
        const userIndexes = await User.listIndexes();

        // Check for the old, problematic indexes and drop them.
        if (userIndexes.some(index => index.name === 'githubId_1')) {
            console.log('[DB Sync] Dropping old githubId_1 index...');
            await User.collection.dropIndex('githubId_1');
        }
        if (userIndexes.some(index => index.name === 'googleId_1')) {
            console.log('[DB Sync] Dropping old googleId_1 index...');
            await User.collection.dropIndex('googleId_1');
        }
        if (userIndexes.some(index => index.name === 'email_1')) {
            console.log('[DB Sync] Dropping old email_1 index...');
            await User.collection.dropIndex('email_1');
        }

        // Now, create the correct partial indexes defined in the schema.
        console.log('[DB Sync] Ensuring correct partial indexes exist...');
        await User.ensureIndexes();
        
        console.log('[DB Sync] User index synchronization complete.');

    } catch (error) {
        console.error('[DB Sync] Error synchronizing user indexes:', error);
        // We will not exit the process, but this is a critical warning.
        // The application might be unstable with OAuth sign-ups.
    }
}


const DeploymentSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    repoUrl: { type: String, required: true },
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
    // FIX: The unique constraint should be on the combination of a user and their repository URL.
    // This allows different users to deploy the same public repository, which was the source of the E11000 error.
    indexes: [{ fields: { userId: 1, repoUrl: 1 }, unique: true }]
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
    type: { type: String, required: true, enum: ['cpu', 'memory'] },
    value: { type: Number, required: true },
    timestamp: { type: Date, default: Date.now, index: true },
});
const AnalyticsEvent = mongoose.model('AnalyticsEvent', AnalyticsEventSchema);

const TicketSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    subject: { type: String, required: true },
    message: { type: String, required: true },
    status: { type: String, default: 'open', enum: ['open', 'in-progress', 'closed'] },
    replies: [{
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        message: { type: String, required: true },
        isAdmin: { type: Boolean, default: false },
        createdAt: { type: Date, default: Date.now }
    }]
}, { timestamps: true });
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
    // FIX: Return a JSON response on rate limit to prevent client-side parsing errors.
    message: { error: 'Too many requests, please try again later.' },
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
    if (files.includes('Dockerfile')) return 'docker';
    if (files.includes('package.json')) return 'nodejs';
    if (files.includes('requirements.txt') || files.includes('Pipfile') || files.includes('setup.py')) return 'python';
    if (files.includes('go.mod')) return 'go';
    if (files.includes('composer.json') || files.includes('index.php')) return 'php';
    if (files.includes('index.html')) return 'static';
    return 'unknown';
}

// --- REFACTORED AND SIMPLIFIED PROXY MIDDLEWARE ---
app.use(async (req, res, next) => {
    try {
        const hostname = req.hostname;

        // 1. Let requests for the main marketing site and localhost pass through immediately.
        if (hostname === MAIN_APP_DOMAIN || hostname === BASE_DOMAIN || hostname === 'localhost') {
            return next();
        }

        let deployment;

        // 2. Determine if it's a custom domain or one of our subdomains.
        if (!hostname.endsWith('.' + BASE_DOMAIN)) {
            // This is a custom domain.
            deployment = await Deployment.findOne({ customDomain: hostname }).populate('userId');
        } else {
            // This is a subdomain of our service.
            let subdomain = getSubdomainFromHostname(hostname, BASE_DOMAIN);
            
            // Strip leading 'www.' so that www.myapp.zeeploy.xyz works correctly.
            if (subdomain.startsWith('www.')) {
                subdomain = subdomain.substring(4);
            }

            // If it's a core subdomain like 'www' or 'api', pass it through to the main site.
            if (!subdomain || subdomain === 'www' || subdomain === 'api') {
                return next();
            }
            
            // Look for the deployment matching the cleaned subdomain.
            deployment = await Deployment.findOne({ subdomain: subdomain }).populate('userId');
        }

        // --- 3. Handle the result of the lookup. From this point on, we MUST handle the request. ---

        if (!deployment) {
            // If we're here, it's a domain we should handle, but no deployment was found.
            // This correctly shows a 404 page instead of the main website.
            return res.status(404).send(`
                <div style="font-family: sans-serif; text-align: center; padding-top: 50px; color: #333;">
                    <h1>404 Not Found</h1>
                    <p>The domain <strong>${hostname}</strong> is not configured correctly or no deployment was found.</p>
                    <p>Please check your settings in the Zeeploy dashboard.</p>
                </div>
            `);
        }

        // 4. A deployment was found, now check its status.
        const user = deployment.userId;
        if (user && user.subscriptionStatus === 'inactive') {
            return res.status(403).send('<h1>403 Forbidden</h1><p>This application has been paused. Please upgrade your plan to reactivate it.</p>');
        }

        if (deployment.status === 'running' && deployment.port) {
            // The deployment is live, proxy the request.
            const proxy = createProxyMiddleware({
                target: `http://localhost:${deployment.port}`,
                changeOrigin: true,
                ws: true,
                logLevel: 'warn',
                onError: (err, req, res) => {
                    console.error(`[Proxy Error] for ${hostname}:`, err.message);
                    if (res && !res.headersSent) {
                        res.status(502).send('<h1>502 Bad Gateway</h1><p>The application is temporarily unavailable.</p>');
                    }
                }
            });
            return proxy(req, res, next);
        } else {
            // The deployment exists but is not running (e.g., paused, failed).
            return res.status(503).sendFile(path.join(__dirname, 'offline.html'));
        }

    } catch (error) {
        console.error('[Proxy] Middleware error:', error);
        if (!res.headersSent) {
            return res.status(500).send('<h1>500 Internal Server Error</h1><p>An error occurred in the proxy.</p>');
        }
    }
});


// This middleware will now only serve files for requests to the MAIN_APP_DOMAIN or BASE_DOMAIN
// because the proxy middleware above will handle all other domains.
app.use(express.static(__dirname));

// --- Passport Configuration ---
passport.use(new GitHubStrategy({
    clientID: process.env.GITHUB_CLIENT_ID || 'REDACTED',
    clientSecret: process.env.GITHUB_CLIENT_SECRET || 'REDACTED',
    callbackURL: `https://${MAIN_APP_DOMAIN}/auth/github/callback`,
    // SECURITY NOTE: The 'repo' scope grants full read/write access to all of a user's repositories.
    // This is a high level of privilege. For enhanced security in the future, consider migrating
    // to a GitHub App, which allows for more granular, repository-specific permissions.
    scope: ['repo', 'user:email']
},
async (accessToken, refreshToken, profile, done) => {
    try {
        const email = profile.emails && profile.emails[0] ? profile.emails[0].value : null;
        console.log(`[GitHub Auth] Attempting login for user: ${profile.username}, email: ${email}`);
        
        const role = ADMIN_GITHUB_IDS.includes(profile.id) ? 'admin' : 'user';

        // FIX: Add a fallback for the username to prevent errors if it's not provided.
        const username = profile.username || (email ? email.split('@')[0] : profile.id);

        // SECURITY: Encrypt the access token before storing it.
        const encryptedAccessToken = encrypt(accessToken);

        let user = await User.findOne({ githubId: profile.id });
        if (user) {
            console.log(`[GitHub Auth] Found existing user by GitHub ID: ${user.username}`);
            user.username = username; // Update username from profile
            user.accessToken = encryptedAccessToken; // Store encrypted token
            user.role = role;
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
                user.accessToken = encryptedAccessToken; // Store encrypted token
                user.role = role;
                user.username = username || user.username; // Update username if available
                await user.save();
                return done(null, user);
            }
        }

        console.log(`[GitHub Auth] No existing user found. Creating a new user.`);
        const newUser = await User.create({
            githubId: profile.id,
            username: username, // Use the safe username
            email: email,
            accessToken: encryptedAccessToken, // Store encrypted token
            role,
            trialEnds: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000)
        });
        
        // After creating a new user, send a welcome email if their email is available.
        if (newUser.email) {
            try {
                const { subject, html } = EmailTemplates.welcome(newUser.username);
                await sendEmail({ to: newUser.email, subject, html });
                console.log(`[Welcome Email] Sent to new user: ${newUser.email}`);
            } catch (emailError) {
                console.error(`[Welcome Email] Failed to send to ${newUser.email}:`, emailError);
            }
        }
        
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

        // FIX: Add a more robust, explicit fallback for the username.
        // This handles cases where displayName might be null, an empty string, or not a string at all.
        let username = profile.displayName;
        if (typeof username !== 'string' || !username.trim()) {
            username = email.split('@')[0];
        }


        let user = await User.findOne({ googleId: profile.id });
        if (user) {
            console.log(`[Google Auth] Found existing user by Google ID: ${user.username}`);
            user.username = username; // Use the safe username
            user.email = email;
            await user.save();
            return done(null, user);
        }

        console.log(`[Google Auth] No user found with Google ID. Checking for existing user with email: ${email}`);
        user = await User.findOne({ email: email });
        if (user) {
            console.log(`[Google Auth] Found existing user by email: ${user.username}. Linking Google account.`);
            user.googleId = profile.id;
            // Also update username for consistency if it's available from Google.
            user.username = username || user.username;
            await user.save();
            return done(null, user);
        }

        console.log(`[Google Auth] No existing user found. Creating a new user.`);
        const newUser = await User.create({
            googleId: profile.id,
            username: username, // Use the safe username
            email: email,
            trialEnds: new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000)
        });

        // After creating a new user, send a welcome email if their email is available.
        if (newUser.email) {
            try {
                const { subject, html } = EmailTemplates.welcome(newUser.username);
                await sendEmail({ to: newUser.email, subject, html });
                console.log(`[Welcome Email] Sent to new user: ${newUser.email}`);
            } catch (emailError) {
                console.error(`[Welcome Email] Failed to send to ${newUser.email}:`, emailError);
            }
        }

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

function ensureAdmin(req, res, next) {
    if (req.user && req.user.role === 'admin') {
        return next();
    }
    res.status(403).json({ error: 'Forbidden: Admin access required.' });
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
app.get('/sw.js', (req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'sw.js'));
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
    if (user.role !== 'admin') {
        if (user.subscriptionStatus === 'trial' && existingDeployments >= 1) {
            return res.status(403).json({ error: 'Trial plan is limited to 1 project. Please upgrade.' });
        }
        if (user.subscriptionStatus === 'active' && existingDeployments >= 5) {
            return res.status(403).json({ error: 'You have reached the maximum number of deployments for the Pro plan.' });
        }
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
            // SECURITY: Never send the encrypted access token to the client.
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

        // SECURITY: Don't send the full user object back, especially the accessToken.
        const userObject = user.toObject();
        delete userObject.accessToken;
        res.json({ success: true, message: 'Email updated successfully.', user: userObject });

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
        // SECURITY: Decrypt the access token before using it.
        const decryptedToken = decrypt(req.user.accessToken);
        if (!decryptedToken) {
            return res.status(500).json({ error: 'Failed to authenticate with GitHub. Please try logging out and back in.' });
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

    if (user.role !== 'admin' && isNewDeployment) {
        if (user.subscriptionStatus === 'trial' && existingDeployments >= 1) {
            return res.status(403).json({ error: 'Trial plan is limited to 1 project. Please upgrade.' });
        }
        if (user.subscriptionStatus === 'active' && existingDeployments >= 5) {
            return res.status(403).json({ error: 'You have reached the maximum number of deployments for the Pro plan.' });
        }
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

    // Pass the full user object from the DB, which contains the encrypted token
    triggerDirectExecutionDeployment(user, repoUrl, buildCommand, startCommand, customDomain)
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

    // --- DEPLOYMENT LOCK ---
    // Check if a deployment for this exact repository URL is already in progress.
    if (activeDeployments[repoUrl] && (activeDeployments[repoUrl].status === 'deploying' || activeDeployments[repoUrl].status === 'starting')) {
        const message = `Deployment for ${repoName} is already in progress. New request has been ignored.`;
        // Log to both the server console and the user's log stream.
        console.log(`[DEPLOYMENT LOCK] ${message}`);
        appendToLog(`[INFO] ${message}`);
        // Also emit a specific event to the client to potentially update the UI.
        io.to(`${user.id}-${repoName}`).emit('deployment-locked', { log: message });
        // Abort the current function execution to prevent concurrent deployments.
        return;
    }

    let deployment;
    let newProcess = null;
    let newPort = generateRandomPort(); // Generate a default port. This will be the port we use unless overridden by a custom command.

    const deploymentAttemptId = Date.now();

    const cloneRepo = async () => {
        // SECURITY: Decrypt the user's access token to use for cloning.
        const decryptedToken = decrypt(user.accessToken);
        if (!decryptedToken) {
            // Log and throw error to stop deployment if token can't be decrypted
            appendToLog('FATAL ERROR: Could not decrypt access token. The user may need to re-authenticate with GitHub.');
            throw new Error('Failed to decrypt GitHub access token for cloning.');
        }

        const authenticatedUrl = repoUrl.replace('https://', `https://${decryptedToken}@`);
        appendToLog(`Cloning repository from: ${repoUrl}...`);
        
        await fs.promises.mkdir(path.dirname(projectRoot), { recursive: true });
        await execPromise(`git clone --depth 1 ${authenticatedUrl} "${projectRoot}"`);
        appendToLog('Repository cloned successfully.');
    };

    try {
        appendToLog(`--- NEW DEPLOYMENT: ${new Date().toISOString()} ---`);
        
        if (activeDeployments[repoUrl]) {
            appendToLog(`🔄 Redeploy triggered. Stopping the old version...`);
            const oldDeployment = activeDeployments[repoUrl];
            if (oldDeployment.monitorInterval) clearInterval(oldDeployment.monitorInterval);
            if (oldDeployment.logProcess) {
                oldDeployment.logProcess.kill();
            }

            if (oldDeployment.isDocker && oldDeployment.containerName) {
                await execPromise(`docker stop ${oldDeployment.containerName}`).catch(e => appendToLog(`Note: Could not stop old container: ${e.message}`));
                appendToLog(`Previous Docker container stopped.`);
            } else if (oldDeployment.process) {
                try {
                    // FIX: Kill the entire process group by using a negative PID
                    process.kill(-oldDeployment.process.pid, 'SIGTERM'); 
                    if (oldDeployment.port) {
                        releasePort(oldDeployment.port);
                        appendToLog(`Released old port: ${oldDeployment.port}`);
                    }
                    // FIX: Add a small delay to allow the OS to terminate the process
                    await new Promise(resolve => setTimeout(resolve, 2000)); 
                    appendToLog('Previous process terminated.');
                } catch (e) {
                     appendToLog(`Could not terminate the previous process: ${e.message}. It might have already finished.`);
                }
            }
            delete activeDeployments[repoUrl];
        }

        appendToLog(`Starting deployment for ${repoName} on port ${newPort}...`);
        
        deployment = await Deployment.findOne({ repoUrl, userId: user._id });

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

        activeDeployments[repoUrl] = { status: 'deploying', port: newPort, attemptId: deploymentAttemptId, repoName: repoName, userId: user.id.toString(), deploymentId: deployment._id };

        const envVars = await EnvironmentVariable.find({ deploymentId: deployment._id });
        appendToLog(`Found ${envVars.length} environment variables.`);

        // --- ADDED LOGIC FOR USER-DEFINED PORT ---
        const userPortVar = envVars.find(v => v.key === 'PORT');
        if (userPortVar && userPortVar.value) {
            const userDefinedPort = parseInt(userPortVar.value, 10);
            if (!isNaN(userDefinedPort) && userDefinedPort > 0 && userDefinedPort < 65536) {
                 if (portRegistry.has(userDefinedPort)) {
                    // If the port is already taken by another active deployment, fail fast.
                    throw new Error(`The specified port ${userDefinedPort} is already in use by another application.`);
                }
                appendToLog(`User-defined PORT environment variable found. Attempting to use port ${userDefinedPort}.`);
                // Release the previously generated random port and use the user's port.
                releasePort(newPort);
                newPort = userDefinedPort;
                portRegistry.add(newPort);
                deployment.port = newPort; // Update the deployment object with the new port
            } else {
                 appendToLog(`Warning: Invalid PORT environment variable value "${userPortVar.value}". Using a random port instead.`);
            }
        }
        // --- END OF ADDED LOGIC ---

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

        let isN8nProject = false;
        if (detectedLanguage === 'docker') {
            // A more robust way to detect n8n in Docker is to check the Dockerfile content
            const dockerfilePath = path.join(projectRoot, 'Dockerfile');
            if (fs.existsSync(dockerfilePath)) {
                const dockerfileContent = fs.readFileSync(dockerfilePath, 'utf-8');
                if (dockerfileContent.includes('n8n-community/n8n') || dockerfileContent.includes('n8nio/n8n')) {
                    isN8nProject = true;
                    appendToLog('n8n project detected from Dockerfile.');
                }
            }
        }
        if (detectedLanguage === 'nodejs') {
            try {
                const pkgPath = path.join(projectRoot, 'package.json');
                if (fs.existsSync(pkgPath)) {
                    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
                    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
                    if (deps['n8n']) {
                        isN8nProject = true;
                        appendToLog('n8n project detected from package.json dependencies.');
                    }
                }
            } catch (e) {
                appendToLog(`Could not parse package.json to check for n8n: ${e.message}`);
            }
        }

        let commitHash = 'latest';
        if (!isManualUpload) {
             try {
                const { stdout } = await execPromise('git rev-parse --short HEAD', { cwd: projectRoot });
                commitHash = stdout.trim();
                appendToLog(`Current commit hash: ${commitHash}`);
            } catch (e) {
                appendToLog(`Could not get git commit hash: ${e.message}. Will use 'latest' tag.`);
            }
        }
        
        let finalStartCommand = startCommand;
        let finalBuildCommand = buildCommand;
        let isStatic = false;
        let containerName = null;
        let imageName = null; // Will hold the name of the image to run
        let n8nDataVolumeName = null;

        if (detectedLanguage === 'docker') {
            const { stdout: dockerVersion, stderr: dockerErr } = await execPromise('docker --version').catch(e => ({ stdout: '', stderr: e }));
            if (dockerErr || !dockerVersion) {
                throw new Error('Docker is not installed or not available in the system PATH. Please install Docker to proceed with this deployment.');
            }
            appendToLog(`Docker version found: ${dockerVersion.trim()}`);
            
            containerName = `zeeploy-container-${deployment._id}`; // Default unique name

            // --- Logic for custom user commands ---
            if (startCommand) {
                 const nameMatch = startCommand.match(/--name\s+([^\s]+)/);
                if (nameMatch && nameMatch[1]) {
                    containerName = nameMatch[1];
                    appendToLog(`Custom container name '${containerName}' detected in start command.`);
                }
                
                const portMatch = startCommand.match(/(?:-p|--publish)\s+.*?(\d+):\d+/);
                if (portMatch && portMatch[1]) {
                    const hostPort = parseInt(portMatch[1], 10);
                    if (hostPort !== newPort) {
                        appendToLog(`Custom host port '${hostPort}' detected in start command. The health check will use this port.`);
                        releasePort(newPort); 
                        newPort = hostPort;   
                        portRegistry.add(newPort); 
                    }
                }
            }
            
            appendToLog(`Attempting to stop and remove existing container named ${containerName}...`);
            await execPromise(`docker stop ${containerName} || true`).catch(() => {});
            await execPromise(`docker rm ${containerName} || true`).catch(() => {});
            appendToLog(`Cleaned up any previous container named ${containerName}.`);

            // N8N FIX: Manage a persistent volume for n8n data
            if (isN8nProject) {
                n8nDataVolumeName = `zeeploy-n8n-data-${deployment._id}`;
                appendToLog(`Ensuring Docker volume '${n8nDataVolumeName}' exists for n8n data...`);
                await execPromise(`docker volume create ${n8nDataVolumeName}`);
                appendToLog(`Volume '${n8nDataVolumeName}' is ready.`);
            }
            
            // --- Logic for build command and image name ---
            if (buildCommand) {
                const tagMatch = buildCommand.match(/(?:-t|--tag)\s+([^\s]+)/);
                if (tagMatch && tagMatch[1]) {
                    imageName = tagMatch[1];
                    appendToLog(`Custom image name '${imageName}' detected in build command.`);
                    needsRebuild = true; 
                }
            }
            
            if (!imageName) {
                const baseImageName = `zeeploy-img-${deployment._id}`;
                imageName = `${baseImageName}:${commitHash}`;
                appendToLog(`Using standard image name for caching: ${imageName}`);

                let imageExists = false;
                try {
                    await execPromise(`docker image inspect ${imageName}`);
                    appendToLog(`Docker image ${imageName} already exists. Skipping build.`);
                    imageExists = true;
                } catch (e) {
                    appendToLog(`Docker image ${imageName} not found. Proceeding with build.`);
                }
                if (!imageExists) {
                    needsRebuild = true;
                }
            }

            if (!finalBuildCommand) {
                finalBuildCommand = `docker build -t ${imageName} .`;
                appendToLog(`No build command provided. Defaulting to: '${finalBuildCommand}'`);
            }
            if (!finalStartCommand) {
                const containerPort = isN8nProject ? 5678 : 3000; // n8n uses 5678 by default
                let volumeMount = '';
                if (isN8nProject) {
                    volumeMount = `-v ${n8nDataVolumeName}:/home/node/.n8n`; 
                    appendToLog(`Mounting volume to /home/node/.n8n for data persistence.`);
                }
                finalStartCommand = `docker run -d --name ${containerName} ${volumeMount} -p ${newPort}:${containerPort} ${imageName}`;
                appendToLog(`No start command provided. Defaulting to: '${finalStartCommand}'`);
            }
        } else if (detectedLanguage === 'nodejs') {
            if (needsRebuild) {
                appendToLog('Attempting to pre-populate node_modules from server cache...');
                try {
                    const mainNodeModules = path.join(__dirname, 'node_modules');
                    const projectNodeModules = path.join(projectRoot, 'node_modules');
                    if (!fs.existsSync(projectNodeModules)) {
                        fs.mkdirSync(projectNodeModules, { recursive: true });
                    }

                    const projectPackageJsonPath = path.join(projectRoot, 'package.json');
                    if (fs.existsSync(projectPackageJsonPath)) {
                        const packageJson = JSON.parse(fs.readFileSync(projectPackageJsonPath, 'utf-8'));
                        const allDependencies = { ...(packageJson.dependencies || {}), ...(packageJson.devDependencies || {}) };
                        let copiedCount = 0;

                        for (const moduleName of Object.keys(allDependencies)) {
                            const sourceModulePath = path.join(mainNodeModules, moduleName);
                            const destModulePath = path.join(projectNodeModules, moduleName);

                            if (fs.existsSync(sourceModulePath) && !fs.existsSync(destModulePath)) {
                                fs.cpSync(sourceModulePath, destModulePath, { recursive: true });
                                copiedCount++;
                            }
                        }
                        if (copiedCount > 0) {
                             appendToLog(`Copied ${copiedCount} modules from cache. Running 'npm install' to fetch the rest.`);
                        }
                    } else {
                         appendToLog('No package.json found, skipping module pre-population.');
                    }
                } catch (copyError) {
                    appendToLog(`Warning: Could not pre-populate modules from cache: ${copyError.message}`);
                }
            }
            if (!finalBuildCommand || finalBuildCommand.trim() === '') {
                finalBuildCommand = 'npm install';
                appendToLog(`No build command provided. Defaulting to: '${finalBuildCommand}'`);
            }
            if (!finalStartCommand || finalStartCommand.trim() === '') {
                finalStartCommand = 'npm start';
                appendToLog(`No start command provided. Defaulting to: '${finalStartCommand}'`);
            }
        } else if (detectedLanguage === 'python') {
            if (!finalBuildCommand || finalBuildCommand.trim() === '') {
                finalBuildCommand = 'pip install -r requirements.txt';
                 appendToLog(`No build command provided. Defaulting to: '${finalBuildCommand}'`);
            }
            if (!finalStartCommand || finalStartCommand.trim() === '') {
                finalStartCommand = 'python main.py';
                 appendToLog(`No start command provided. Defaulting to: '${finalStartCommand}'`);
            }
        } else if (detectedLanguage === 'go') {
             if (!finalBuildCommand || finalBuildCommand.trim() === '') {
                finalBuildCommand = 'go build -o main .';
                 appendToLog(`No build command provided. Defaulting to: '${finalBuildCommand}'`);
            }
            if (!finalStartCommand || finalStartCommand.trim() === '') {
                finalStartCommand = './main';
                 appendToLog(`No start command provided. Defaulting to: '${finalStartCommand}'`);
            }
        }
        
        if (detectedLanguage === 'php' && (!startCommand || startCommand.includes('php -S 0.0.0.0:'))) {
            const phpExecutablePath = "/usr/bin/php"; 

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
        } else if (!finalStartCommand && !isStatic) {
             throw new Error("Could not determine a start command for this project type. Please provide one in the build settings.");
        }

        deployment.language = detectedLanguage;
        deployment.isStatic = isStatic;
        deployment.startCommand = finalStartCommand;
        deployment.buildCommand = finalBuildCommand;
        await deployment.save();

        const finalUrl = deployment.customDomain
            ? `https://${deployment.customDomain}`
            : `https://${deployment.subdomain}.${BASE_DOMAIN}`;

        const userEnv = envVars.reduce((acc, v) => ({ ...acc, [v.key]: v.value }), {});

        let n8nEncryptionKey = userEnv.N8N_ENCRYPTION_KEY;
        if (isN8nProject && !n8nEncryptionKey) {
            n8nEncryptionKey = crypto.createHash('sha256').update(deployment._id.toString() + ENCRYPTION_KEY).digest('hex').substring(0, 32);
            appendToLog('Generated a stable N8N_ENCRYPTION_KEY for credential security.');
        }

        const processEnv = {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            USER: process.env.USER,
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
            ...userEnv,
        };
        
        if (isN8nProject) {
            appendToLog('Applying n8n-specific environment variables based on official documentation.');
            // FIX: Remove the PORT variable for n8n Docker deployments.
            // This allows n8n to use its default internal port (5678), which correctly
            // matches the port mapping in the 'docker run' command. Setting this
            // variable was causing a port mismatch inside the container.
            delete processEnv.PORT;

            processEnv.WEBHOOK_URL = finalUrl;
            
            // Add settings from the official n8n Docker docs for improved stability and security
            processEnv.N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS = 'true';
            processEnv.N8N_RUNNERS_ENABLED = 'true'; // Recommended for all modern n8n instances
            
            // Set a default timezone. Users can override this with their own TZ/GENERIC_TIMEZONE env vars.
            if (!userEnv.GENERIC_TIMEZONE && !userEnv.TZ) {
                appendToLog('[INFO] Setting default timezone to America/New_York. This can be changed by setting GENERIC_TIMEZONE and TZ environment variables.');
                processEnv.GENERIC_TIMEZONE = 'America/New_York';
                processEnv.TZ = 'America/New_York';
            }

            // Other recommended settings to avoid potential issues or deprecation warnings
            processEnv.DB_SQLITE_POOL_SIZE = '10';
            processEnv.N8N_BLOCK_ENV_ACCESS_IN_NODE = 'false';
            processEnv.N8N_GIT_NODE_DISABLE_BARE_REPOS = 'true';

            if (n8nEncryptionKey) {
                processEnv.N8N_ENCRYPTION_KEY = n8nEncryptionKey;
            }
            
            // Adapt to the user's custom volume mount path if provided
            if (startCommand && (startCommand.includes(':/root/.n8n') || startCommand.includes('target=/root/.n8n'))) {
                appendToLog('[INFO] Custom mount to "/root/.n8n" detected. Setting N8N_USER_FOLDER to match.');
                processEnv.N8N_USER_FOLDER = '/root/.n8n';
            } else {
                appendToLog('[INFO] Using default n8n data directory: /home/node/.n8n');
                processEnv.N8N_USER_FOLDER = '/home/node/.n8n';
            }
        }

        // --- Adjust build/start commands based on detected language ---
        if (detectedLanguage === 'docker') {
            const envFlags = Object.entries(processEnv)
                .map(([key, value]) => `-e "${key}=${String(value).replace(/"/g, '\\"')}"`)
                .join(' ');

            if (startCommand) {
                let tempStartCommand = startCommand;
                if (isN8nProject && !tempStartCommand.includes('-v') && !tempStartCommand.includes('--volume') && !tempStartCommand.includes('--mount')) {
                    const n8nUserFolder = processEnv.N8N_USER_FOLDER || '/home/node/.n8n';
                    tempStartCommand = tempStartCommand.replace(/^docker run/i, `docker run -v ${n8nDataVolumeName}:${n8nUserFolder}`);
                    appendToLog(`Injecting n8n data volume ('${n8nDataVolumeName}') into custom start command, mounting to '${n8nUserFolder}'.`);
                } else if (isN8nProject) {
                    appendToLog('Custom start command already includes a volume. Skipping automatic volume injection.');
                }
                finalStartCommand = tempStartCommand.replace(/^(docker run\s*(?:[^\s-]\S+\s+)*?)((?:-[a-zA-Z-]+\s*)*?)(--name|--rm|-p|-d)/i, `$1$2 ${envFlags} $3`);
                appendToLog('Injecting environment variables into custom Docker start command.');
            } else {
                const containerPort = isN8nProject ? 5678 : newPort; 
                finalStartCommand = `docker run --name ${containerName} -d -p ${newPort}:${containerPort} ${envFlags} ${imageName}`;
                appendToLog(`No start command provided. Defaulting to: '${finalStartCommand}'`);
            }
        }

        if (finalBuildCommand && finalBuildCommand.trim() !== '' && needsRebuild) {
            appendToLog(`Running build command: ${finalBuildCommand}`);
            const buildProcess = spawn(finalBuildCommand, { cwd: projectRoot, shell: true });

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
            appendToLog('No build command specified or image already exists, skipping build phase.');
        }

        appendToLog(`Starting application with command: ${finalStartCommand}`);

        newProcess = spawn(finalStartCommand, [], {
            cwd: projectRoot,
            env: detectedLanguage === 'docker' ? process.env : processEnv,
            shell: true,
            detached: detectedLanguage !== 'docker', 
            stdio: ['ignore', 'pipe', 'pipe']
        });

        if (!newProcess || !newProcess.pid) throw new Error('Failed to spawn application process');

        appendToLog(`Process started with PID: ${newProcess.pid}`);
        
        let monitorInterval = null;
        if (detectedLanguage !== 'docker') {
            monitorInterval = monitorProcess(newProcess.pid, deployment._id);
        } else {
            appendToLog('Note: Detailed CPU/Memory monitoring is not available for Docker deployments.');
        }

        newProcess.stdout.on('data', (data) => appendToLog(data.toString()));
        newProcess.stderr.on('data', (data) => appendToLog(data.toString()));

        activeDeployments[repoUrl] = { 
            process: newProcess, 
            port: newPort, 
            status: 'starting', 
            attemptId: deploymentAttemptId, 
            repoName: repoName, 
            userId: user.id.toString(), 
            monitorInterval,
            isDocker: detectedLanguage === 'docker',
            containerName
        };

        newProcess.on('close', async (code, signal) => {
            const currentActive = activeDeployments[repoUrl];

            if (!currentActive || currentActive.attemptId !== deploymentAttemptId) {
                 const logMessage = `An old deployment process has successfully shut down to make way for the new version.`;
                 appendToLog(`ℹ️ ${logMessage}`);
                 io.to(`${user.id}-${repoName}`).emit('log', {
                     log: logMessage,
                     timestamp: Date.now()
                 });
                 return;
            }

            if (currentActive.isDocker && code === 0) {
                appendToLog(`Docker run command sent. Waiting for container to become healthy...`);
                return; 
            }
            
            if (currentActive.monitorInterval) clearInterval(currentActive.monitorInterval);
            delete activeDeployments[repoUrl];
            releasePort(newPort);

            const isGracefulShutdown = (signal === 'SIGTERM' || signal === 'SIGINT');

            if (isGracefulShutdown) {
                const shutdownMessage = `Application stopped (signal: ${signal}). This is part of a normal redeploy or shutdown.`;
                appendToLog(`ℹ️ ${shutdownMessage}`);
                await Deployment.updateOne({ _id: deployment._id }, { status: 'paused' });
                io.to(`${user.id}-${repoName}`).emit('log', { log: shutdownMessage, timestamp: Date.now() });
            } else {
                const failureMessage = `Deployment failed: The application process terminated unexpectedly (code: ${code}, signal: ${signal}).`;
                appendToLog(`❌ ${failureMessage}`);
                await Deployment.updateOne({ _id: deployment._id }, { status: 'failed' });
                io.to(`${user.id}-${repoName}`).emit('deployment-failed', {
                    log: failureMessage,
                    error: `Process exited with code ${code}, signal ${signal}`
                });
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
        
        if (detectedLanguage === 'docker' && containerName) {
            await new Promise(resolve => setTimeout(resolve, 1500)); 
            appendToLog(`[INFO] Attaching to real-time logs for container '${containerName}'...`);
            
            const logProcess = spawn(`docker logs -f --tail 50 "${containerName}"`, { shell: true });

            logProcess.stdout.on('data', data => appendToLog(data.toString()));
            logProcess.stderr.on('data', data => appendToLog(data.toString()));
            
            logProcess.on('close', (code) => {
                appendToLog(`[INFO] Container '${containerName}' has stopped. The log stream has ended.`);
            });

            if (activeDeployments[repoUrl]) {
                activeDeployments[repoUrl].logProcess = logProcess;
            }
        }
        
        // --- PORT DISCOVERY FROM LOGS ---
        // This allows user applications that hardcode a port to be detected.
        if (detectedLanguage !== 'docker') { // Port mapping is explicit in Docker, so we only do this for direct processes.
            const portDiscoveryTimeout = 15000; // 15 seconds to discover port from logs
            appendToLog(`[Port Discovery] Scanning startup logs for a custom port for ${portDiscoveryTimeout / 1000} seconds...`);

            const discoveredPort = await new Promise((resolve) => {
                let resolved = false;
                // An array of regexes to find common "listening on port XXXX" messages from various frameworks.
                const portRegexes = [
                    // Flask, Gunicorn, etc. (e.g., "Running on http://127.0.0.1:5000")
                    /Running on https?:\/\/[^\s:]+:(\d{4,5})/i,
                    /Listening at: https?:\/\/[^\s:]+:(\d{4,5})/i,
                    // Node.js, Express, etc. (e.g., "server is listening on port 3000")
                    /server is listening on port (\d{4,5})/i,
                    /server is running on port (\d{4,5})/i,
                    /listening on port (\d{4,5})/i,
                    // Generic key-value (e.g., "port: 8000" or "port=8000")
                    /port[=:]\s*(\d{4,5})/i,
                ];

                const onData = (data) => {
                    if (resolved) return;
                    const logLine = data.toString();
                    
                    for (const regex of portRegexes) {
                        const match = logLine.match(regex);
                        if (match && match[1]) {
                            const potentialPort = parseInt(match[1], 10);
                            if (potentialPort > 1024 && potentialPort < 65536) {
                                cleanup();
                                resolve(potentialPort);
                                return; // Stop checking other regexes
                            }
                        }
                    }
                };

                const cleanup = () => {
                    if (resolved) return;
                    resolved = true;
                    newProcess.stdout.removeListener('data', onData);
                    newProcess.stderr.removeListener('data', onData);
                    clearTimeout(timeoutId);
                };

                const timeoutId = setTimeout(() => {
                    appendToLog(`[Port Discovery] No custom port found in logs. Will use the system-assigned port: ${newPort}.`);
                    cleanup();
                    resolve(null); // Resolve with null if no port is found
                }, portDiscoveryTimeout);

                newProcess.stdout.on('data', onData);
                newProcess.stderr.on('data', onData);
            });

            if (discoveredPort && discoveredPort !== newPort) {
                appendToLog(`[Port Discovery] Detected application listening on port ${discoveredPort}. Overriding system port ${newPort}.`);
                
                if (portRegistry.has(discoveredPort)) {
                    throw new Error(`Application tried to start on port ${discoveredPort}, which is already in use by another service on this platform.`);
                }

                releasePort(newPort); 
                newPort = discoveredPort; 
                portRegistry.add(newPort); 

                deployment.port = newPort;
                if (activeDeployments[repoUrl]) {
                    activeDeployments[repoUrl].port = newPort;
                }
            }
        }
        // --- END OF PORT DISCOVERY ---
        
        appendToLog(`Application process started. Performing health check...`);

        const healthCheckTimeout = isN8nProject ? 90000 : 30000;
        const pollInterval = 3000;
        const healthCheckEndpoint = isN8nProject ? '/healthz' : '/';

        appendToLog(`Performing HTTP health check by polling http://localhost:${newPort}${healthCheckEndpoint} for up to ${healthCheckTimeout / 1000} seconds...`);
        
        const isAppReady = await new Promise((resolve) => {
            const endTime = Date.now() + healthCheckTimeout;

            const poll = async () => {
                const currentDeploymentCheck = activeDeployments[repoUrl];
                if (!currentDeploymentCheck || currentDeploymentCheck.attemptId !== deploymentAttemptId) {
                    appendToLog('Deployment was superseded during health check. Halting execution.');
                    return resolve(false);
                }

                if (Date.now() > endTime) {
                    appendToLog(`[Health Check] Timed out after ${healthCheckTimeout / 1000} seconds. The application did not become healthy.`);
                    return resolve(false); // Timeout reached
                }

                try {
                    await axios.get(`http://localhost:${newPort}${healthCheckEndpoint}`, {
                        timeout: 2500,
                        // FIX: A 4xx or 5xx response still means the server is running, so we accept any status code as a sign of health.
                        validateStatus: () => true,
                    });
                    appendToLog(`[Health Check] Success: Received a response from ${healthCheckEndpoint}.`);
                    resolve(true);
                } catch (error) {
                    if (error.code) {
                        appendToLog(`[Health Check] Attempt failed: ${error.code}. Retrying in ${pollInterval / 1000}s...`);
                    } else if (error.response) {
                         appendToLog(`[Health Check] Attempt failed with status ${error.response.status}. Retrying in ${pollInterval / 1000}s...`);
                    } else {
                        appendToLog(`[Health Check] Attempt failed: ${error.message}. Retrying in ${pollInterval / 1000}s...`);
                    }
                    setTimeout(poll, pollInterval);
                }
            };
            poll();
        });

        const currentDeployment = activeDeployments[repoUrl];
        if (!currentDeployment || currentDeployment.attemptId !== deploymentAttemptId) {
            appendToLog('This deployment attempt was superseded during startup. Halting execution.');
            return;
        }

        let isHealthy = false;
        let isBackendOnlyService = false;

        if (isAppReady) {
            appendToLog(`✅ Health check passed. Application is responding to HTTP requests on port ${newPort}.`);
            isHealthy = true;
        } else {
            appendToLog(`Application is not responding to HTTP requests on port ${newPort}. Checking if it's a running background service...`);
            
            try {
                if (detectedLanguage === 'docker' && containerName) {
                    const { stdout } = await execPromise(`docker ps -q -f name=${containerName}`);
                    if (stdout.trim() !== '') {
                        isHealthy = true;
                        appendToLog('✅ Docker container is running. Marking as a healthy backend service.');
                    } else {
                        isHealthy = false;
                        appendToLog('❌ Docker container has terminated.');
                    }
                } else {
                    process.kill(newProcess.pid, 0); // Signal 0 is a health check for the process
                    isHealthy = true;
                    appendToLog('✅ Process is still running. Marking as a healthy backend service.');
                }
                isBackendOnlyService = true;
            } catch (e) {
                appendToLog('❌ Process has terminated. This is a failed deployment.');
                isHealthy = false;
            }
        }

        if (!isHealthy) {
            throw new Error(`Application failed to become healthy. Review the logs for startup errors.`);
        }

        if (isBackendOnlyService) {
            appendToLog('This is a backend-only service. No port will be exposed to the proxy.');
            deployment.port = null;
        }

        deployment.status = 'running';
        await deployment.save();

        activeDeployments[repoUrl].status = 'running';

        const subdomainUrl = `https://${deployment.subdomain}.${BASE_DOMAIN}`;
        
        let successLog;
        if (isBackendOnlyService) {
            successLog = `🚀 Deployment successful! Your backend service '${repoName}' is now running.`;
            appendToLog('Deployment completed successfully. Backend service is running.');
        } else {
            successLog = `🚀 Deployment successful! Your app is now live at: ${finalUrl}`;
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
        }
       
        io.to(`${user.id}-${repoName}`).emit('deployment-success', {
            log: successLog,
            deployment: { ...deployment.toObject(), subdomainUrl: isBackendOnlyService ? null : subdomainUrl }
        });

        appendToLog('Deployment process completed successfully.');

    } catch (error) {
        appendToLog(`DEPLOYMENT FAILED: ${error.message}`);
        console.error(`[DEPLOYMENT ERROR] ${repoUrl}:`, error);

        const activeDeployment = activeDeployments[repoUrl];

        if (activeDeployment?.logProcess) {
            activeDeployment.logProcess.kill();
        }

        if (newProcess && newProcess.pid) {
            try {
                if (activeDeployment?.isDocker && activeDeployment?.containerName) {
                    await execPromise(`docker stop ${activeDeployment.containerName}`).catch(()=>{});
                    appendToLog('Terminated failed container.');
                } else {
                     process.kill(-newProcess.pid, 'SIGTERM');
                     appendToLog('Terminated failed process.');
                }
            } catch (e) {
                console.error('Error killing failed process/container:', e);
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
                const isValid = cnameRecords.includes(previewUrl);

                if (!isValid) {
                    return res.status(400).json({ error: `CNAME record for ${trimmedDomain} must point to ${previewUrl}.` });
                }
            } catch (error) {
                 return res.status(400).json({ error: `Could not verify CNAME record for ${trimmedDomain}. This can happen due to DNS propagation delays. Please ensure the record is set up correctly and try again in a few minutes.` });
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
        if (!deployment) {
            return res.status(404).json({ error: 'Deployment not found' });
        }

        res.status(202).json({ message: 'Deletion process initiated.' });

        setImmediate(async () => {
            try {
                console.log(`Starting background cleanup for project: ${repoName}`);

                const active = activeDeployments[deployment.repoUrl];
                if (active) {
                    if (active.isDocker && active.containerName) {
                        await execPromise(`docker stop ${active.containerName} || true`).catch(() => {});
                        await execPromise(`docker rm ${active.containerName} || true`).catch(() => {});
                         console.log(`Stopped and removed Docker container for ${repoName}`);
                    } else if (active.process) {
                        try {
                            if(active.monitorInterval) clearInterval(active.monitorInterval);
                            process.kill(-active.process.pid, 'SIGTERM');
                            if (active.port) releasePort(active.port);
                            console.log(`Stopped running process for ${repoName}`);
                        } catch (err) {
                            console.warn(`Could not terminate process for ${repoName}. It might have already stopped. Error: ${err.message}`);
                        }
                    }
                    delete activeDeployments[deployment.repoUrl];
                }
                
                // N8N FIX: Also remove the associated Docker volume on deletion
                if (deployment.language === 'docker' && await isN8nProject(deployment)) { 
                    const volumeName = `zeeploy-n8n-data-${deployment._id}`;
                    await execPromise(`docker volume rm ${volumeName} || true`).catch(err => {
                        console.warn(`Could not remove n8n data volume ${volumeName}: ${err.message}`);
                    });
                    console.log(`Removed n8n data volume for ${repoName}`);
                }


                if (deployment.language === 'docker') {
                    const imageName = `zeeploy-img-${deployment._id}`;
                    await execPromise(`docker rmi $(docker images ${imageName} -q) || true`).catch((err) => {
                        console.warn(`Could not remove all docker images for ${imageName}: ${err.message}`);
                    });
                    console.log(`Removed Docker images for ${repoName}`);
                }

                const cloneDir = getSafePath(req.user.id, repoName);
                const logFilePath = path.join(LOGS_DIR, req.user.id.toString(), `${repoName}.log`);

                fs.promises.rm(cloneDir, { recursive: true, force: true })
                    .then(() => console.log(`Deleted project directory: ${cloneDir}`))
                    .catch(err => console.warn(`Failed to remove clone directory ${cloneDir}:`, err));

                if (fs.existsSync(logFilePath)) {
                    fs.promises.unlink(logFilePath)
                        .then(() => console.log(`Deleted log file: ${logFilePath}`))
                        .catch(err => console.warn(`Failed to remove log file ${logFilePath}:`, err));
                }

                await AnalyticsEvent.deleteMany({ deploymentId: deployment._id });
                await EnvironmentVariable.deleteMany({ deploymentId: deployment._id });
                await Deployment.findByIdAndDelete(deployment._id);
                console.log(`Successfully cleaned up database records for project: ${repoName}`);

            } catch (cleanupError) {
                console.error(`[FATAL] Error during background cleanup for ${repoName}:`, cleanupError);
            }
        });

    } catch (error) {
        if (error.message.includes('Access denied')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Failed to initiate deployment deletion.' });
    }
});

// Helper function for deletion logic
async function isN8nProject(deployment) {
    try {
        const projectPath = getSafePath(deployment.userId.toString(), deployment.repoName);
        const dockerfilePath = path.join(projectPath, 'Dockerfile');
        if (fs.existsSync(dockerfilePath)) {
            const dockerfileContent = fs.readFileSync(dockerfilePath, 'utf-8');
            return dockerfileContent.includes('n8n-community/n8n') || dockerfileContent.includes('n8nio/n8n');
        }
    } catch (e) {
        return false;
    }
    return false;
}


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
        
        // CPU & Memory (Last 2 minutes, every 10 seconds)
        const twoMinutesAgo = new Date(now);
        twoMinutesAgo.setMinutes(now.getMinutes() - 2);
        const resourceEvents = await AnalyticsEvent.find({
            deploymentId: deployment._id,
            type: { $in: ['cpu', 'memory'] },
            timestamp: { $gte: twoMinutesAgo }
        }).sort({ timestamp: -1 }).limit(24); // 12 for cpu, 12 for memory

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
            cpu: cpuData,
            memory: memoryData
        });

    } catch (error) {
        console.error("Analytics Error:", error);
        res.status(500).json({ error: 'Failed to retrieve analytics data.' });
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

// --- Support Ticket API Routes ---

app.post('/api/tickets', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
    const { subject, message } = req.body;
    if (!subject || !message) {
        return res.status(400).json({ error: 'Subject and message are required.' });
    }
    try {
        const existingTicket = await Ticket.findOne({
            userId: req.user._id,
            status: { $in: ['open', 'in-progress'] }
        });

        if (existingTicket) {
            return res.status(409).json({ error: 'You already have an active ticket. Please wait until it is closed before creating a new one.' });
        }

        const ticket = await Ticket.create({
            userId: req.user._id,
            subject,
            message
        });

        // Find all admin users to notify them
        const admins = await User.find({ role: 'admin' });
        const adminEmails = admins.map(admin => admin.email).filter(Boolean); // Get emails and filter out any null/undefined

        if (adminEmails.length > 0) {
            const { subject: emailSubject, html } = EmailTemplates.newTicketAdminNotification(req.user.username, ticket.subject, ticket._id.toString().slice(-6));
            // Send email to all admins
            await sendEmail({ to: adminEmails.join(','), subject: emailSubject, html });
        }

        res.status(201).json(ticket);
    } catch (error) {
        res.status(500).json({ error: 'Failed to create ticket.' });
    }
});

app.get('/api/tickets', ensureApiAuthenticated, async (req, res) => {
    try {
        const query = req.user.role === 'admin' ? {} : { userId: req.user._id };
        const tickets = await Ticket.find(query)
            .sort({ updatedAt: -1 })
            .populate('userId', 'username');
        res.json(tickets);
    } catch (error) {
        res.status(500).json({ error: 'Failed to retrieve tickets.' });
    }
});

app.get('/api/tickets/:id', ensureApiAuthenticated, async (req, res) => {
    try {
        const query = req.user.role === 'admin' 
            ? { _id: req.params.id } 
            : { _id: req.params.id, userId: req.user._id };

        const ticket = await Ticket.findOne(query)
            .populate('userId', 'username email')
            .populate('replies.userId', 'username');
            
        if (!ticket) {
            return res.status(404).json({ error: 'Ticket not found.' });
        }
        res.json(ticket);
    } catch (error) {
        res.status(500).json({ error: 'Failed to retrieve ticket.' });
    }
});

app.post('/api/tickets/:id/reply', ensureApiAuthenticated, ensureEmailProvided, async (req, res) => {
    try {
        const { message } = req.body;
        if (!message) {
            return res.status(400).json({ error: 'Reply message cannot be empty.' });
        }

        const query = req.user.role === 'admin' 
            ? { _id: req.params.id } 
            : { _id: req.params.id, userId: req.user._id };

        const ticket = await Ticket.findOne(query);
        if (!ticket) {
            return res.status(404).json({ error: 'Ticket not found.' });
        }
        if (ticket.status === 'closed') {
            return res.status(403).json({ error: 'This ticket is closed and cannot be replied to.' });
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
            const { subject: emailSubject, html } = EmailTemplates.newReplyUserNotification(ticket.userId.username, ticket.subject, ticket._id.toString().slice(-6));
            await sendEmail({ to: ticket.userId.email, subject: emailSubject, html });
        }
        
        await ticket.populate('replies.userId', 'username');
        res.json(ticket);

    } catch (error) {
        res.status(500).json({ error: 'Failed to add reply.' });
    }
});

app.put('/api/tickets/:id/status', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const { status } = req.body;
        if (!['open', 'in-progress', 'closed'].includes(status)) {
            return res.status(400).json({ error: 'Invalid status.' });
        }
        const ticket = await Ticket.findByIdAndUpdate(req.params.id, { status }, { new: true });
        if (!ticket) {
            return res.status(404).json({ error: 'Ticket not found.' });
        }
        res.json(ticket);
    } catch (error) {
        res.status(500).json({ error: 'Failed to update ticket status.' });
    }
});

// --- Admin Analytics Route ---
app.get('/api/admin/stats', ensureApiAuthenticated, ensureAdmin, async (req, res) => {
    try {
        const totalUsers = await User.countDocuments();
        const userStats = await User.aggregate([
            { $group: { _id: '$subscriptionStatus', count: { $sum: 1 } } }
        ]);

        const totalDeployments = await Deployment.countDocuments();
        const deploymentStats = await Deployment.aggregate([
            { $group: { _id: '$status', count: { $sum: 1 } } }
        ]);

        const openTickets = await Ticket.countDocuments({ status: { $in: ['open', 'in-progress'] } });
        
        const recentDeployments = await Deployment.find()
            .sort({ createdAt: -1 })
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
        res.status(500).json({ error: 'Failed to retrieve platform statistics.' });
    }
});

// --- File Management API Routes ---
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
        if (active) {
            if (active.isDocker && active.containerName) {
                await execPromise(`docker stop ${active.containerName} || true`).catch(() => {});
            } else if (active.process) {
                console.log(`Stopping process for ${deployment.repoName} (PID: ${active.process.pid})`);
                try {
                    if(active.monitorInterval) clearInterval(active.monitorInterval);
                    process.kill(-active.process.pid, 'SIGTERM');
                    if (active.port) releasePort(active.port);
                } catch (err) {
                     console.error(`Failed to stop process for ${deployment.repoName}: ${err.message}`);
                }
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
        if (dep.isDocker && dep.containerName) {
            exec(`docker stop ${dep.containerName}`, () => {});
        } else if (dep.process) {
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

        // --- ADDED: Run Index Synchronization after DB connection ---
        await syncUserIndexes();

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




