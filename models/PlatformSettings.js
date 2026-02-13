const mongoose = require('mongoose');

const platformSettingsSchema = new mongoose.Schema({
    // Singleton pattern: ID will always be 'platform-settings'
    _id: {
        type: String,
        default: 'platform-settings'
    },
    uddoktaPayEnabled: {
        type: Boolean,
        default: true
    },
    polarEnabled: {
        type: Boolean,
        default: true
    },
    updatedAt: {
        type: Date,
        default: Date.now
    }
});

platformSettingsSchema.pre('save', function (next) {
    this.updatedAt = Date.now();
    next();
});

module.exports = mongoose.model('PlatformSettings', platformSettingsSchema);
