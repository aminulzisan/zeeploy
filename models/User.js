const mongoose = require('mongoose');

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
    profilePictureUrl: {
        type: String
    },
    // SECURITY: The accessToken is now stored encrypted in 'iv:authTag:encrypted' format
    accessToken: {
        type: String,
    },
    plan: {
        type: String,
        default: 'free',
        enum: ['free', 'hobby', 'business']
    },
    subscriptionStatus: {
        type: String,
        default: 'inactive',
        enum: ['active', 'cancelled', 'inactive']
    },
    bandwidthUsed: {
        type: Number,
        default: 0 // Stored in bytes
    },
    terminalBandwidthUsed: {
        type: Number,
        default: 0 // Stored in bytes — terminal I/O usage
    },
    bandwidthResetDate: {
        type: Date,
        default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // Default to 30 days from now
    },
    planExpiresAt: {
        type: Date
    },
    // Updated for Polar
    polarSubscriptionId: {
        type: String
    },
    polarCustomerId: {
        type: String
    },
    // Payment tracking fields
    paymentMethod: {
        type: String,
        enum: ['polar', null],
        default: null
    },
    lastPaymentDate: {
        type: Date
    },
    subscriptionStartDate: {
        type: Date
    },
    currentPeriodEnd: {
        type: Date
    },
    // NEW: Idempotency key for Polar webhooks
    lastPolarEventId: {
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
    },
    // NEW: Ban System
    isBanned: {
        type: Boolean,
        default: false
    },
    banReason: {
        type: String
    },
    bannedAt: {
        type: Date
    },
    // Trial abuse prevention
    hasUsedTrial: {
        type: Boolean,
        default: false
    },
    trialIP: {
        type: String // IP address used when the trial was started
    },
    // NEW: Custom Resource Limits (Overrides Plan)
    customLimits: {
        enabled: {
            type: Boolean,
            default: false
        },
        ram: {
            type: String // e.g. "8g"
        },
        cpu: {
            type: String // e.g. "4.0"
        },
        storage: {
            type: String // e.g. "20GB"
        },
        apps: {
            type: Number
        },
        planName: {
            type: String // Display name for the custom plan
        }
    }
});

module.exports = mongoose.model('User', UserSchema);
