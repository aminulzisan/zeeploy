const mongoose = require('mongoose');

const serverSchema = new mongoose.Schema({
    name: { type: String, required: true },
    ip: { type: String, required: true, unique: true },
    username: { type: String, default: 'root' },
    password: { type: String }, // Encrypted
    privateKey: { type: String }, // Encrypted
    status: {
        type: String,
        enum: ['active', 'inactive', 'maintenance', 'setup_failed', 'setup_in_progress'],
        default: 'inactive'
    },
    type: { type: String, enum: ['main', 'worker'], default: 'worker' },
    isFull: { type: Boolean, default: false },
    currentLoad: { type: Number, default: 0 }, // 0-100%
    lastHeartbeat: { type: Date },
    setupLogs: { type: String }, // Logs from the setup process
    createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Server', serverSchema);
