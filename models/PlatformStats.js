const mongoose = require('mongoose');

const platformStatsSchema = new mongoose.Schema({
    // There will only be one document with this ID
    _id: {
        type: String,
        default: 'platform-stats'
    },
    displayUserCount: {
        type: Number,
        default: 2500
    },
    displayAppCount: {
        type: Number,
        default: 500
    },
    lastIncrementDate: {
        type: Date,
        default: Date.now
    },
    createdAt: {
        type: Date,
        default: Date.now
    },
    updatedAt: {
        type: Date,
        default: Date.now
    }
});

// Update the updatedAt timestamp before saving
platformStatsSchema.pre('save', function (next) {
    this.updatedAt = Date.now();
    next();
});

module.exports = mongoose.model('PlatformStats', platformStatsSchema);
