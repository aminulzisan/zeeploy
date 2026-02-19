const mongoose = require('mongoose');

const DeploymentSchema = new mongoose.Schema({
    userId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    repoUrl: {
        type: String,
        required: true
    },
    repoName: {
        type: String,
        required: true
    },
    // NEW: Persist exact container name (e.g., zeeploy-app-user-repo-timestamp)
    containerName: {
        type: String,
        sparse: true
    },
    source: {
        type: String,
        default: 'github',
        enum: ['github', 'manual', 'template']
    },
    buildCommand: {
        type: String
    },
    startCommand: {
        type: String
    },
    isStatic: {
        type: Boolean,
        default: false
    },
    status: {
        type: String,
        default: 'paused',
        enum: ['deploying', 'running', 'paused', 'failed']
    },
    // Track why app was paused - allows auto-resume for system pauses
    pauseReason: {
        type: String,
        enum: ['manual', 'bandwidth_limit', 'subscription_inactive', 'plan_limit', 'system', null],
        default: null
    },
    language: {
        type: String,
        default: 'unknown'
    },
    // Build type: 'auto' = Zeeploy generates Dockerfile, 'dockerfile' = use project's Dockerfile
    buildType: {
        type: String,
        default: 'auto',
        enum: ['auto', 'dockerfile']
    },
    port: {
        type: Number
    },
    // The internal port the application listens on (default 8080)
    containerPort: {
        type: Number,
        default: 8080
    },
    subdomain: {
        type: String,
        unique: true,
        sparse: true
    },
    customDomain: {
        type: String,
        unique: true,
        sparse: true
    },
    // NEW: Added field to track domain verification status
    customDomainStatus: {
        type: String,
        enum: ['pending', 'active'],
        default: 'pending'
    },
    // NEW: Added field to store the unique verification token
    verificationToken: {
        type: String,
        unique: true,
        sparse: true
    },
    // NEW: Persistent Volumes
    volumes: [{
        containerPath: {
            type: String,
            required: true
        }
    }],
    // NEW: Multi-VPS Support
    server: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Server',
        default: null // null implies 'main' or local server
    }
}, {
    timestamps: true,
    indexes: [{
        fields: {
            userId: 1,
            repoUrl: 1
        },
        unique: true
    }]
});

module.exports = mongoose.model('Deployment', DeploymentSchema);
