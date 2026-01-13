const mongoose = require('mongoose');

const UsageHistorySchema = new mongoose.Schema({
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
    email: {
        type: String,
        required: true
    },
    bandwidthUsed: {
        type: Number,
        required: true
    },
    bandwidthResetDate: {
        type: Date,
        required: true
    },
    deletedAt: {
        type: Date,
        default: Date.now,
        expires: '60d' // Automatically remove history after 60 days
    }
});

module.exports = mongoose.model('UsageHistory', UsageHistorySchema);
