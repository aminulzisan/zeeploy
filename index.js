<!DOCTYPE html>
<html lang="en">
<head>
    <!-- Core -->
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">

    <title>Zeeploy | Dashboard</title>
    <meta name="description" content="Manage your Zeeploy cloud deployments.">
    <meta name="robots" content="noindex, nofollow">

    <link rel="icon" href="https://i.postimg.cc/XvvmSmQY/20250822-164412.png" type="image/png">

    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
    <script src="https://cdn.tailwindcss.com"></script> <!-- NOTE: For production, you should buildd and purge your CSS -->
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@300;400;500;600;700&family=Prompt:wght@400;700&display=swap" rel="stylesheet">
    <link href="https://fonts.googleapis.com/css2?family=Fira+Code:wght@400;500;600&display=swap" rel="stylesheet">
    
    <!-- Custom Styles -->
    <style>
        body {
            font-family: 'Montserrat', sans-serif;
            background-color: #0A0A0A;
            color: #E2E8F0;
        }

        h1, h2, h3, h4, h5, h6 {
            font-family: 'Prompt', sans-serif;
        }

        .glow-effect {
            position: absolute;
            width: 500px;
            height: 500px;
            background: radial-gradient(circle, rgba(167, 139, 250, 0.15) 0%, rgba(167, 139, 250, 0) 70%);
            z-index: -1;
            pointer-events: none;
        }

        .theme-card {
            background: rgba(255, 255, 255, 0.03);
            border: 1px solid rgba(255, 255, 255, 0.1);
            transition: all 0.3s ease;
        }
        .theme-card:hover {
            background: rgba(255, 255, 255, 0.05);
            border-color: rgba(167, 139, 250, 0.5);
            transform: translateY(-5px);
        }
        
        .btn-primary {
            background: linear-gradient(90deg, #8B5CF6, #EC4899);
            transition: all 0.3s ease;
        }
        .btn-primary:hover {
            box-shadow: 0 0 20px rgba(139, 92, 246, 0.5);
            transform: translateY(-2px);
        }
        .btn-secondary {
            background-color: rgba(255, 255, 255, 0.1);
            border: 1px solid rgba(255, 255, 255, 0.2);
            transition: background-color 0.3s ease;
        }
        .btn-secondary:hover {
             background-color: rgba(255, 255, 255, 0.15);
        }

        .gradient-text {
            background: linear-gradient(90deg, #A78BFA, #F472B6);
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
        }
        
        .input-field { 
            background: rgba(255, 255, 255, 0.05); 
            border: 1px solid rgba(255, 255, 255, 0.1); 
            transition: all 0.3s ease; 
        }
        .input-field:focus { 
            border-color: #a78bfa; 
            box-shadow: 0 0 0 3px rgba(167, 139, 250, 0.3);
            background: rgba(255, 255, 255, 0.07);
        }

        @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
        .fade-in-up {
            opacity: 0;
            transform: translateY(20px);
            animation: fadeIn 0.6s ease-out forwards;
        }
        
        .status-badge { border: 1px solid; padding: 2px 8px; border-radius: 9999px; font-size: 0.75rem; display: inline-flex; align-items: center; gap: 0.25rem;}
        .status-running { background: rgba(74, 222, 128, 0.1); color: #4ade80; border-color: rgba(74, 222, 128, 0.2); }
        .status-paused { background: rgba(250, 204, 21, 0.1); color: #facc15; border-color: rgba(250, 204, 21, 0.2); }
        .status-failed { background: rgba(248, 113, 113, 0.1); color: #f87171; border-color: rgba(248, 113, 113, 0.2); }
        .status-deploying { background: rgba(56, 189, 248, 0.1); color: #38bdf8; border-color: rgba(56, 189, 248, 0.2); }

        .terminal-effect { 
            background: #01050f; 
            border: 1px solid rgba(255, 255, 255, 0.1);
            font-family: 'Fira Code', monospace; 
        }
        .terminal-header { background: rgba(255, 255, 255, 0.05); }
        .terminal-dot { width: 12px; height: 12px; border-radius: 50%; }

        .notification {
            position: fixed;
            bottom: 1.5rem;
            right: 1.5rem;
            padding: 1rem 1.5rem;
            border-radius: 0.75rem;
            display: flex;
            align-items: center;
            gap: 0.75rem;
            z-index: 100;
            background: rgba(30, 41, 59, 0.9);
            border: 1px solid rgba(255, 255, 255, 0.1);
            backdrop-filter: blur(10px);
            box-shadow: 0 10px 25px rgba(0, 0, 0, 0.2);
            transform: translateY(100px);
            opacity: 0;
            transition: all 0.3s ease;
        }
        .notification.show { transform: translateY(0); opacity: 1; }
        .notification.success { color: #4ade80; }
        .notification.error { color: #f87171; }
        .notification.warning { color: #facc15; }
        .notification.info { color: #38bdf8; }

        .tabs button.active {
            color: white;
            border-bottom: 2px solid #A78BFA;
        }

        .log-line { padding: 0.2rem 0.5rem; border-left: 3px solid transparent; transition: background-color 0.2s ease; display: flex; }
        .log-line.info { border-left-color: rgba(56, 189, 248, 0.5); }
        .log-line.success { border-left-color: rgba(74, 222, 128, 0.5); color: #4ade80; }
        .log-line.warning { border-left-color: rgba(250, 204, 21, 0.5); color: #facc15; }
        .log-line.error { border-left-color: rgba(248, 113, 113, 0.5); color: #f87171; background-color: rgba(248, 113, 113, 0.05);}
        .log-line.deployment { border-left-color: #a78bfa; background-color: rgba(167, 139, 250, 0.1); color: #a78bfa; font-weight: bold; }
        .log-line.redeploy { 
            border-left-color: #A78BFA; /* Violet */
            background-color: rgba(167, 139, 250, 0.1); 
            color: #c4b5fd; /* Lighter violet */
            font-weight: 500;
        }
        .log-line:hover { background: rgba(255, 255, 255, 0.03); }

        /* --- Modern IDE Editor Styles --- */
        #ide-container {
            background-color: #1E1E1E;
            border-radius: 0.75rem;
            border: 1px solid rgba(255, 255, 255, 0.1);
            display: flex;
            height: 75vh;
            overflow: hidden;
        }

        #file-sidebar {
            background-color: #171717;
            width: 250px;
            flex-shrink: 0;
            transition: width 0.3s ease, transform 0.3s ease, padding 0.3s ease;
            display: flex;
            flex-direction: column;
            border-right: 1px solid rgba(255, 255, 255, 0.1);
        }
        #ide-container.sidebar-hidden #file-sidebar {
            width: 0;
            transform: translateX(-250px);
            padding: 0;
        }

        .sidebar-header {
            padding: 1rem;
            display: flex;
            justify-content: space-between;
            align-items: center;
            border-bottom: 1px solid rgba(255, 255, 255, 0.1);
            flex-shrink: 0;
            overflow: hidden;
        }
        .sidebar-header h3 {
            color: #A0AEC0;
            font-size: 0.875rem;
            font-weight: 600;
        }

        .sidebar-action-btn {
            background: none;
            border: none;
            color: #A0AEC0;
            cursor: pointer;
            padding: 0.3rem;
            border-radius: 4px;
            font-size: 0.9rem;
        }
        .sidebar-action-btn:hover {
            background-color: rgba(255, 255, 255, 0.1);
            color: #fff;
        }

        #file-tree-container {
            padding: 0.5rem;
            overflow-y: auto;
            flex-grow: 1;
        }

        .file-tree-item {
            padding: 6px 8px;
            border-radius: 6px;
            color: #A0AEC0;
            font-size: 0.875rem;
            transition: all 0.2s ease;
            display: flex;
            align-items: center;
            justify-content: space-between;
            position: relative;
        }
         .file-tree-item:hover {
            background-color: rgba(255, 255, 255, 0.05);
        }
        .file-tree-item.active {
            background-color: rgba(167, 139, 250, 0.15);
            color: #fff;
            font-weight: 500;
        }
        .file-item-info {
            display: flex;
            align-items: center;
            gap: 0.5rem;
            white-space: nowrap;
            cursor: pointer;
            flex-grow: 1;
            overflow: hidden;
            text-overflow: ellipsis;
        }
         .file-item-actions {
            display: none;
        }
        .file-tree-item:hover .file-item-actions {
            display: block;
        }
        .context-menu-btn {
            background: none; border: none; color: #A0AEC0; cursor: pointer; padding: 0.2rem; border-radius: 4px;
        }
        .context-menu-btn:hover { background-color: rgba(255,255,255,0.15); }
        .context-menu {
            display: none;
            position: absolute;
            right: 0;
            top: 100%;
            background-color: #2d3748;
            border: 1px solid rgba(255,255,255,0.1);
            border-radius: 6px;
            z-index: 10;
            min-width: 100px;
            padding: 0.25rem;
        }
        .context-menu.show { display: block; }
        .context-menu-item {
            background: none; border: none; color: #E2E8F0; width: 100%; text-align: left;
            padding: 0.5rem; border-radius: 4px; font-size: 0.875rem; cursor: pointer;
        }
        .context-menu-item:hover { background-color: rgba(167, 139, 250, 0.2); }
        .context-menu-item.delete { color: #f87171; }
        .context-menu-item.delete:hover { background-color: rgba(248, 113, 113, 0.2); }
        .folder-toggle-icon {
            transition: transform 0.2s ease;
        }
        .folder-item.collapsed .folder-toggle-icon {
            transform: rotate(-90deg);
        }

        #editor-main-area {
            flex-grow: 1;
            display: flex;
            flex-direction: column;
            min-width: 0;
        }

        #editor-tabs {
            display: flex;
            background-color: #171717;
            overflow-x: auto;
            flex-shrink: 0;
        }
        .editor-tab {
            padding: 0.75rem 1rem;
            cursor: pointer;
            color: #A0AEC0;
            border-right: 1px solid rgba(255, 255, 255, 0.1);
            font-family: 'Fira Code', monospace;
            font-size: 0.8rem;
            display: flex;
            align-items: center;
            gap: 0.5rem;
            white-space: nowrap;
        }
        .editor-tab.active {
            background-color: #1E1E1E;
            color: #fff;
            border-bottom: 2px solid #A78BFA;
        }
        .tab-close-btn {
            background: none;
            border: none;
            color: #A0AEC0;
            cursor: pointer;
            padding: 2px;
            border-radius: 50%;
            line-height: 1;
            font-size: 0.8rem;
        }
        .tab-close-btn:hover {
            background-color: rgba(255, 255, 255, 0.1);
            color: #fff;
        }

        #editor-wrapper {
            flex-grow: 1;
            position: relative;
            overflow: hidden; /* Contain absolute positioned child */
        }
        
        #editor-placeholder {
            position: absolute;
            inset: 0;
            display: flex;
            flex-direction: column;
            justify-content: center;
            align-items: center;
            color: #4A5568;
            text-align: center;
            z-index: 1;
            pointer-events: none;
        }
        #editor-placeholder i {
            font-size: 3rem;
            margin-bottom: 1rem;
        }

        /* Styles for CodeMirror, will be applied when it loads */
        .CodeMirror {
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            height: auto;
            background: transparent;
            font-family: 'Fira Code', monospace;
            font-size: 14px;
        }
        .CodeMirror-scroll {
            overflow: auto !important;
        }
        .CodeMirror-gutters {
            background: #1E1E1E !important;
            border-right: 1px solid #2d3748 !important;
        }

        #editor-footer {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 0.5rem 1rem;
            background-color: #171717;
            border-top: 1px solid rgba(255, 255, 255, 0.1);
        }
        #toggle-sidebar-btn {
            background: none;
            border: none;
            color: #A0AEC0;
            cursor: pointer;
            padding: 0.5rem;
            border-radius: 4px;
        }
        #toggle-sidebar-btn:hover {
            background-color: rgba(255, 255, 255, 0.1);
        }
        #download-zip-btn {
            font-size: 0.8rem;
            padding: 0.4rem 0.8rem;
        }

        /* Floating Action Button Styles */
        .fab-option {
            display: flex;
            align-items: center;
            justify-content: flex-end;
            gap: 0.75rem; /* 12px */
            color: #cbd5e1; /* slate-300 */
            text-decoration: none;
            transition: color 0.2s ease;
        }
        .fab-option:hover {
            color: white;
        }
        .fab-option .icon-bg {
             width: 48px;
            height: 48px;
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            color: white;
            box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
            transition: transform 0.2s ease, box-shadow 0.2s ease;
        }
         .fab-option:hover .icon-bg {
            transform: scale(1.1);
            box-shadow: 0 6px 16px rgba(0, 0, 0, 0.3);
        }


        #fab-menu-container.open .fab-options {
            opacity: 1;
            transform: translateY(0);
            pointer-events: auto;
        }

        #fab-menu-container.open #fab-main-btn svg {
            transform: rotate(-180deg);
        }
    </style>
</head>

