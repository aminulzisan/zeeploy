const mongoose = require('mongoose');

const trialRecordSchema = new mongoose.Schema({
    // Device fingerprint from FingerprintJS
    deviceFingerprint: {
        type: String,
        required: true,
        index: true
    },
    // IP address used during trial
    ip: {
        type: String,
        index: true
    },
    // Email used during trial
    email: {
        type: String,
        index: true
    },
    // GitHub/Google ID (survives account re-creation)
    githubId: {
        type: String,
        sparse: true,
        index: true
    },
    googleId: {
        type: String,
        sparse: true,
        index: true
    },
    // Reference to user (may be deleted later)
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    },
    username: {
        type: String
    },
    plan: {
        type: String // Which plan the trial was for
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
});

// Compound index for faster lookups
trialRecordSchema.index({ deviceFingerprint: 1, email: 1 });

module.exports = mongoose.model('TrialRecord', trialRecordSchema);
