const mongoose = require('mongoose');

const PaymentSchema = new mongoose.Schema({
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    planName: {
        type: String,
        required: true,
        enum: ['hobby', 'business']
    },
    period: {
        type: String,
        required: true,
        enum: ['monthly', 'yearly']
    },
    amountUSD: {
        type: Number,
        required: true
    },
    amountBDT: {
        type: Number,
        required: true
    },
    invoiceId: {
        type: String,
        sparse: true
    },
    transactionId: {
        type: String,
        sparse: true
    },
    paymentMethod: {
        type: String,
        default: 'uddoktapay'
    },
    senderNumber: {
        type: String
    },
    status: {
        type: String,
        default: 'pending',
        enum: ['pending', 'completed', 'failed', 'cancelled']
    },
    metadata: {
        type: mongoose.Schema.Types.Mixed
    },
    createdAt: {
        type: Date,
        default: Date.now
    },
    completedAt: {
        type: Date
    }
});

// Index for efficient lookups
PaymentSchema.index({ user: 1, createdAt: -1 });
PaymentSchema.index({ invoiceId: 1 });

module.exports = mongoose.model('Payment', PaymentSchema);
