const mongoose = require('mongoose');

const LogSchema = new mongoose.Schema({
    level: {
        type: String,
        enum: ['info', 'warn', 'error', 'debug'],
        default: 'info'
    },
    message: {
        type: String,
        required: true
    },
    service: {
        type: String,
        default: 'system'
    },
    metadata: {
        type: mongoose.Schema.Types.Mixed
    },
    ip: String,
    timestamp: {
        type: Date,
        default: Date.now
    }
});

// Index for faster querying by timestamp and level
LogSchema.index({ timestamp: -1 });
LogSchema.index({ level: 1 });

module.exports = mongoose.model('Log', LogSchema);