<body class="min-h-screen">
    <div class="relative w-full overflow-x-hidden">
        <!-- Background Glow Effects -->
        <div class="glow-effect top-[-10%] left-[-15%]"></div>
        <div class="glow-effect top-[30%] right-[-20%] hidden md:block"></div>
        <div class="glow-effect top-[70%] left-[10%]"></div>

        <!-- MODALS -->
        <div id="confirmation-modal" class="fixed inset-0 z-50 flex items-center justify-center p-4 hidden">
            <div class="absolute inset-0 bg-black/70 backdrop-blur-sm"></div>
            <div class="theme-card rounded-2xl p-6 max-w-md w-full relative z-10 transform transition-all duration-300 scale-95 opacity-0" id="modal-content">
                <h2 id="modal-title" class="text-2xl font-bold mb-3 text-white">Confirm Action</h2>
                <p id="modal-message" class="text-slate-300 mb-6"></p>
                <div class="flex justify-end space-x-3">
                    <button id="modal-cancel-btn" class="btn-secondary text-white px-4 py-2 rounded-lg font-semibold">Cancel</button>
                    <button id="modal-confirm-btn" class="btn-primary text-white px-4 py-2 rounded-lg font-semibold">Confirm</button>
                </div>
            </div>
        </div>

        <div id="email-mpt-modal" class="fixed inset-0 z-50 flex items-center justify-center p-4 hidden">
            <div class="absolute inset-0 bg-black/70 backdrop-blur-sm"></div>
            <div class="theme-card rounded-2xl p-8 max-w-md w-full relative z-10 transform transition-all duration-300 scale-95 opacity-0" id="email-prompt-modal-content">
                <h2 class="text-3xl font-bold mb-3 text-center text-white">One Last Step!</h2>
                <p class="text-slate-300 mb-6 text-center">Please provide your email address to continue. We'll send you important notifications about your deployments.</p>
                <form id="email-prompt-form">
                    <div class="mb-4">
                        <label for="email-input" class="sr-only">Email Address</label>
                        <input type="email" id="email-input" placeholder="you@example.com" required class="input-field w-full px-4 py-3 rounded-lg text-lg text-center">
                    </div>
                    <p id="email-error-message" class="text-red-400 text-sm text-center mb-4 h-5"></p>
                    <button type="submit" id="email-submit-btn" class="btn-primary text-white w-full py-3 rounded-lg font-semibold text-lg">
                        Continue
                    </button>
                </form>
            </div>
        </div>

       <div id="subscription-modal" class="fixed inset-0 z-50 flex items-center justify-center p-4 hidden">
            <div class="absolute inset-0 bg-black/70 backdrop-blur-sm"></div>
            <div class="theme-card rounded-2xl p-8 max-w-lg w-full relative z-10 transform transition-all duration-300 scale-95 opacity-0" id="subscription-modal-content">
                <h2 class="text-3xl font-bold mb-4 text-center text-white">Upgrade to <span class="gradient-text">Pro</span></h2>
                <p id="trial-expired-message" class="text-yellow-300 bg-yellow-500/10 p-3 rounded-lg mb-6 text-center hidden">Your 3-day trial has expired. Please upgrade to continue using our services.</p>
                <p class="text-slate-300 mb-8 text-center">Unlock all features and take your projects to the next level.</p>
                <ul class="space-y-4 mb-8 text-slate-300">
                    <li class="flex items-start"><i class="fas fa-star text-yellow-400 mr-3 mt-1"></i><span><strong>Everything in Trial, plus:</strong></span></li>
                    <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span>Supports <strong>Node.js, Python, Go, PHP, Static</strong></span></li>
                    <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span><strong>Code editor</strong></span></li>
                    <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span>Deploy up to <strong>5 Projects</strong></span></li>
                    <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span><strong>Custom Domains</strong></span></li>
                    <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span>Priority Email Support</span></li>
                </ul>
                <div class="text-center mb-6"><span class="text-4xl font-bold">$3</span><span class="text-slate-400">/ month</span></div>
                <div class="flex flex-col items-center space-y-4">
                    <button id="subscribe-now-btn" class="btn-primary text-white w-full py-3 rounded-lg font-semibold text-lg">Subscribe Now</button>
                    <!-- ADDED MANUAL UPGRADE BUTTON -->
                    <a href="https://t.me/aminulzisan" target="_blank" class="btn-secondary text-white w-full py-3 rounded-lg font-semibold text-lg text-center">Upgrade Manually</a>
                    <button id="subscription-cancel-btn" class="text-slate-400 hover:text-white transition-colors">Maybe later</button>
                </div>
            </div>
        </div>

        
        <div id="plan-details-modal" class="fixed inset-0 z-50 flex items-center justify-center p-4 hidden">
            <div class="absolute inset-0 bg-black/70 backdrop-blur-sm" id="plan-details-overlay"></div>
            <div class="theme-card rounded-2xl p-8 max-w-lg w-full relative z-10 transform transition-all duration-300 scale-95 opacity-0" id="plan-details-modal-content">
                <h2 id="plan-modal-title" class="text-3xl font-bold mb-4 text-center text-white"></h2>
                <p class="text-slate-300 mb-8 text-center">Here are the features included in your current plan.</p>
                <ul id="plan-modal-features" class="space-y-4 mb-8 text-slate-300"></ul>
                <div class="flex flex-col items-center space-y-4"><button id="plan-details-close-btn" class="text-slate-400 hover:text-white transition-colors">Close</button></div>
            </div>
        </div>

        <div id="create-project-modal" class="fixed inset-0 z-50 flex items-center justify-center p-4 hidden">
            <div class="absolute inset-0 bg-black/70 backdrop-blur-sm"></div>
            <div class="theme-card rounded-2xl p-8 max-w-md w-full relative z-10 transform transition-all duration-300 scale-95 opacity-0" id="create-project-modal-content">
                <h2 class="text-3xl font-bold mb-3 text-center text-white">Create New Project</h2>
                <p class="text-slate-300 mb-6 text-center">Choose how you want to create your new project.</p>
                <div class="space-y-4">
                    <button id="connect-github-btn" class="btn-primary text-white w-full py-3 rounded-lg font-semibold text-lg flex items-center justify-center space-x-2">
                        <i class="fab fa-github"></i>
                        <span>Connect GitHub</span>
                    </button>
                    <button id="upload-manual-btn" class="btn-secondary text-white w-full py-3 rounded-lg font-semibold text-lg flex items-center justify-center space-x-2">
                        <i class="fas fa-upload"></i>
                        <span>Upload Manually</span>
                    </button>
                </div>
                <div class="text-center mt-6">
                    <button id="create-project-cancel-btn" class="text-slate-400 hover:text-white transition-colors">Cancel</button>
                </div>
            </div>
        </div>

        <div id="manual-upload-modal" class="fixed inset-0 z-50 flex items-center justify-center p-4 hidden">
            <div class="absolute inset-0 bg-black/70 backdrop-blur-sm"></div>
            <div class="theme-card rounded-2xl p-8 max-w-md w-full relative z-10 transform transition-all duration-300 scale-95 opacity-0" id="manual-upload-modal-content">
                <h2 class="text-3xl font-bold mb-3 text-center text-white">Upload Project</h2>
                <p class="text-slate-300 mb-6 text-center">Enter a project name and upload a .zip file of your project's source code.</p>
                <form id="manual-upload-form">
                    <div class="mb-4">
                        <label for="project-name-input" class="block text-sm font-medium text-slate-300 mb-2">Project Name</label>
                        <input type="text" id="project-name-input" placeholder="my-awesome-app" required class="input-field w-full px-4 py-3 rounded-lg">
                    </div>
                    <div class="mb-6">
                        <label for="zip-file-input" class="block text-sm font-medium text-slate-300 mb-2">Project .zip File</label>
                        <input type="file" id="zip-file-input" accept=".zip" required class="input-field w-full file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-violet-50 file:text-violet-700 hover:file:bg-violet-100">
                    </div>
                    <p id="upload-error-message" class="text-red-400 text-sm text-center mb-4 h-5"></p>
                    <div class="flex items-center space-x-4">
                        <button type="button" id="manual-upload-cancel-btn" class="btn-secondary text-white w-full py-3 rounded-lg font-semibold">Cancel</button>
                        <button type="submit" id="manual-upload-submit-btn" class="btn-primary text-white w-full py-3 rounded-lg font-semibold text-lg">
                            Upload & Continue
                        </button>
                    </div>
                </form>
            </div>
        </div>

        <div id="loading-indicator" class="fixed inset-0 z-50 flex items-center justify-center bg-[#0A0A0A]">
            <div class="flex flex-col items-center">
                <div class="animate-spin rounded-full h-16 w-16 border-4 border-violet-500 border-t-transparent mb-4"></div>
                <p class="text-slate-300">Loading your deployment dashboard</p>
            </div>
        </div>

        <div id="notification-container" class="fixed bottom-4 right-4 z-50 space-y-2"></div>

        <div id="app-shell" class="hidden min-h-screen flex flex-col">
            <!-- Navigation -->
            <nav class="bg-black/50 backdrop-blur-sm border-b border-slate-800 px-4 sm:px-6 py-3 flex justify-between items-center sticky top-0 z-40">
                <div class="flex items-center space-x-2 sm:space-x-6">
                    <a href="/dashboard" id="nav-brand" class="text-2xl font-bold text-white flex items-center">
                        <span>Zeeploy</span>
                    </a>
                </div>
                <div class="flex items-center space-x-2 sm:space-x-4">
                    <button id="upgrade-btn" class="hidden btn-primary text-white px-3 py-2 text-sm sm:px-4 rounded-lg font-semibold items-center space-x-2"><i class="fas fa-rocket"></i><span class="hidden sm:inline">Upgrade to Pro</span></button>
                    <div id="user-status-badge" class="text-xs font-bold uppercase px-3 py-1 rounded-full border cursor-pointer transition-all hover:scale-105"></div>
                    <div id="user-info" class="flex items-center space-x-2 text-slate-300 hover:text-white cursor-pointer transition-colors">
                        <div class="w-8 h-8 rounded-full bg-gradient-to-br from-purple-600 to-pink-500 flex items-center justify-center text-white font-semibold text-sm"></div>
                        <span class="hidden md:inline font-medium"></span>
                    </div>
                    <a href="/api/logout" class="text-slate-400 hover:text-white transition-colors p-2 rounded-full hover:bg-slate-800/50"><i class="fas fa-sign-out-alt text-lg"></i></a>
                </div>
            </nav>

            <main class="flex-1 p-4 sm:p-6 md:p-8">
                <!-- DASHBOARD VIEW -->
                <div id="dashboard-view" class="max-w-7xl mx-auto hidden">
                    <div class="mb-8 fade-in-up">
                        <h1 class="text-3xl md:text-4xl font-bold text-white mb-2">Your Deployments</h1>
                        <p class="text-slate-400">Manage and monitor all your deployed applications</p>
                    </div>
                    <div class="flex flex-col md:flex-row justify-between items-center mb-8 gap-4 fade-in-up" style="animation-delay: 0.1s">
                        <div class="relative w-full md:w-2/3 lg:w-1/3"><i class="fas fa-search absolute left-4 top-1/2 -translate-y-1/2 text-slate-400"></i><input type="text" id="project-search-input" placeholder="Search projects..." class="input-field w-full pl-10 pr-4 py-3 rounded-lg"></div>
                        <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 w-full md:w-auto">
                            <div class="relative"><button class="btn-secondary flex items-center justify-center space-x-2 text-slate-300 px-4 py-3 rounded-lg transition-colors w-full"><i class="fas fa-sort-amount-up text-sm opacity-70"></i><span>Created Time</span><i class="fas fa-chevron-down text-xs opacity-50"></i></button></div>
                            <button id="new-deployment-btn" class="btn-primary text-white px-6 py-3 rounded-lg font-semibold flex items-center justify-center space-x-2 group w-full"><i class="fas fa-plus group-hover:rotate-90 transition-transform"></i><span>New Project</span></button>
                        </div>
                    </div>
                    <div id="deployments-grid" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8"></div>
                </div>

                <!-- REPO SELECTION VIEW -->
                <div id="repo-selection-view" class="hidden max-w-4xl mx-auto">
                    <div class="mb-8"><button id="back-to-dashboard-btn" class="flex items-center space-x-2 text-slate-300 hover:text-white transition-colors group"><i class="fas fa-arrow-left group-hover:-translate-x-1 transition-transform"></i><span>Back to Projects</span></button></div>
                    <div class="theme-card rounded-2xl p-6 mb-6">
                        <h2 class="text-2xl md:text-3xl font-bold mb-2 text-white">Select a Repository</h2>
                        <p class="text-slate-400 mb-6">Choose a GitHub repository to deploy</p>
                        <div class="relative mb-6"><i class="fas fa-search absolute left-4 top-1/2 -translate-y-1/2 text-slate-400"></i><input type="text" id="repo-search-input" placeholder="Search repositories..." class="input-field w-full pl-10 pr-4 py-3 rounded-lg"></div>
                        <div class="theme-card rounded-lg overflow-hidden"><ul id="repos-list" class="divide-y divide-slate-800/50 max-h-[60vh] overflow-y-auto"></ul></div>
                    </div>
                </div>

                <!-- DETAILS VIEW -->
                <div id="details-view" class="hidden max-w-7xl mx-auto">
                    <div class="mb-6"><button id="back-to-dashboard-btn-2" class="flex items-center space-x-2 text-slate-300 hover:text-white transition-colors group"><i class="fas fa-arrow-left group-hover:-translate-x-1 transition-transform"></i><span>Back to Projects</span></button></div>
                    <div class="grid grid-cols-1 lg:grid-cols-12 gap-8">
                        <div class="lg:col-span-4 space-y-6">
                            <div id="service-card-container" class="theme-card rounded-2xl p-5 service-card"></div>
                            <div id="live-url-container" class="theme-card rounded-2xl p-5 hidden space-y-4"></div>
                            <div class="theme-card rounded-2xl p-5"><h3 class="font-semibold text-lg mb-3 flex items-center space-x-2"><i class="fas fa-tachometer-alt text-sm text-cyan-400"></i><span>Quick Actions</span></h3><div class="space-y-2"><button id="redeploy-quick-btn" class="w-full text-left px-3 py-2 rounded-lg bg-slate-800/50 hover:bg-slate-800/70 transition-colors text-slate-300 hover:text-white flex items-center space-x-2 group"><i class="fas fa-code-branch text-xs opacity-70 group-hover:rotate-180 transition-transform"></i><span>Redeploy</span></button></div></div>
                        </div>
                        <div class="lg:col-span-8 space-y-6">
                            <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                                <div><h2 id="details-repo-name" class="text-2xl md:text-3xl font-bold text-white"></h2><div id="deploy-status-indicator" class="flex items-center text-sm mt-1"></div></div>
                                <button id="deploy-redeploy-btn" class="btn-primary text-white px-6 py-3 rounded-lg font-semibold flex items-center space-x-2 group"></button>
                            </div>
                            <div class="theme-card rounded-xl p-1"><div class="tabs flex overflow-x-auto"><button class="tab-button px-4 py-3 text-sm font-medium text-slate-300 hover:text-white active" data-tab="deploy-logs-tab"><i class="fas fa-scroll mr-2"></i>Deploy Logs</button><button class="tab-button px-4 py-3 text-sm font-medium text-slate-300 hover:text-white" data-tab="build-settings-tab"><i class="fas fa-cogs mr-2"></i>Build Settings</button><button class="tab-button px-4 py-3 text-sm font-medium text-slate-300 hover:text-white" data-tab="analytics-tab"><i class="fas fa-chart-line mr-2"></i>Analytics</button><button class="tab-button px-4 py-3 text-sm font-medium text-slate-300 hover:text-white" data-tab="domain-tab"><i class="fas fa-globe mr-2"></i>Domain</button><button class="tab-button px-4 py-3 text-sm font-medium text-slate-300 hover:text-white" data-tab="vars-tab"><i class="fas fa-key mr-2"></i>Variables</button><button class="tab-button px-4 py-3 text-sm font-medium text-slate-300 hover:text-white" data-tab="editor-tab"><i class="fas fa-edit mr-2"></i>Editor</button><button class="tab-button px-4 py-3 text-sm font-medium text-slate-300 hover:text-white" data-tab="settings-tab"><i class="fas fa-cog mr-2"></i>Settings</button></div></div>
                            <div id="deploy-logs-tab" class="tab-content">
                                <div class="terminal-effect rounded-lg overflow-hidden">
                                    <div class="terminal-header flex justify-between items-center p-3">
                                        <div class="flex items-center gap-2">
                                            <div class="flex gap-1.5">
                                                <div class="terminal-dot bg-red-500"></div>
                                                <div class="terminal-dot bg-yellow-500"></div>
                                                <div class="terminal-dot bg-green-500"></div>
                                            </div>
                                            <span class="text-sm text-slate-300">Deployment Logs</span>
                                        </div>
                                        <button id="clear-logs-btn" class="text-slate-400 hover:text-white p-1" title="Clear logs">
                                            <i class="fas fa-trash-alt text-xs"></i>
                                        </button>
                                    </div>
                                    <div class="relative h-[60vh]">
                                        <div id="logs-body" class="absolute inset-0 overflow-y-auto font-mono text-sm p-4 pb-10"></div>
                                    </div>
                                </div>
                            </div>
                            <div id="build-settings-tab" class="tab-content hidden">
                                <a id="github-install-btn" href="https://github.com/apps/zeeploy-xyz/installations/new" target="_blank" class="flex items-center justify-center w-full space-x-3 bg-slate-800/50 hover:bg-slate-800/70 text-white py-3 px-6 rounded-xl text-md font-semibold transition-all border border-slate-700 hover:border-violet-500/30 hover:shadow-lg hover:shadow-violet-500/20 mb-6">
                                    <i class="fab fa-github text-xl"></i>
                                    <span>Install the app for auto deploy on commits</span>
                                </a>
                                <div class="theme-card rounded-2xl p-6">
                                    <h3 class="text-xl font-semibold mb-6 flex items-center space-x-2"><i class="fas fa-cogs text-cyan-400"></i><span>Build & Run Settings</span></h3>
                                    <div class="space-y-6">
                                        <div class="form-group">
                                            <label for="build-command-input" class="block text-sm font-medium text-slate-300 mb-2 flex items-center space-x-2"><i class="fas fa-terminal text-xs opacity-70"></i><span>Build Command</span></label>
                                            <input type="text" id="build-command-input" placeholder="e.g., npm install && npm run build" class="input-field w-full px-4 py-3 rounded-lg">
                                            <p class="mt-1 text-xs text-slate-500">Leave empty if no build step is needed</p>
                                        </div>
                                        <div class="form-group">
                                            <label for="start-command-input" class="block text-sm font-medium text-slate-300 mb-2 flex items-center space-x-2"><i class="fas fa-play text-xs opacity-70"></i><span>Start Command</span></label>
                                            <input type="text" id="start-command-input" placeholder="e.g., npm start or node dist/index.js" class="input-field w-full px-4 py-3 rounded-lg">
                                            <p class="mt-1 text-xs text-slate-500">Required to start your application</p>
                                            <p class="mt-2 text-xs text-amber-400/80 bg-amber-500/10 p-2 rounded-md"><i class="fas fa-info-circle mr-1"></i><strong>Important:</strong> Your application must listen on the port provided by the <code>PORT</code> environment variable (e.g., <code>process.env.PORT</code> in Node.js).</p>
                                        </div>
                                    </div>
                                    <div class="mt-6 flex justify-end">
                                        <button id="save-build-settings-btn" class="btn-primary text-white px-4 py-2 rounded-lg font-semibold">Save & Redeploy</button>
                                    </div>
                                </div>
                            </div>
                            <div id="analytics-tab" class="tab-content hidden">
                                <div id="analytics-content">
                                    <!-- Content will be dynamically inserted here by JS -->
                                </div>
                            </div>
                            <div id="domain-tab" class="tab-content hidden">
                                <div class="theme-card rounded-2xl p-6">
                                    <h3 class="text-xl font-semibold mb-4 flex items-center space-x-2"><i class="fas fa-globe text-cyan-400"></i><span>Custom Domain</span></h3>
                                    <div class="space-y-6">
                                        <div class="form-group">
                                            <label for="custom-domain-input" class="block text-sm font-medium text-slate-300 mb-2 flex items-center space-x-2"><i class="fas fa-globe text-xs opacity-70"></i><span>Domain Name</span></label>
                                            <div class="flex items-center space-x-2">
                                                <input type="text" id="custom-domain-input" placeholder="e.g., app.yourdomain.com" class="input-field w-full px-4 py-3 rounded-lg">
                                                <div id="domain-status-indicator" class="flex-shrink-0"></div>
                                            </div>
                                            <p class="mt-1 text-xs text-slate-500">Create a CNAME record for your domain that points to <strong id="cname-target-text">www.zeeploy.xyz</strong>.</p>
                                        </div>
                                        <div class="mt-6 p-4 rounded-lg bg-slate-900/50 border border-slate-800/50">
                                            <h4 class="font-semibold text-slate-300 mb-2">How to Connect Your Domain</h4>
                                            <p class="text-sm text-slate-400 mb-4">
                                              In your domain provider's DNS settings (e.g., GoDaddy, Namecheap), create a new 
                                              <strong>CNAME</strong> record with the name <strong>www</strong> pointing to your preview URL <strong id="instructional-preview-url" class="text-cyan-400 break-all"></strong>.
                                            </p>
                                            <img src="https://i.postimg.cc/B6zfKSQV/Screenshot-2025-08-23-162837.png" 
                                                 alt="CNAME record example" 
                                                 class="rounded-md border border-slate-700 w-full">
                                        </div>
                                    </div>
                                    <div class="mt-6 flex justify-end">
                                        <button id="save-domain-btn" class="btn-primary text-white px-4 py-2 rounded-lg font-semibold">Save & Redeploy</button>
                                    </div>
                                </div>
                            </div>
                            <div id="vars-tab" class="tab-content hidden"><div class="theme-card rounded-2xl p-6"><h3 class="text-xl font-semibold mb-6 flex items-center space-x-2"><i class="fas fa-key text-cyan-400"></i><span>Environment Variables</span></h3><div id="env-vars-list" class="mb-6 space-y-2"></div><form id="add-env-var-form" class="mt-6 grid grid-cols-1 sm:grid-cols-12 gap-3"><div class="sm:col-span-5"><input type="text" id="env-key" placeholder="KEY" required class="input-field w-full px-4 py-3 rounded-lg"></div><div class="sm:col-span-5"><input type="text" id="env-value" placeholder="VALUE" required class="input-field w-full px-4 py-3 rounded-lg"></div><div class="sm:col-span-2"><button type="submit" class="btn-secondary text-white w-full px-4 py-3 rounded-lg font-semibold"><i class="fas fa-plus mr-1"></i> Add</button></div></form></div></div>
                            <div id="editor-tab" class="tab-content hidden">
                                <div id="ide-container">
                                    <aside id="file-sidebar">
                                        <div class="sidebar-header">
                                            <h3>Explorer</h3>
                                             <div class="space-x-1">
                                                <button id="new-file-btn" title="New File" class="sidebar-action-btn">
                                                    <i class="fas fa-file-medical"></i>
                                                </button>
                                                <button id="new-folder-btn" title="New Folder" class="sidebar-action-btn">
                                                    <i class="fas fa-folder-plus"></i>
                                                </button>
                                            </div>
                                        </div>
                                        <div id="file-tree-container"></div>
                                    </aside>
                                    <main id="editor-main-area">
                                        <div id="editor-tabs"></div>
                                        <div id="editor-wrapper">
                                             <div id="editor-placeholder">
                                                <i class="fas fa-code"></i>
                                                <p>Select a file to begin editing, or click the Editor tab again to load.</p>
                                            </div>
                                            <textarea id="code-editor"></textarea>
                                        </div>
                                        <footer id="editor-footer">
                                            <button id="toggle-sidebar-btn" title="Toggle File Explorer">
                                                <i class="fas fa-bars"></i>
                                            </button>
                                            <div class="flex items-center space-x-2">
                                                <button id="download-zip-btn" class="btn-secondary text-white flex items-center space-x-2"><i class="fas fa-file-archive"></i><span>Download .zip</span></button>
                                                <button id="save-file-btn" class="btn-primary text-white">Save Changes</button>
                                            </div>
                                        </footer>
                                    </main>
                                </div>
                            </div>
                            <div id="settings-tab" class="tab-content hidden"><div class="theme-card rounded-2xl p-6"><h3 class="text-xl font-semibold mb-6 flex items-center space-x-2 text-red-400"><i class="fas fa-exclamation-triangle"></i><span>Danger Zone</span></h3><div class="space-y-6"><div class="p-4 rounded-lg bg-slate-900/50 border border-slate-800/50"><div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4"><div><h4 class="font-semibold text-slate-300">Delete Project</h4><p class="text-sm text-slate-500 mt-1">This will permanently delete the project and all data. This action cannot be undone.</p></div><button id="delete-btn" class="bg-gradient-to-r from-red-600 to-pink-600 text-white px-4 py-2 rounded-lg font-semibold whitespace-nowrap hover:opacity-90 transition-opacity"><i class="fas fa-trash-alt mr-1"></i> Delete Project</button></div></div></div></div></div>
                        </div>
                    </div>
                </div>
            </main>
        </div>
    </div>

    <!-- New Floating Action Button Menu -->
    <div id="fab-menu-container" class="hidden fixed bottom-6 right-8 z-40">
        <div class="fab-options absolute bottom-full right-0 mb-4 flex flex-col items-end space-y-4 opacity-0 transform translate-y-2 transition-all duration-300 pointer-events-none">
            <!-- Docs Link -->
            <a href="docs" class="fab-option" title="Docs">
                <span class="font-semibold mr-3">Docs</span>
                <div class="icon-bg bg-gradient-to-r from-purple-500 to-indigo-500">
                    <i class="fas fa-file-alt"></i>
                </div>
            </a>
            <!-- Support Link -->
            <a href="support" class="fab-option" title="Support">
                 <span class="font-semibold mr-3">Support</span>
                <div class="icon-bg bg-gradient-to-r from-cyan-500 to-blue-500">
                    <i class="fas fa-headset"></i>
                </div>
            </a>
        </div>
        <button id="fab-main-btn" class="bg-gradient-to-r from-pink-500 to-orange-500 text-white w-14 h-14 rounded-full flex items-center justify-center shadow-lg transform hover:scale-110 transition-transform focus:outline-none">
            <svg class="w-6 h-6 transition-transform duration-300" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M19 9l-7 7-7-7"></path>
            </svg>
        </button>
    </div>

    <!-- Core libraries that are always needed -->
    <script src="https://cdn.socket.io/4.7.5/socket.io.min.js"></script>
    <script src="https://cdn.jsdelivr.net/npm/ansi-to-html/lib/ansi_to_html.js"></script>
    <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
    
    <script>
        document.addEventListener('DOMContentLoaded', () => {
            // --- LAZY LOADING LOGIC ---
            let codeMirrorLoaded = false;
            let charts = {};
            let analyticsInterval = null;
            const editorTabButton = document.querySelector('button[data-tab="editor-tab"]');

            const loadScript = (src) => {
                return new Promise((resolve, reject) => {
                    const script = document.createElement('script');
                    script.src = src;
                    script.onload = resolve;
                    script.onerror = reject;
                    document.body.appendChild(script);
                });
            };

            const loadCSS = (href) => {
                 return new Promise((resolve, reject) => {
                    const link = document.createElement('link');
                    link.rel = 'stylesheet';
                    link.href = href;
                    link.onload = resolve;
                    link.onerror = reject;
                    document.head.appendChild(link);
                });
            };

            const loadCodeMirror = async () => {
                if (codeMirrorLoaded) return;
                
                const placeholder = document.getElementById('editor-placeholder');
                placeholder.innerHTML = '<i class="fas fa-spinner fa-spin"></i><p>Loading Editor...</p>';

                try {
                    await Promise.all([
                        loadCSS("https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.5/codemirror.min.css"),
                        loadCSS("https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.5/theme/dracula.min.css")
                    ]);

                    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.5/codemirror.min.js");
                    
                    // Load modes sequentially to ensure dependencies are met
                    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.5/mode/xml/xml.min.js");
                    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.5/mode/javascript/javascript.min.js");
                    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.5/mode/css/css.min.js");
                    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.5/mode/python/python.min.js");
                    await loadScript("https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.5/mode/go/go.min.js");

                    codeMirrorLoaded = true;
                    initializeEditor(); // This function will now be called after loading
                } catch (error) {
                    console.error("Failed to load CodeMirror:", error);
                    placeholder.innerHTML = '<i class="fas fa-exclamation-triangle"></i><p>Failed to load editor.</p>';
                }
            };

            // --- MAIN APPLICATION LOGIC ---
            const ansiConverter = typeof AnsiToHtml !== 'undefined' ? new AnsiToHtml({
                fg: '#E2E8F0',
                bg: '#01050f'
            }) : null;
            const BASE_DOMAIN = 'zeeploy.xyz';
            const MAIN_APP_DOMAIN = `www.${BASE_DOMAIN}`;
            const views = {
                app: document.getElementById('app-shell'),
                dashboard: document.getElementById('dashboard-view'),
                repoSelection: document.getElementById('repo-selection-view'),
                details: document.getElementById('details-view')
            };
            const loadingIndicator = document.getElementById('loading-indicator');
            const confirmationModal = document.getElementById('confirmation-modal');
            const subscriptionModal = document.getElementById('subscription-modal');
            const emailPromptModal = document.getElementById('email-prompt-modal');
            const planDetailsModal = document.getElementById('plan-details-modal');
            const createProjectModal = document.getElementById('create-project-modal');
            const manualUploadModal = document.getElementById('manual-upload-modal');
            let confirmCallback = null,
                currentUser = null,
                currentRepo = null,
                allUserRepos = [],
                allDeployments = [],
                socket = null,
                editor = null;

            let openFiles = new Map();
            let activeFilePath = null;
            let currentView = 'dashboard';

            const showNotification = (message, type = 'info', duration = 4000) => {
                const container = document.getElementById('notification-container');
                if (!container) return;
                const notification = document.createElement('div');
                notification.className = `notification ${type}`;
                const icons = {
                    success: 'fa-check-circle',
                    error: 'fa-exclamation-triangle',
                    warning: 'fa-exclamation-circle',
                    info: 'fa-info-circle'
                };
                notification.innerHTML = `<i class="fas ${icons[type]}"></i><span>${message}</span>`;
                container.appendChild(notification);
                
                requestAnimationFrame(() => {
                    notification.classList.add('show');
                });

                setTimeout(() => {
                    notification.classList.remove('show');
                    notification.addEventListener('transitionend', () => notification.remove(), { once: true });
                }, duration);
            };

            const apiFetch = async (url, options = {}) => {
                try {
                    const res = await fetch(url, options);
                    if (res.status === 401) {
                        window.location.href = '/';
                        throw new Error('Unauthorized');
                    }
                    if (res.ok) {
                        const contentType = res.headers.get("content-type");
                        if (contentType && contentType.indexOf("application/json") !== -1) {
                            return res.json();
                        }
                        return res.text();
                    } else {
                        console.error(`API Error: ${res.status} on ${url}`);
                        let errorData;
                        try {
                            errorData = await res.json();
                        } catch (e) {
                           errorData = { error: `HTTP error! Status: ${res.status}` };
                        }
                        if (errorData.error && errorData.error.toLowerCase().includes('trial has expired')) {
                            showSubscriptionModal();
                        }
                        throw new Error(errorData.error || `HTTP error! Status: ${res.status}`);
                    }
                } catch (error) {
                    console.error(`API Fetch Error on ${url}:`, error);
                     if (error.message.toLowerCase().includes('trial has expired')) {
                        showSubscriptionModal();
                    }
                    throw error;
                }
            };

            const api = {
                getUser: () => apiFetch('/api/user'),
                saveEmail: (email) => apiFetch('/api/user/email', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email })
                }),
                getDeployments: () => apiFetch('/api/deployments'),
                getRepos: () => apiFetch('/api/repos'),
                getLogs: (repoName) => apiFetch(`/api/logs/${repoName}`),
                getAnalytics: (repoName) => apiFetch(`/api/deployments/${repoName}/analytics`),
                getVars: (repoName) => apiFetch(`/api/vars/${repoName}`),
                addVar: (repoName, key, value) => apiFetch(`/api/vars/${repoName}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ key, value })
                }),
                deleteDeployment: (repoName) => apiFetch(`/api/deployments/${repoName}`, { method: 'DELETE' }),
                createInvoice: () => apiFetch('/api/create-invoice', { method: 'POST' }),
                checkDomainStatus: (domain) => apiFetch(`/api/check-domain-status/${domain}`),
                updateDomain: (repoName, customDomain) => apiFetch(`/api/deployments/${repoName}/domain`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ customDomain })
                }),
                startDeployment: (data) => apiFetch('/api/deploy', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(data)
                }),
                getFiles: (repoName) => apiFetch(`/api/files/${repoName}`),
                getFileContent: (repoName, filePath) => apiFetch(`/api/files/${repoName}/${filePath}`),
                saveFileContent: (repoName, filePath, content) => apiFetch(`/api/files/${repoName}/${filePath}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain' },
                    body: content
                }),
                createFile: (repoName, newPath) => apiFetch(`/api/files/${repoName}/new-file`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newPath })
                }),
                createFolder: (repoName, newPath) => apiFetch(`/api/files/${repoName}/new-folder`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ newPath })
                }),
                deleteItem: (repoName, itemPath) => apiFetch(`/api/files/${repoName}/delete`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ path: itemPath })
                }),
                downloadZip: (repoName) => `/api/download/${repoName}`
            };

            // --- BATCHED LOG RENDERING ---
            let logQueue = [];
            let isProcessingLogs = false;
            const MAX_LOGS = 1000;

            function processLogQueue() {
                if (logQueue.length === 0) {
                    isProcessingLogs = false;
                    return;
                }
                isProcessingLogs = true;

                const logsBody = document.getElementById('logs-body');
                if (!logsBody) {
                    isProcessingLogs = false;
                    return;
                }

                const isScrolledToBottom = logsBody.scrollHeight - logsBody.clientHeight <= logsBody.scrollTop + 5; // Give a 5px buffer

                const fragment = document.createDocumentFragment();
                const logsToProcess = logQueue.splice(0, logQueue.length); // Process all pending logs in the current batch

                logsToProcess.forEach(log => {
                    const row = document.createElement('div');
                    let type = log.type;
                    const formattedMessage = ansiConverter ? ansiConverter.toHtml(log.message) : log.message;

                    // Auto-detect type if it's generic 'info'
                    if (type === 'info') {
                        if (log.message.includes('Redeploy triggered')) type = 'redeploy';
                        else if (log.message.includes('ERR') || log.message.includes('Error') || log.message.includes('error') || log.message.includes('FAIL') || log.message.includes('failed')) type = 'error';
                        else if (log.message.includes('WARN') || log.message.includes('Warning') || log.message.includes('warning')) type = 'warning';
                        else if (log.message.includes('SUCCESS') || log.message.includes('Success') || log.message.includes('✅') || log.message.includes('🚀') || log.message.includes('complete')) type = 'success';
                        else if (log.message.includes('---') && log.message.includes('DEPLOYMENT')) type = 'deployment';
                    }
                    
                    row.className = `log-line ${type}`;
                    row.innerHTML = `
                        <div class="flex items-start space-x-2">
                            <span class="text-xs text-slate-500 flex-shrink-0 font-mono">[${log.timeStr}]</span>
                            <div class="break-all flex-1">${formattedMessage}</div>
                        </div>
                    `;
                    fragment.appendChild(row);
                });

                logsBody.appendChild(fragment);

                // Trim old logs after adding the new ones
                while (logsBody.children.length > MAX_LOGS) {
                    logsBody.removeChild(logsBody.firstChild);
                }
                
                if (isScrolledToBottom) {
                    logsBody.scrollTop = logsBody.scrollHeight;
                }

                // Schedule the next frame
                requestAnimationFrame(processLogQueue);
            }

            const addLogRow = (message, type = 'info', timestamp = null) => {
                const timeStr = timestamp ? new Date(timestamp).toLocaleTimeString() : new Date().toLocaleTimeString();
                logQueue.push({ message, type, timeStr });
                
                // If a processing loop isn't already running, start one.
                if (!isProcessingLogs) {
                    requestAnimationFrame(processLogQueue);
                }
            };

            const renderLogs = async () => {
                const logsBody = document.getElementById('logs-body');
                if (!logsBody) return;
                logsBody.innerHTML = '';
                addLogRow('📋 Loading previous logs...', 'info');
                try {
                    const data = await api.getLogs(currentRepo.repoName);
                    logsBody.innerHTML = ''; // Clear "loading" message
                    if (data.logs && data.logs.trim()) {
                        data.logs.split('\n').forEach(line => {
                            if (line.trim()) {
                                const timestampMatch = line.match(/^\[([^\]]+)\]/);
                                let logMessage = line;
                                let logTime = null;
                                if (timestampMatch) {
                                    logTime = new Date(timestampMatch[1]);
                                    logMessage = line.substring(timestampMatch[0].length).trim();
                                }
                                addLogRow(logMessage, 'info', logTime);
                            }
                        });
                    } else {
                        addLogRow('📝 No previous logs found.', 'info');
                    }
                } catch (e) {
                    console.error('Error loading logs:', e);
                    addLogRow('❌ Could not load previous logs.', 'error');
                }
            };
            
            // --- SOCKET.IO CONNECTION FIX ---
            const connectToLogStream = () => {
                if (socket) {
                    socket.disconnect();
                }

                if (!currentRepo || !currentRepo.repoName) {
                    addLogRow('⚠️ No repository selected for log streaming.', 'warning');
                    return;
                }

                // This is the crucial fix: ensure all connections from the dashboard
                // use the dedicated path for platform communications.
                socket = io({
                    path: "/platform-socket/",
                    reconnectionAttempts: 5,
                    reconnectionDelay: 2000,
                });

                socket.on('connect', () => {
                    console.log('Connected to log server.');
                    updateConnectionStatus('connected', 'Live');
                    socket.emit('join-room', currentRepo.repoName);
                });

                socket.on('room-joined', (data) => {
                    addLogRow(`📡 Joined deployment room for ${data.repoName}`, 'info');
                });

                socket.on('deployment-status', (data) => {
                    addLogRow(`📊 Current deployment status: ${data.status}`, 'info');
                    updateStatusUI(data.status);
                });

                socket.on('log', (data) => {
                    addLogRow(data.log, 'info', data.timestamp);
                });

                socket.on('deployment-success', (data) => {
                    showNotification('🎉 Deployment completed successfully!', 'success');
                    addLogRow(data.log, 'success');
                    if (data.deployment) {
                        currentRepo = { ...currentRepo, ...data.deployment };
                    }
                    updateStatusUI('running');
                });

                socket.on('deployment-failed', (data) => {
                    const errorMessage = data.error || data.log || '';
                    if (errorMessage.includes("Start command is required")) {
                        showNotification('Unsupported project or missing start command. Supported: Node.js, Python, Go, PHP, Static. For others, provide a start command.', 'warning', 8000);
                        addLogRow('⚠️ ' + errorMessage, 'warning');
                    } else {
                        showNotification(`❌ Deployment failed: ${errorMessage}`, 'error');
                        addLogRow(errorMessage, 'error');
                    }
                    updateStatusUI('failed');
                });

                socket.on('disconnect', () => {
                    console.log('Disconnected from log server.');
                    updateConnectionStatus('disconnected', 'Disconnected');
                });
                
                socket.on('connect_error', () => {
                    console.error('Connection to log server failed.');
                    updateConnectionStatus('error', 'Connection Failed');
                });
            };

            const startDeployment = async (repoUrl, repoName, buildCommand, startCommand, customDomain) => {
                navigateTo('details');
                _showTab('deploy-logs-tab');

                const deployBtn = document.getElementById('deploy-redeploy-btn');
                deployBtn.disabled = true;
                deployBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Deploying...';
                
                addLogRow('🚀 STARTING DEPLOYMENT', 'deployment');
                updateStatusUI('deploying');

                try {
                    if (socket) socket.disconnect();

                    // This is the second crucial fix, ensuring the socket connection
                    // for a new deployment also uses the correct, dedicated path.
                    socket = io({ 
                        path: "/platform-socket/",
                        reconnectionAttempts: 5, 
                        reconnectionDelay: 2000 
                    });

                    await new Promise((resolve, reject) => {
                        const timeout = setTimeout(() => reject(new Error('Socket connection timeout')), 5000);
                        
                        socket.on('connect', () => {
                            clearTimeout(timeout);
                            console.log('Connected to log server.');
                            updateConnectionStatus('connected', 'Live');
                            socket.emit('join-room', repoName);
                            addLogRow('📡 Connected to deployment logs', 'info');
                            resolve();
                        });

                        socket.on('connect_error', (error) => {
                            clearTimeout(timeout);
                            reject(error);
                        });
                    });

                    socket.on('log', (data) => addLogRow(data.log, 'info', data.timestamp));
                    socket.on('deployment-success', (data) => {
                        showNotification('🎉 Deployment completed successfully!', 'success');
                        addLogRow(data.log, 'success');
                        if (data.deployment) {
                            currentRepo = { ...currentRepo, ...data.deployment };
                            const index = allDeployments.findIndex(d => d._id === currentRepo._id);
                            if (index !== -1) allDeployments[index] = currentRepo;
                            else allDeployments.push(currentRepo);
                            updateStatusUI('running');
                            renderLiveUrls();
                        }
                        deployBtn.disabled = false;
                        deployBtn.innerHTML = '<i class="fas fa-sync-alt mr-2"></i> Save & Redeploy';
                    });
                    socket.on('deployment-failed', (data) => {
                        const errorMessage = data.error || data.log || '';
                        if (errorMessage.includes("Start command is required")) {
                            showNotification('Unsupported project or missing start command. Supported: Node.js, Python, Go, PHP, Static. For others, provide a start command.', 'warning', 8000);
                            addLogRow('⚠️ ' + errorMessage, 'warning');
                        } else {
                            showNotification(`❌ Deployment failed: ${errorMessage}`, 'error');
                            addLogRow(errorMessage, 'error');
                        }
                        updateStatusUI('failed');
                        deployBtn.disabled = false;
                        deployBtn.innerHTML = '<i class="fas fa-sync-alt mr-2"></i> Save & Redeploy';
                    });
                    socket.on('disconnect', () => updateConnectionStatus('disconnected', 'Disconnected'));
                    socket.on('connect_error', () => updateConnectionStatus('error', 'Connection Failed'));

                    addLogRow('📋 Starting deployment process...', 'info');
                    await api.startDeployment({ repoUrl, repoName, buildCommand, startCommand, customDomain });
                    addLogRow('✅ Deployment request submitted successfully', 'success');
                    
                } catch (error) {
                    console.error('Deployment error:', error);
                    showNotification(`Error starting deployment: ${error.message}`, 'error');
                    addLogRow(`❌ Error starting deployment: ${error.message}`, 'error');
                    deployBtn.disabled = false;
                    deployBtn.innerHTML = '<i class="fas fa-sync-alt mr-2"></i> Save & Redeploy';
                    updateStatusUI('failed');
                    if (socket) {
                        socket.disconnect();
                        socket = null;
                    }
                }
            };
            // --- END OF FIX ---
            
             const destroyCharts = () => {
                if (analyticsInterval) {
                    clearInterval(analyticsInterval);
                    analyticsInterval = null;
                }
                Object.values(charts).forEach(chart => {
                    if (chart && typeof chart.destroy === 'function') {
                        chart.destroy();
                    }
                });
                charts = {};
            };

            const _displayView = (viewName) => {
                if (viewName !== 'details') {
                    destroyCharts();
                }
                if (socket) {
                    socket.disconnect();
                    socket = null;
                }
                
                Object.keys(views).forEach(key => {
                    if (key !== 'app' && views[key]) views[key].classList.add('hidden');
                });
                
                if (views[viewName]) {
                    views[viewName].classList.remove('hidden');
                } else {
                    views.dashboard.classList.remove('hidden'); // Fallback
                }
                
                // Logic to show/hide floating action button
                const fabMenu = document.getElementById('fab-menu-container');
                if (fabMenu) {
                    if (viewName === 'dashboard') {
                        fabMenu.classList.remove('hidden');
                    } else {
                        fabMenu.classList.add('hidden');
                        fabMenu.classList.remove('open'); // Close menu when leaving dashboard
                    }
                }

                currentView = viewName;
                loadingIndicator.classList.add('hidden');
            };

            const navigateTo = (viewName, replace = false) => {
                if (currentView === viewName && !replace) return;
                _displayView(viewName);
                const state = { view: viewName };
                const url = `#${viewName}`;
                if (replace) {
                    history.replaceState(state, '', url);
                } else {
                    history.pushState(state, '', url);
                }
            };

            const updateCharts = (analyticsData) => {
                if (!charts.cpu || !charts.memory) {
                    return; // Don't update if charts aren't initialized
                }

                charts.cpu.data.labels = analyticsData.cpu.labels;
                charts.cpu.data.datasets[0].data = analyticsData.cpu.data;
                charts.cpu.update();

                charts.memory.data.labels = analyticsData.memory.labels;
                charts.memory.data.datasets[0].data = analyticsData.memory.data;
                charts.memory.update();
            };

            const startLiveAnalyticsUpdates = () => {
                if (analyticsInterval) clearInterval(analyticsInterval);
                analyticsInterval = setInterval(async () => {
                    try {
                        if (currentRepo && currentRepo.repoName && currentView === 'details' && !document.getElementById('analytics-tab').classList.contains('hidden')) {
                             const data = await api.getAnalytics(currentRepo.repoName);
                             updateCharts(data);
                        } else {
                            clearInterval(analyticsInterval);
                            analyticsInterval = null;
                        }
                    } catch (error) {
                        console.error("Failed to fetch live analytics:", error);
                    }
                }, 10000); // Fetch every 10 seconds
            };
            
            const renderAnalyticsCharts = (analyticsData) => {
                destroyCharts(); 

                const createChart = (ctx, label, data, labels, color) => {
                    return new Chart(ctx, {
                        type: 'line',
                        data: {
                            labels: labels,
                            datasets: [{
                                label: label,
                                data: data,
                                borderColor: color,
                                backgroundColor: `${color}33`,
                                fill: true,
                                tension: 0.4
                            }]
                        },
                        options: {
                            responsive: true,
                            plugins: { legend: { display: false } },
                            scales: {
                                x: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(255,255,255,0.1)' } },
                                y: { beginAtZero: true, ticks: { color: '#94a3b8' }, grid: { color: 'rgba(255,255,255,0.1)' } }
                            }
                        }
                    });
                };

                charts.cpu = createChart(document.getElementById('cpu-chart').getContext('2d'), 'CPU (%)', analyticsData.cpu.data, analyticsData.cpu.labels, '#F472B6');
                charts.memory = createChart(document.getElementById('memory-chart').getContext('2d'), 'Memory (MB)', analyticsData.memory.data, analyticsData.memory.labels, '#38bdf8');
            };

            const loadAndRenderAnalytics = async () => {
                const analyticsContent = document.getElementById('analytics-content');
                analyticsContent.innerHTML = '<div class="flex justify-center items-center h-64"><div class="animate-spin rounded-full h-12 w-12 border-4 border-violet-500 border-t-transparent"></div></div>';

                try {
                    const data = await api.getAnalytics(currentRepo.repoName);
                    
                    analyticsContent.innerHTML = `
                        <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
                            <div class="theme-card rounded-2xl p-6">
                                <h3 class="text-xl font-semibold mb-4">CPU Usage (%)</h3>
                                <div><canvas id="cpu-chart"></canvas></div>
                            </div>
                            <div class="theme-card rounded-2xl p-6">
                                <h3 class="text-xl font-semibold mb-4">Memory Usage (MB)</h3>
                                <div><canvas id="memory-chart"></canvas></div>
                            </div>
                        </div>
                        <p class="text-center text-slate-500 mt-6 text-sm">Displaying live resource usage. CPU and Memory update every 10 seconds.</p>
                    `;
                    renderAnalyticsCharts(data);
                    startLiveAnalyticsUpdates();
                } catch (error) {
                    analyticsContent.innerHTML = `<div class="text-center text-red-400 p-8 theme-card rounded-2xl">${error.message}</div>`;
                }
            };

            const renderLiveUrls = () => {
                const liveUrlContainer = document.getElementById('live-url-container');
                liveUrlContainer.innerHTML = '';
                if (currentRepo.subdomain) {
                    const previewUrl = `https://${currentRepo.subdomain}.${BASE_DOMAIN}`;
                    liveUrlContainer.innerHTML += `<div><label class="text-sm font-medium text-slate-300">Preview URL</label><div class="flex items-center space-x-2 mt-1"><input type="text" value="${previewUrl}" readonly class="input-field w-full px-3 py-2 rounded-lg text-sm text-slate-300"><a href="${previewUrl}" target="_blank" class="flex-shrink-0 btn-secondary text-white px-3 py-2 rounded-lg text-sm"><i class="fas fa-external-link-alt"></i></a></div></div>`;
                    if (currentRepo.customDomain) {
                        const customUrl = `https://${currentRepo.customDomain}`;
                        liveUrlContainer.innerHTML += `<div><label class="text-sm font-medium text-slate-300">Custom Domain</label><div class="flex items-center space-x-2 mt-1"><input type="text" value="${customUrl}" readonly class="input-field w-full px-3 py-2 rounded-lg text-sm text-slate-300"><a href="${customUrl}" target="_blank" class="flex-shrink-0 btn-secondary text-white px-3 py-2 rounded-lg text-sm"><i class="fas fa-external-link-alt"></i></a></div></div>`;
                    }
                    liveUrlContainer.classList.remove('hidden');
                } else {
                    liveUrlContainer.classList.add('hidden');
                }
            };

            const showDetailsView = async (deployment) => {
                currentRepo = deployment;
                sessionStorage.setItem('currentRepoName', deployment.repoName);
                navigateTo('details');
                
                document.getElementById('details-repo-name').textContent = currentRepo.repoName;
                document.getElementById('build-command-input').value = currentRepo.buildCommand || '';
                document.getElementById('start-command-input').value = currentRepo.startCommand || '';
                document.getElementById('custom-domain-input').value = currentRepo.customDomain || '';
                document.getElementById('deploy-redeploy-btn').innerHTML = '<i class="fas fa-sync-alt mr-2"></i> Save & Redeploy';
                updateStatusUI(deployment.status);
                document.getElementById('service-card-container').innerHTML = `<h3 class="font-semibold text-lg">${currentRepo.repoName}</h3><p class="text-sm text-slate-400 capitalize">${currentRepo.status}</p>`;
                
                const cnameTarget = document.getElementById('cname-target-text');
                const instructionalUrl = document.getElementById('instructional-preview-url');

                if (currentRepo.subdomain) {
                    const previewUrl = `${currentRepo.subdomain}.${BASE_DOMAIN}`;
                    if (cnameTarget) cnameTarget.textContent = previewUrl;
                    if (instructionalUrl) instructionalUrl.textContent = previewUrl;
                } else {
                    if (cnameTarget) cnameTarget.textContent = MAIN_APP_DOMAIN;
                    if (instructionalUrl) instructionalUrl.textContent = `your preview URL (e.g., ${MAIN_APP_DOMAIN})`;
                }

                renderLiveUrls();
                if (currentRepo.customDomain) checkDomainStatus(currentRepo.customDomain);
                else document.getElementById('domain-status-indicator').innerHTML = '';
                
                _showTab('deploy-logs-tab');
                await renderEnvVars();
                await renderLogs();
                setTimeout(connectToLogStream, 1000);
                
                resetIde();
            };

            const _showTab = (tabId) => {
                document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
                document.querySelectorAll('.tab-button').forEach(t => t.classList.remove('active'));
                const tabContent = document.getElementById(tabId);
                if (tabContent) tabContent.classList.remove('hidden');
                const tabButton = document.querySelector(`[data-tab="${tabId}"]`);
                if (tabButton) tabButton.classList.add('active');
            };

            const showTab = (tabId) => {
                if (analyticsInterval) {
                    clearInterval(analyticsInterval);
                    analyticsInterval = null;
                }
                _showTab(tabId);
                if (tabId === 'deploy-logs-tab') {
                    setTimeout(createConnectionStatusIndicator, 100);
                }
                 if (tabId === 'analytics-tab') {
                    loadAndRenderAnalytics();
                }
                if (tabId === 'editor-tab' && !codeMirrorLoaded) {
                    loadCodeMirror().then(() => {
                        // This ensures loadEditor logic runs after CM is fully loaded
                        if (editor) loadEditorFileSystem();
                    });
                } else if (tabId === 'editor-tab' && editor) {
                    // If already loaded, just refresh and load files
                    setTimeout(() => editor.refresh(), 1);
                    loadEditorFileSystem();
                }
            };

            const createConnectionStatusIndicator = () => {
                const logsContainer = document.querySelector('#deploy-logs-tab .relative.h-\\[60vh\\]');
                if (logsContainer && !document.getElementById('connection-status')) {
                    const statusDiv = document.createElement('div');
                    statusDiv.id = 'connection-status';
                    statusDiv.className = 'text-xs text-center py-2 border-t border-slate-700 absolute bottom-0 left-0 right-0 bg-black/50 backdrop-blur-sm';
                    statusDiv.innerHTML = '<span class="text-slate-500">Awaiting connection...</span>';
                    logsContainer.appendChild(statusDiv);
                }
            };

            const updateConnectionStatus = (status, message) => {
                let statusDiv = document.getElementById('connection-status');
                if (!statusDiv) {
                    createConnectionStatusIndicator();
                    statusDiv = document.getElementById('connection-status');
                    if(!statusDiv) return;
                }
                let iconClass = 'fas fa-circle';
                let colorClass = 'text-slate-500';
                switch (status) {
                    case 'connected': iconClass = 'fas fa-circle'; colorClass = 'text-green-400 animate-pulse'; break;
                    case 'connecting': iconClass = 'fas fa-spinner fa-spin'; colorClass = 'text-yellow-400'; break;
                    case 'disconnected': iconClass = 'fas fa-circle'; colorClass = 'text-red-400'; break;
                    case 'error': iconClass = 'fas fa-exclamation-triangle'; colorClass = 'text-red-400'; break;
                }
                statusDiv.innerHTML = `<span class="${colorClass}"><i class="${iconClass} mr-1"></i>${message}</span>`;
            };
            
            const animateModalIn = (modalContent) => {
                if (!modalContent) return;
                modalContent.parentElement.classList.remove('hidden');
                requestAnimationFrame(() => {
                    modalContent.classList.remove('scale-95', 'opacity-0');
                    modalContent.classList.add('scale-100', 'opacity-100');
                });
            };
            const animateModalOut = (modalContent) => {
                if (!modalContent) return;
                modalContent.classList.remove('scale-100', 'opacity-100');
                modalContent.classList.add('scale-95', 'opacity-0');
                modalContent.addEventListener('transitionend', () => {
                    modalContent.parentElement.classList.add('hidden');
                }, { once: true });
            };

            const showConfirmationModal = (title, message, onConfirm) => {
                const modalContent = document.getElementById('modal-content');
                document.getElementById('modal-title').textContent = title;
                document.getElementById('modal-message').textContent = message;

                const confirmBtn = document.getElementById('modal-confirm-btn');
                const cancelBtn = document.getElementById('modal-cancel-btn');
                const overlay = confirmationModal.querySelector('.bg-black\\/70');

                // Clone and replace to remove any old listeners, preventing bugs
                const newConfirmBtn = confirmBtn.cloneNode(true);
                confirmBtn.parentNode.replaceChild(newConfirmBtn, confirmBtn);

                const newCancelBtn = cancelBtn.cloneNode(true);
                cancelBtn.parentNode.replaceChild(newCancelBtn, cancelBtn);

                const handleConfirm = () => {
                    if (onConfirm) {
                        onConfirm();
                    }
                    hideModal(confirmationModal); // Always hide after action
                };

                const handleCancel = () => {
                    hideModal(confirmationModal);
                };

                // Add fresh, single-use listeners
                newConfirmBtn.addEventListener('click', handleConfirm, { once: true });
                newCancelBtn.addEventListener('click', handleCancel, { once: true });
                overlay.addEventListener('click', handleCancel, { once: true });

                animateModalIn(modalContent);
            };
            
            const showSubscriptionModal = () => {
                const expiredMessage = document.getElementById('trial-expired-message');
                if (currentUser && currentUser.subscriptionStatus === 'inactive') {
                    expiredMessage.classList.remove('hidden');
                } else {
                    expiredMessage.classList.add('hidden');
                }
                animateModalIn(document.getElementById('subscription-modal-content'));
            };

            const showEmailPromptModal = () => animateModalIn(document.getElementById('email-prompt-modal-content'));
            const showCreateProjectModal = () => animateModalIn(document.getElementById('create-project-modal-content'));
            const showPlanDetailsModal = (status) => {
                const modalContent = document.getElementById('plan-details-modal-content');
                const title = document.getElementById('plan-modal-title');
                const featuresList = document.getElementById('plan-modal-features');
                featuresList.innerHTML = '';
                if (status === 'trial') {
                    title.textContent = 'Trial Plan Details';
                    featuresList.innerHTML = `
                        <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span>Supports <strong>Node.js, Python, Go, PHP, Static</strong></span></li>
                        <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span>Deploy up to <strong>1 application</strong></span></li>
                        <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span>Community support</span></li>`;
                } else {
                    title.textContent = 'Pro Plan Details';
                    featuresList.innerHTML = `
                        <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span>Supports <strong>Node.js, Python, Go, PHP, Static</strong></span></li>
                        <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span>Deploy up to <strong>5 applications</strong></span></li>
                        <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span><strong>No usage limits</strong></span></li>
                        <li class="flex items-center"><i class="fas fa-check-circle text-emerald-400 mr-3"></i><span><strong>Pro support</strong> from admin</span></li>`;
                }
                animateModalIn(modalContent);
            };
            const hideModal = (modal) => {
                if (!modal) return;
                const modalContent = modal.querySelector('div[id$="-content"]');
                animateModalOut(modalContent);
                if (modal.id === 'confirmation-modal') confirmCallback = null;
            };
            
            const getLanguageIcon = (language) => {
                const lang = (language || 'unknown').toLowerCase();
                const icons = { 
                    nodejs: 'fab fa-node-js text-green-500', 
                    python: 'fab fa-python text-blue-500', 
                    java: 'fab fa-java text-red-500', 
                    go: 'fab fa-golang text-cyan-400', 
                    php: 'fab fa-php text-purple-400',
                    unknown: 'fas fa-code text-gray-400', 
                    static: 'fas fa-file-code text-indigo-400' 
                };
                return `<i class="${icons[lang] || icons.unknown}"></i>`;
            };
            const formatDate = (dateString) => new Date(dateString).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

            const renderDeployments = (deploymentsToRender) => {
                const grid = document.getElementById('deployments-grid');
                if (!grid) return;
                grid.innerHTML = '';
                if (deploymentsToRender.length === 0 && currentUser.subscriptionStatus !== 'inactive') {
                    grid.innerHTML = `<div class="theme-card rounded-2xl p-8 text-center col-span-full flex flex-col items-center justify-center h-64"><div class="w-16 h-16 rounded-full bg-slate-800/50 flex items-center justify-center mb-4"><i class="fas fa-cloud-upload-alt text-2xl text-slate-400"></i></div><h3 class="text-lg font-semibold text-white mb-2">No Projects Found</h3><p class="text-slate-400 mb-4">You have no projects deployed yet.</p><button id="new-deployment-empty-btn" class="btn-primary text-white px-6 py-2 rounded-lg font-semibold">New Project</button></div>`;
                    document.getElementById('new-deployment-empty-btn').addEventListener('click', handleNewDeploymentClick);
                    return;
                }
                deploymentsToRender.forEach((dep, index) => {
                    const card = document.createElement('div');
                    card.className = `theme-card rounded-2xl p-6 cursor-pointer`;
                    card.style.animation = `fadeIn 0.6s ease-out ${index * 0.1}s forwards`;
                    card.style.opacity = 0;
                    const status = dep.status || 'unknown';
                    const statusClass = `status-${status.toLowerCase()}`;
                    let statusIcon = 'fa-circle-question';
                    switch (status) {
                        case 'running': statusIcon = 'fa-circle-check'; break;
                        case 'paused': statusIcon = 'fa-circle-pause'; break;
                        case 'failed': statusIcon = 'fa-circle-exclamation'; break;
                        case 'deploying': statusIcon = 'fa-circle-notch fa-spin'; break;
                    }
                    const previewUrl = dep.subdomain ? `https://${dep.subdomain}.${BASE_DOMAIN}` : '#';
                    const liveUrl = dep.customDomain ? `https://${dep.customDomain}` : previewUrl;
                    const displayUrl = dep.customDomain || `${dep.subdomain}.${BASE_DOMAIN}`;
                    card.innerHTML = `<div class="h-full flex flex-col"><div class="flex justify-between items-start mb-4"><div><h3 class="text-lg font-semibold text-white">${dep.repoName}</h3><a href="${liveUrl}" target="_blank" class="text-xs text-cyan-400 hover:underline break-all">${displayUrl}</a></div><div class="status-badge ${statusClass} flex-shrink-0"><i class="fas ${statusIcon} mr-1"></i>${status.charAt(0).toUpperCase() + status.slice(1)}</div></div><div class="mt-auto flex justify-between items-center text-xs text-slate-400"><span>${getLanguageIcon(dep.language)} ${dep.language || 'unknown'}</span><span>${formatDate(dep.createdAt)}</span></div></div>`;
                    card.addEventListener('click', () => showDetailsView(dep));
                    grid.appendChild(card);
                });
            };

            const fetchAndRenderDashboard = async () => {
                navigateTo('dashboard');
                const grid = document.getElementById('deployments-grid');
                if (!grid) return;
                grid.innerHTML = `<div class="col-span-full flex justify-center items-center h-64"><div class="animate-spin rounded-full h-12 w-12 border-4 border-violet-500 border-t-transparent"></div></div>`;
                try {
                    allDeployments = await api.getDeployments();
                    renderDeployments(allDeployments);
                } catch (e) {
                     if (!e.message.toLowerCase().includes('trial has expired')) {
                        grid.innerHTML = `<div class="theme-card rounded-2xl p-6 text-center col-span-full"><p class="text-red-400">Could not load deployments.</p></div>`;
                    } else {
                        grid.innerHTML = `<div class="theme-card rounded-2xl p-8 text-center col-span-full flex flex-col items-center justify-center h-64"><div class="w-16 h-16 rounded-full bg-slate-800/50 flex items-center justify-center mb-4"><i class="fas fa-lock text-2xl text-yellow-400"></i></div><h3 class="text-lg font-semibold text-white mb-2">Upgrade to Pro</h3><p class="text-slate-400">Your trial has expired. Please upgrade to manage your projects.</p></div>`;
                    }
                }
            };

            const handleNewDeploymentClick = () => {
                showCreateProjectModal();
            };

            const handleConnectGitHub = () => {
                hideModal(createProjectModal);
                if (currentUser && currentUser.githubId) {
                    renderRepoSelection();
                } else {
                    window.location.href = '/auth/github';
                }
            };

            const renderRepoSelection = async () => {
                if (currentUser.subscriptionStatus !== 'active' && allDeployments.length >= 1) {
                    showNotification('Upgrade to deploy more projects.', 'warning');
                    showSubscriptionModal();
                    return;
                }
                if (currentUser.subscriptionStatus === 'active' && allDeployments.length >= 5) {
                    showNotification('You have reached the maximum number of deployments for the Pro plan.', 'warning');
                    return;
                }
                navigateTo('repoSelection');
                const list = document.getElementById('repos-list');
                list.innerHTML = '<li class="px-4 py-6 text-center text-slate-400"><i class="fas fa-spinner fa-spin mr-2"></i>Loading repositories...</li>';
                try {
                    allUserRepos = await api.getRepos();
                    displayFilteredRepos('');
                } catch (e) {
                     if (!e.message.toLowerCase().includes('trial has expired')) {
                        list.innerHTML = '<li class="px-4 py-6 text-center text-red-400">Error fetching repositories.</li>';
                    } else {
                         list.innerHTML = '<li class="px-4 py-6 text-center text-yellow-400">Your trial has expired. Please upgrade to access your repositories.</li>';
                    }
                }
            };

            const displayFilteredRepos = (searchTerm) => {
                const list = document.getElementById('repos-list');
                list.innerHTML = '';
                const filtered = allUserRepos.filter(repo => repo.name.toLowerCase().includes(searchTerm.toLowerCase()));
                if (filtered.length === 0) {
                    list.innerHTML = '<li class="px-4 py-6 text-center text-slate-400">No repositories match your search.</li>';
                    return;
                }
                filtered.forEach(repo => {
                    const li = document.createElement('li');
                    li.className = 'px-4 py-4 hover:bg-slate-800/30 transition-colors';
                    const language = repo.language || 'Unknown';
                    li.innerHTML = `<div class="flex items-center justify-between"><span class="font-medium">${repo.name}</span><button class="deploy-repo-btn btn-secondary flex items-center space-x-2 text-slate-300 px-3 py-2 rounded-md text-sm" data-url="${repo.clone_url}" data-name="${repo.name}" data-language="${language}"><span>Deploy</span></button></div>`;
                    list.appendChild(li);
                });
            };

           const showDeployConfigView = (repoUrl, repoName, language) => {
                currentRepo = { 
                    repoUrl, 
                    repoName, 
                    status: 'new', 
                    customDomain: null, 
                    subdomain: null, 
                    buildCommand: null, 
                    startCommand: null 
                };
                
                navigateTo('details');
                document.getElementById('details-repo-name').textContent = repoName;
                document.getElementById('service-card-container').innerHTML = `<h3 class="font-semibold">${repoName}</h3><p class="text-sm text-slate-400">New Deployment</p>`;
                
                const buildInput = document.getElementById('build-command-input');
                const startInput = document.getElementById('start-command-input');
                
                buildInput.value = '';
                startInput.value = '';
                
                const lang = language ? language.toLowerCase() : 'unknown';

                switch(lang) {
                    case 'javascript':
                    case 'typescript':
                    case 'node':
                        buildInput.placeholder = 'e.g., npm install && npm run build';
                        startInput.placeholder = 'e.g., npm start';
                        buildInput.value = 'npm install';
                        startInput.value = 'npm start';
                        break;
                    case 'python':
                        buildInput.placeholder = 'e.g., pip install -r requirements.txt';
                        startInput.placeholder = 'e.g., python app.py';
                        buildInput.value = 'pip install -r requirements.txt';
                        startInput.value = 'python main.py';
                        break;
                    case 'go':
                        buildInput.placeholder = 'e.g., go build ./...';
                        startInput.placeholder = 'e.g., ./your-executable-name';
                        buildInput.value = 'go build -o main .';
                        startInput.value = './main';
                        break;
                    case 'php':
                         buildInput.placeholder = 'e.g., composer install';
                         startInput.placeholder = 'Auto-detected by Zeeploy';
                         buildInput.value = 'composer install';
                         startInput.value = ''; // Backend will handle this
                        break;
                    case 'html': // for static sites
                         buildInput.placeholder = 'No build command needed';
                         startInput.placeholder = 'Auto-detected by Zeeploy';
                         buildInput.value = '';
                         startInput.value = '';
                        break;
                    default: // This will catch 'unknown' and others
                         buildInput.placeholder = 'e.g., npm install && npm run build';
                         startInput.placeholder = 'e.g., npm start or node index.js';
                         buildInput.value = ''; // Leave empty for user to fill
                         startInput.value = ''; // Leave empty for user to fill
                         break;
                }

                const deployBtn = document.getElementById('deploy-redeploy-btn');
                deployBtn.innerHTML = '<i class="fas fa-rocket mr-2"></i> Deploy Now';
                deployBtn.disabled = false;
                document.getElementById('live-url-container').classList.add('hidden');
                document.getElementById('domain-status-indicator').innerHTML = '';
                
                document.getElementById('cname-target-text').textContent = MAIN_APP_DOMAIN;

                _showTab('build-settings-tab');
                document.getElementById('env-vars-list').innerHTML = '<div class="text-center py-4 text-slate-500">No environment variables set.</div>';
                document.getElementById('logs-body').innerHTML = '<div class="text-sm font-mono text-slate-400 p-2">Ready to deploy. Configure settings and click Deploy Now.</div>';
            };

            const checkDomainStatus = async (domain) => {
                const statusIndicator = document.getElementById('domain-status-indicator');
                statusIndicator.innerHTML = `<span class="text-xs text-slate-400 flex items-center"><i class="fas fa-spinner fa-spin mr-2"></i>Checking...</span>`;
                try {
                    const { overall } = await api.checkDomainStatus(domain);
                    let statusText = '', statusColor = '', statusIcon = '';
                    switch (overall) {
                        case 'live': statusText = 'Live'; statusColor = 'text-green-400'; statusIcon = 'fa-check-circle'; break;
                        case 'ssl_pending': statusText = 'SSL Pending'; statusColor = 'text-yellow-400'; statusIcon = 'fa-exclamation-circle'; break;
                        case 'dns_pending': statusText = 'DNS Pending'; statusColor = 'text-yellow-400'; statusIcon = 'fa-exclamation-circle'; break;
                        case 'not_configured': statusText = 'Not Configured'; statusColor = 'text-gray-400'; statusIcon = 'fa-circle-question'; break;
                        default: statusText = 'Error'; statusColor = 'text-red-400'; statusIcon = 'fa-times-circle';
                    }
                    statusIndicator.innerHTML = `<span class="text-xs ${statusColor} font-semibold flex items-center"><i class="fas ${statusIcon} mr-2"></i>${statusText}</span>`;
                } catch (e) {
                    statusIndicator.innerHTML = `<span class="text-xs text-red-400 font-semibold flex items-center"><i class="fas fa-times-circle mr-2"></i>Error</span>`;
                }
            };

            const customDomainInput = document.getElementById('custom-domain-input');
            let debounceTimeout;
            if (customDomainInput) {
                customDomainInput.addEventListener('input', () => {
                    clearTimeout(debounceTimeout);
                    const domain = customDomainInput.value.trim();
                    if (domain.length > 0) {
                        debounceTimeout = setTimeout(() => checkDomainStatus(domain), 500);
                    } else {
                        document.getElementById('domain-status-indicator').innerHTML = '';
                    }
                });
            }
            
            const updateStatusUI = (status) => {
                const statusIndicator = document.getElementById('deploy-status-indicator');
                if (!statusIndicator) return;
                let statusColorClass = '', statusMessage = '', statusIcon = '';
                const s = (status || 'unknown').toLowerCase();
                switch (s) {
                    case 'running': statusColorClass = 'text-green-400'; statusMessage = 'Running'; statusIcon = 'fa-circle-check'; break;
                    case 'paused': statusColorClass = 'text-yellow-400'; statusMessage = 'Paused'; statusIcon = 'fa-circle-pause'; break;
                    case 'failed': statusColorClass = 'text-red-400'; statusMessage = 'Failed'; statusIcon = 'fa-circle-exclamation'; break;
                    case 'deploying': statusColorClass = 'text-cyan-400'; statusMessage = 'Deploying'; statusIcon = 'fa-circle-notch fa-spin'; break;
                    default: statusColorClass = 'text-gray-400'; statusMessage = 'Unknown'; statusIcon = 'fa-circle-question';
                }
                statusIndicator.innerHTML = `<span class="${statusColorClass} mr-2"><i class="fas ${statusIcon}"></i></span><span class="text-slate-300">${statusMessage}</span>`;
            };
            
            const renderEnvVars = async () => {
                const list = document.getElementById('env-vars-list');
                if (!list) return;
                list.innerHTML = '<div class="text-center py-4 text-slate-500">Loading variables...</div>';
                try {
                    const vars = await api.getVars(currentRepo.repoName);
                    list.innerHTML = '';
                    if (vars.length === 0) {
                        list.innerHTML = '<div class="text-center py-4 text-slate-500">No environment variables set.</div>';
                        return;
                    }
                    vars.forEach(v => {
                        const div = document.createElement('div');
                        div.className = 'grid grid-cols-12 gap-4 items-center p-3 rounded-lg bg-slate-900/50';
                        div.innerHTML = `<div class="col-span-5 font-mono text-sm">${v.key}</div><div class="col-span-5 font-mono text-sm">••••••••</div><div class="col-span-2 flex justify-end"><button class="text-slate-400 hover:text-red-400 p-1"><i class="fas fa-trash-alt text-xs"></i></button></div>`;
                        list.appendChild(div);
                    });
                } catch (e) {
                    list.innerHTML = '<div class="text-center py-4 text-red-400">Error loading variables</div>';
                }
            };

            const handleDelete = () => {
                showConfirmationModal('Delete Project?', `This will permanently delete ${currentRepo.repoName}.`, () => {
                    // Optimistically update the UI for a faster user experience
                    const repoNameToDelete = currentRepo.repoName;
                    
                    // 1. Immediately remove the project from the local array
                    allDeployments = allDeployments.filter(d => d._id !== currentRepo._id);
                    // 2. Re-render the dashboard with the project gone
                    renderDeployments(allDeployments);
                    // 3. Navigate back to the main dashboard view
                    navigateTo('dashboard');
                    
                    // 4. Send the delete request to the server in the background
                    api.deleteDeployment(repoNameToDelete)
                        .then(() => {
                            // The server will handle the slow cleanup. The UI is already updated.
                            showNotification(`Deletion of '${repoNameToDelete}' has started.`, 'info');
                        })
                        .catch(e => {
                            // If the initial request fails, show an error and refresh to get the real state back.
                            showNotification(`Failed to start deletion: ${e.message}`, 'error');
                            // Refresh the dashboard to undo the optimistic update
                            fetchAndRenderDashboard();
                        });
                });
            };

            // --- IDE FUNCTIONS ---
            const initializeEditor = () => {
                if (editor) return; // Already initialized
                editor = CodeMirror.fromTextArea(document.getElementById('code-editor'), {
                    lineNumbers: true,
                    theme: 'dracula',
                    mode: 'javascript'
                });
                // After initializing, load the file system for the current view
                loadEditorFileSystem();
            };

            const resetIde = () => {
                openFiles.clear();
                activeFilePath = null;
                document.getElementById('editor-tabs').innerHTML = '';
                const placeholder = document.getElementById('editor-placeholder');
                if (placeholder) {
                    placeholder.style.display = 'flex';
                    placeholder.innerHTML = '<i class="fas fa-code"></i><p>Select a file from the explorer to begin editing.</p>';
                }
                if(editor) editor.setValue('');
            }

            const loadEditorFileSystem = async () => {
                if (!editor) {
                    // This can happen if the tab is switched before CM is loaded.
                    // The `showTab` function will handle calling this again after load.
                    return;
                }
                const fileTreeContainer = document.getElementById('file-tree-container');
                fileTreeContainer.innerHTML = '<p class="text-slate-400 p-2">Loading files...</p>';
                try {
                    const files = await api.getFiles(currentRepo.repoName);
                    renderFileTree(files, fileTreeContainer);
                } catch (error) {
                    fileTreeContainer.innerHTML = '<p class="text-red-400 p-2">Could not load files.</p>';
                }
            };

            const renderFileTree = (nodes, container) => {
                container.innerHTML = '';
                const ul = document.createElement('ul');
                nodes.forEach(node => {
                    const li = document.createElement('li');
                    li.className = 'ml-2';
                    const item = document.createElement('div');
                    item.className = 'file-tree-item';
                    item.dataset.path = node.path;
                    item.dataset.isdir = node.isDirectory;

                    let icon;
                    if (node.isDirectory) {
                        item.classList.add('folder-item', 'collapsed');
                        icon = `<i class="fas fa-chevron-right folder-toggle-icon text-xs w-3"></i><i class="fas fa-folder text-yellow-500/50"></i>`;
                    } else {
                        icon = `<i class="fas fa-file text-slate-500 w-3"></i>`;
                    }
                    
                    item.innerHTML = `
                        <div class="file-item-info">
                           <span class="file-icon flex items-center gap-2">${icon}</span>
                           <span>${node.name}</span>
                        </div>
                        <div class="file-item-actions">
                            <button class="context-menu-btn"><i class="fas fa-ellipsis-v"></i></button>
                            <div class="context-menu">
                                <button class="context-menu-item delete"><i class="fas fa-trash-alt mr-2"></i>Delete</button>
                            </div>
                        </div>
                    `;
                    li.appendChild(item);
                    if (node.isDirectory && node.children.length > 0) {
                        const childrenContainer = document.createElement('div');
                        childrenContainer.className = 'ml-4 border-l border-slate-700/50 pl-2 hidden';
                        renderFileTree(node.children, childrenContainer);
                        li.appendChild(childrenContainer);
                    }
                    ul.appendChild(li);
                });
                container.appendChild(ul);
            };

            const setActiveFile = async (filePath) => {
                if (!filePath) {
                    activeFilePath = null;
                    if(editor) editor.setValue('');
                    document.getElementById('editor-placeholder').style.display = 'flex';
                    return;
                }

                document.getElementById('editor-placeholder').style.display = 'none';

                document.querySelectorAll('.editor-tab').forEach(t => t.classList.remove('active'));
                const activeTab = openFiles.get(filePath);
                if (activeTab) activeTab.classList.add('active');

                document.querySelectorAll('.file-tree-item.active').forEach(el => el.classList.remove('active'));
                const activeTreeItem = document.querySelector(`.file-tree-item[data-path="${filePath}"]`);
                if (activeTreeItem) activeTreeItem.classList.add('active');

                activeFilePath = filePath;

                try {
                    const content = await api.getFileContent(currentRepo.repoName, filePath);
                    editor.setValue(content);
                    const fileExtension = filePath.split('.').pop();
                    let mode = 'javascript';
                    switch (fileExtension) {
                        case 'html': mode = 'xml'; break;
                        case 'css': mode = 'css'; break;
                        case 'py': mode = 'python'; break;
                        case 'go': mode = 'go'; break;
                    }
                    editor.setOption('mode', mode);
                    setTimeout(() => editor.refresh(), 1);
                } catch (error) {
                    showNotification('Error opening file', 'error');
                }
            };

            const handleOpenFile = (filePath) => {
                if (openFiles.has(filePath)) {
                    setActiveFile(filePath);
                } else {
                    const tabsContainer = document.getElementById('editor-tabs');
                    const tab = document.createElement('div');
                    tab.className = 'editor-tab';
                    tab.dataset.path = filePath;
                    tab.innerHTML = `
                        <span>${filePath.split('/').pop()}</span>
                        <button class="tab-close-btn">&times;</button>
                    `;
                    tabsContainer.appendChild(tab);
                    openFiles.set(filePath, tab);
                    setActiveFile(filePath);
                }
                
                if (window.innerWidth < 768) {
                    document.getElementById('ide-container').classList.add('sidebar-hidden');
                }
            };

            const handleCloseFile = (filePath) => {
                const tab = openFiles.get(filePath);
                if (!tab) return;
                
                tab.remove();
                openFiles.delete(filePath);
                
                if (activeFilePath === filePath) {
                    const nextFile = openFiles.keys().next().value || null;
                    setActiveFile(nextFile);
                }
            };

            const handleCreateItem = async (type) => {
                if (!currentRepo) return;

                const parentPath = '';
                const itemName = prompt(`Enter the name for the new ${type}:`);

                if (!itemName || itemName.trim() === '') return;

                if (/[<>:"/\\|?*]/.test(itemName)) {
                    showNotification(`Invalid characters in ${type} name.`, 'error');
                    return;
                }

                const newPath = parentPath ? `${parentPath}/${itemName}` : itemName;

                try {
                    if (type === 'file') {
                        await api.createFile(currentRepo.repoName, newPath);
                        showNotification('File created successfully!', 'success');
                    } else {
                        await api.createFolder(currentRepo.repoName, newPath);
                        showNotification('Folder created successfully!', 'success');
                    }
                    loadEditorFileSystem();
                } catch (error) {
                    showNotification(`Error creating ${type}: ${error.message}`, 'error');
                }
            };
            
            const handleDeleteItem = (itemPath, isDir) => {
                const itemType = isDir ? 'folder' : 'file';
                showConfirmationModal(
                    `Delete ${itemType}?`,
                    `Are you sure you want to permanently delete '${itemPath}'? This action cannot be undone.`,
                    async () => {
                        try {
                            await api.deleteItem(currentRepo.repoName, itemPath);
                            showNotification(`${itemType} deleted successfully!`, 'success');
                            
                            if (openFiles.has(itemPath)) {
                                handleCloseFile(itemPath);
                            }

                            loadEditorFileSystem();
                        } catch (error) {
                            showNotification(`Error deleting ${itemType}: ${error.message}`, 'error');
                        }
                    }
                );
            };

            const saveFile = async () => {
                if (!activeFilePath || !editor) return;
                const saveBtn = document.getElementById('save-file-btn');
                saveBtn.disabled = true;
                saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Saving...';
                try {
                    await api.saveFileContent(currentRepo.repoName, activeFilePath, editor.getValue());
                    showNotification('File saved successfully!', 'success');
                } catch (error) {
                    showNotification('Error saving file', 'error');
                } finally {
                    saveBtn.disabled = false;
                    saveBtn.textContent = 'Save Changes';
                }
            };

            const init = async () => {
                try {
                    currentUser = await api.getUser();
                    if (!currentUser.username) {
                         window.location.href = '/';
                         return;
                    }
                    if (!currentUser.email) {
                        loadingIndicator.classList.add('hidden');
                        showEmailPromptModal();
                        return;
                    }
                    const username = currentUser.username || 'user';
                    const userInfo = document.getElementById('user-info');
                    if (userInfo) {
                        userInfo.querySelector('div').textContent = username.substring(0, 2).toUpperCase();
                        userInfo.querySelector('span').textContent = username;
                    }
                    const userStatusBadge = document.getElementById('user-status-badge');
                    const upgradeBtn = document.getElementById('upgrade-btn');
                    if (currentUser.subscriptionStatus === 'active') {
                        userStatusBadge.textContent = 'Pro';
                        userStatusBadge.classList.add('text-yellow-400', 'border-yellow-700');
                        upgradeBtn.classList.add('hidden');
                    } else if (currentUser.subscriptionStatus === 'inactive') {
                        userStatusBadge.textContent = 'Trial Expired';
                        userStatusBadge.classList.add('text-red-400', 'border-red-700');
                        upgradeBtn.classList.remove('hidden');
                        showSubscriptionModal();
                    }
                    else {
                        userStatusBadge.textContent = 'Trial';
                        userStatusBadge.classList.add('text-cyan-400', 'border-slate-700');
                        upgradeBtn.classList.remove('hidden');
                    }

                    const githubInstallBtn = document.getElementById('github-install-btn');
                    if (githubInstallBtn && currentUser.githubId) {
                        githubInstallBtn.href = `https://github.com/apps/zeeploy-xyz/installations/new/permissions?target_id=${currentUser.githubId}`;
                    }
                    
                    document.getElementById('app-shell').classList.remove('hidden');
                    
                    const initialView = window.location.hash.substring(1) || 'dashboard';
                    
                    if (initialView.startsWith('details')) {
                        const savedRepoName = sessionStorage.getItem('currentRepoName');
                        if (savedRepoName) {
                            await fetchAndRenderDashboard();
                            const deploymentToLoad = allDeployments.find(d => d.repoName === savedRepoName);
                            if (deploymentToLoad) {
                                showDetailsView(deploymentToLoad);
                            } else {
                                navigateTo('dashboard', true);
                            }
                        } else {
                             navigateTo('dashboard', true);
                             await fetchAndRenderDashboard();
                        }
                    } else {
                        navigateTo(initialView, true);
                        if (initialView === 'dashboard') {
                            await fetchAndRenderDashboard();
                        }
                    }
                } catch (e) {
                    // This catch block might be triggered by the apiFetch error for expired trials
                    // The redirection will be handled by apiFetch itself if it's a 401.
                    // If it's another error (like the expired trial 403), we want the modal to show,
                    // so we don't necessarily want to redirect here.
                    console.error("Initialization failed:", e);
                }
            };

            const handleMainSaveAndRedeploy = async () => {
                if (!currentRepo) return;

                const buildCommand = document.getElementById('build-command-input').value.trim() || null;
                const startCommand = document.getElementById('start-command-input').value.trim() || null;
                const customDomainFromInput = document.getElementById('custom-domain-input').value.trim() || null;

                const isExistingDeployment = currentRepo._id;

                if (isExistingDeployment) {
                    // BUG FIX: Check which tab is active. Only attempt a sensitive domain update if the user is on the domain tab.
                    const domainTabIsActive = !document.getElementById('domain-tab').classList.contains('hidden');

                    if (domainTabIsActive && customDomainFromInput !== currentRepo.customDomain) {
                        try {
                            // This block now only runs when the user is actively managing the domain, preventing accidental failures.
                            const result = await api.updateDomain(currentRepo.repoName, customDomainFromInput);
                            showNotification('Custom domain saved!', 'success');
                            // Update the local state to reflect the change immediately.
                            currentRepo.customDomain = customDomainFromInput;
                            if (result.deployment) currentRepo = { ...currentRepo, ...result.deployment };
                            if (customDomainFromInput) checkDomainStatus(customDomainFromInput);
                        } catch (err) {
                            showNotification(`Error updating domain: ${err.message}`, 'error');
                            return; // IMPORTANT: Stop the process if the intended domain update fails.
                        }
                    }
                    
                    // Always proceed with the deployment using the most up-to-date domain value from the repo object.
                    // If the domain update above was successful, this uses the new domain. 
                    // If the user was on another tab, this uses the existing, unchanged domain.
                    startDeployment(currentRepo.repoUrl, currentRepo.repoName, buildCommand, startCommand, currentRepo.customDomain);

                } else {
                    // This is the logic for a brand new deployment.
                    startDeployment(currentRepo.repoUrl, currentRepo.repoName, buildCommand, startCommand, customDomainFromInput);
                    // We can tentatively set the domain on the local object.
                    currentRepo.customDomain = customDomainFromInput;
                }
            };

            // Event listeners
            const eventListeners = [
                // { id: 'modal-confirm-btn', event: 'click', handler: () => { if (confirmCallback) confirmCallback(); } }, // REMOVED - Handled dynamically now
                // { id: 'modal-cancel-btn', event: 'click', handler: () => hideModal(confirmationModal) }, // REMOVED - Handled dynamically now
                { id: 'subscription-cancel-btn', event: 'click', handler: () => hideModal(subscriptionModal) },
                { id: 'plan-details-close-btn', event: 'click', handler: () => hideModal(planDetailsModal) },
                { id: 'plan-details-overlay', event: 'click', handler: () => hideModal(planDetailsModal) },
                { id: 'user-status-badge', event: 'click', handler: () => showPlanDetailsModal(currentUser.subscriptionStatus) },
                { id: 'upgrade-btn', event: 'click', handler: () => showSubscriptionModal() },
                { id: 'subscribe-now-btn', event: 'click', handler: async () => { const { invoiceUrl } = await api.createInvoice(); window.location.href = invoiceUrl; } },
                { id: 'project-search-input', event: 'input', handler: (e) => renderDeployments(allDeployments.filter(d => d.repoName.toLowerCase().includes(e.target.value.toLowerCase()))) },
                { id: 'new-deployment-btn', event: 'click', handler: handleNewDeploymentClick },
                { id: 'back-to-dashboard-btn', event: 'click', handler: fetchAndRenderDashboard },
                { id: 'back-to-dashboard-btn-2', event: 'click', handler: fetchAndRenderDashboard },
                { id: 'nav-brand', event: 'click', handler: (e) => { e.preventDefault(); if (currentUser) fetchAndRenderDashboard(); } },
                { id: 'repos-list', event: 'click', handler: (e) => { const btn = e.target.closest('.deploy-repo-btn'); if (btn) showDeployConfigView(btn.dataset.url, btn.dataset.name, btn.dataset.language); } },
                { id: 'repo-search-input', event: 'input', handler: (e) => displayFilteredRepos(e.target.value) },
                { id: 'deploy-redeploy-btn', event: 'click', handler: handleMainSaveAndRedeploy},
                { id: 'save-build-settings-btn', event: 'click', handler: handleMainSaveAndRedeploy},
                { id: 'save-domain-btn', event: 'click', handler: handleMainSaveAndRedeploy},
                { id: 'redeploy-quick-btn', event: 'click', handler: () => { if (currentRepo) startDeployment(currentRepo.repoUrl, currentRepo.repoName, currentRepo.buildCommand, currentRepo.startCommand, currentRepo.customDomain); } },
                { id: 'add-env-var-form', event: 'submit', handler: async (e) => {
                    e.preventDefault();
                    const keyInput = document.getElementById('env-key');
                    const valueInput = document.getElementById('env-value');
                    if (!currentRepo || !keyInput.value || !valueInput.value) return;
                    await api.addVar(currentRepo.repoName, keyInput.value, valueInput.value);
                    keyInput.value = ''; valueInput.value = '';
                    showNotification('Environment variable added', 'success');
                    await renderEnvVars();
                }},
                { id: 'delete-btn', event: 'click', handler: handleDelete },
                { id: 'clear-logs-btn', event: 'click', handler: () => {
                    const logsBody = document.getElementById('logs-body');
                    if(logsBody) logsBody.innerHTML = '';
                    addLogRow('🗑️ Logs cleared manually', 'info');
                    if (currentRepo && (currentRepo.status === 'running' || currentRepo.status === 'deploying')) {
                        setTimeout(connectToLogStream, 500);
                    }
                }},
                { id: 'email-prompt-form', event: 'submit', handler: async (e) => {
                    e.preventDefault();
                    const emailInput = document.getElementById('email-input');
                    const email = emailInput.value.trim();
                    const errorMsg = document.getElementById('email-error-message');
                    const submitBtn = document.getElementById('email-submit-btn');
                    errorMsg.textContent = '';
                    submitBtn.disabled = true;
                    submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Saving...';
                    try {
                        const result = await api.saveEmail(email);
                        currentUser = result.user;
                        showNotification('Welcome! Your email has been saved.', 'success');
                        hideModal(emailPromptModal);
                        setTimeout(async () => {
                            loadingIndicator.classList.remove('hidden');
                            await init();
                        }, 300);
                    } catch (error) {
                        errorMsg.textContent = error.message || 'An error occurred.';
                        submitBtn.disabled = false;
                        submitBtn.textContent = 'Continue';
                    }
                }},
                { id: 'connect-github-btn', event: 'click', handler: handleConnectGitHub },
                { id: 'upload-manual-btn', event: 'click', handler: () => {
                    hideModal(createProjectModal);
                    animateModalIn(document.getElementById('manual-upload-modal-content'));
                }},
                { id: 'manual-upload-cancel-btn', event: 'click', handler: () => hideModal(manualUploadModal) },
                { id: 'manual-upload-form', event: 'submit', handler: async (e) => {
                    e.preventDefault();
                    const submitBtn = document.getElementById('manual-upload-submit-btn');
                    const errorMsg = document.getElementById('upload-error-message');
                    const projectName = document.getElementById('project-name-input').value;
                    const zipFile = document.getElementById('zip-file-input').files[0];

                    if (!projectName || !zipFile) {
                        errorMsg.textContent = 'Please provide a project name and a zip file.';
                        return;
                    }

                    submitBtn.disabled = true;
                    submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> Uploading...';
                    errorMsg.textContent = '';

                    const formData = new FormData();
                    formData.append('projectName', projectName);
                    formData.append('projectZip', zipFile);

                    try {
                        const response = await fetch('/api/upload/manual', {
                            method: 'POST',
                            body: formData
                        });

                        if (!response.ok) {
                            let errorResult;
                            try {
                                errorResult = await response.json();
                            } catch (jsonError) {
                                throw new Error(`Upload failed with status: ${response.status}`);
                            }
                            throw new Error(errorResult.error || 'Upload failed');
                        }

                        const result = await response.json();
                        
                        showNotification('Project uploaded successfully!', 'success');
                        hideModal(manualUploadModal);
                        showDeployConfigView(result.repoUrl, result.repoName);

                    } catch (error) {
                        errorMsg.textContent = error.message;
                    } finally {
                        submitBtn.disabled = false;
                        submitBtn.textContent = 'Upload & Continue';
                    }
                }},
                { id: 'create-project-cancel-btn', event: 'click', handler: () => hideModal(createProjectModal) },
                
                // IDE EVENT LISTENERS
                { id: 'file-tree-container', event: 'click', handler: (e) => {
                    const itemInfo = e.target.closest('.file-item-info');
                    const menuBtn = e.target.closest('.context-menu-btn');
                    const deleteBtn = e.target.closest('.context-menu-item.delete');
                    const fileItem = e.target.closest('.file-tree-item');

                    document.querySelectorAll('.context-menu.show').forEach(menu => {
                         if (!menu.parentElement.contains(e.target)) {
                            menu.classList.remove('show');
                        }
                    });

                    if (menuBtn) {
                        e.stopPropagation();
                        const menu = menuBtn.nextElementSibling;
                        menu.classList.toggle('show');
                        return;
                    }

                    if (deleteBtn) {
                        e.stopPropagation();
                        const path = fileItem.dataset.path;
                        const isDir = fileItem.dataset.isdir === 'true';
                        handleDeleteItem(path, isDir);
                        return;
                    }
                    
                    if (itemInfo && fileItem) {
                        if (fileItem.dataset.isdir === 'true') {
                            fileItem.classList.toggle('collapsed');
                            const childrenContainer = fileItem.parentElement.querySelector('div.ml-4');
                            if (childrenContainer) childrenContainer.classList.toggle('hidden');
                        } else {
                            handleOpenFile(fileItem.dataset.path);
                        }
                    }
                }},
                { id: 'editor-tabs', event: 'click', handler: (e) => {
                    const closeBtn = e.target.closest('.tab-close-btn');
                    if (closeBtn) {
                        const tab = closeBtn.parentElement;
                        handleCloseFile(tab.dataset.path);
                        e.stopPropagation();
                        return;
                    }
                    const tab = e.target.closest('.editor-tab');
                    if (tab) setActiveFile(tab.dataset.path);
                }},
                { id: 'toggle-sidebar-btn', event: 'click', handler: () => {
                    document.getElementById('ide-container').classList.toggle('sidebar-hidden');
                }},
                { id: 'save-file-btn', event: 'click', handler: saveFile },
                { id: 'download-zip-btn', event: 'click', handler: () => {
                    if (currentRepo) window.location.href = api.downloadZip(currentRepo.repoName);
                }},
                { id: 'new-file-btn', event: 'click', handler: () => handleCreateItem('file') },
                { id: 'new-folder-btn', event: 'click', handler: () => handleCreateItem('folder') },
                { id: 'fab-main-btn', event: 'click', handler: () => {
                    document.getElementById('fab-menu-container').classList.toggle('open');
                }},
            ];

            eventListeners.forEach(({ id, event, handler }) => {
                const element = document.getElementById(id);
                if (element) element.addEventListener(event, handler);
            });
            
            document.querySelectorAll('.tab-button').forEach(tab => tab.addEventListener('click', () => showTab(tab.dataset.tab)));
            
            document.addEventListener('click', (e) => {
                if (!e.target.closest('.file-item-actions')) {
                    document.querySelectorAll('.context-menu.show').forEach(menu => menu.classList.remove('show'));
                }
                if (!e.target.closest('#fab-menu-container')) {
                    document.getElementById('fab-menu-container').classList.remove('open');
                }
            });

            window.addEventListener('popstate', (e) => {
                const view = e.state?.view || (window.location.hash.substring(1)) || 'dashboard';
                if (view === 'details') {
                     const savedRepoName = sessionStorage.getItem('currentRepoName');
                     if (savedRepoName) {
                        const deploymentToLoad = allDeployments.find(d => d.repoName === savedRepoName);
                        if (deploymentToLoad) {
                            showDetailsView(deploymentToLoad);
                        } else {
                            fetchAndRenderDashboard();
                        }
                     } else {
                        fetchAndRenderDashboard();
                     }
                } else if (view === 'repoSelection') {
                    renderRepoSelection();
                } else {
                    fetchAndRenderDashboard();
                }
            });

            init();
        });
    </script>
</body>
</html>





