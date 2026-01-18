const mongoose = require('mongoose');

const LeadSchema = new mongoose.Schema({
    source: {
        type: String,
        required: true
    },
    medium: {
        type: String,
        required: true
    },
    campaign: {
        type: String,
        required: true
    },
    term: String,
    content: String,
    ip: String,
    userAgent: String,
    metadata: {
        type: Map,
        of: String
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
});

module.exports = mongoose.model('Lead', LeadSchema);
