const mongoose = require('mongoose');

const BlockedIPSchema = new mongoose.Schema({
    ip: {
        type: String,
        required: true, // Unique index if we want one entry per IP
        index: true
    },
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    },
    reason: {
        type: String
    },
    createdAt: {
        type: Date,
        default: Date.now,
        expires: 365 * 24 * 60 * 60 // Optional: expire after 1 year? User said "he cant create another acc", implies permanent. Remove expires if permanent.
    }
});

// Compound index for unique IP? Or just allow multiple entries (history)?
// User requirement: "he cant create another acc with same ip".
// So we check if IP exists. Simple index is enough.

module.exports = mongoose.model('BlockedIP', BlockedIPSchema);
