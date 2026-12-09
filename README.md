# Zeeploy

A self-hosted PaaS (Platform as a Service) cloud hosting and deployment platform built with Node.js, Express, MongoDB, Socket.IO, Docker, and Caddy.

Deploy Git repositories or starter templates (Express, Flask, React), route wildcard subdomains and custom domains with automated HTTPS, stream live container logs, and access containers through a browser-based terminal.

## Architecture

Zeeploy separates the control plane from the user-application reverse proxy so platform restarts do not interrupt running deployments ([README_PROXY.md](./README_PROXY.md)):

1. **Control Plane (`index.js`, default port `3000`)** — Web dashboard, GitHub/Google OAuth (`passport`), MongoDB session store (`connect-mongo`), deployment manager, GitHub webhook auto-redeploy, WebSocket log & interactive container terminal (`terminal.js`), and multi-server SSH orchestration (`utils/remoteServer.js`).
2. **Reverse Proxy (`proxy.js`, default port `8002`)** — Separate HTTP/WebSocket proxy routing `*.BASE_DOMAIN` and verified custom domains to live user app ports, with memory-safe proxy caching and rate limiting.
3. **Edge TLS (`Caddyfile` + `ecosystem.config.js`)** — Caddy terminates TLS (including on-demand TLS with `/api/verify-domain`) and proxies panel traffic to `:3000` and user app traffic to `:8002`, managed by PM2.

## Features

- **GitHub & Template Deployments:** Auto-deploy Node.js, Python/Flask, and React starter apps or connected repositories via webhook (`GITHUB_WEBHOOK_SECRET`), plus ZIP upload deploys (`multer`, `adm-zip`).
- **Decoupled Reverse Proxy & Custom Domains:** Subdomain routing (`*.BASE_DOMAIN`) and custom domain verification with on-demand TLS via Caddy.
- **Interactive Web Terminal & Live Logs:** Container shell access over Socket.IO (`terminal.js`) with idle/session limits and per-plan terminal bandwidth tracking.
- **Role-Based Admin Panel & Multi-Server Nodes:** Manage remote servers (`models/Server.js`, encrypted SSH credentials), deployments, resource quotas, blocked IPs, and bulk redeployments (`rerun.js`).
- **Security Hardening:** `helmet`, `express-rate-limit`, `express-mongo-sanitize`, `express-validator`, encrypted access tokens/private keys (`ENCRYPTION_KEY`), and HTTP-only session cookies.
- **Subscription Plans & Billing Hooks:** Configurable plan tiers (`free`, `hobby`, `business`) and Polar.sh webhook support.

## Quick Start

### Prerequisites

- **Node.js** >= 18
- **MongoDB** (local or Atlas URI)
- **Docker** (for building/running deployed user applications)
- **Caddy** (optional, for HTTPS & wildcard/custom domain routing)

### 1. Install Dependencies

```bash
npm install
npm run build
```

### 2. Configure Environment

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

At minimum for production, set `MONGODB_URI`, `SESSION_SECRET`, `ADMIN_SECRET`, `BASE_DOMAIN`, and `MAIN_APP_DOMAIN`.

### 3. Start Control Plane & Proxy

For development / manual startup:

```bash
# Terminal 1: Control plane & dashboard (:3000)
npm start

# Terminal 2: User-app reverse proxy (:8002)
node proxy.js
```

Or run both services with PM2:

```bash
pm2 start ecosystem.config.js
```

## Starter Templates

Included under `templates/`:
- `templates/express-starter` — Node.js Express app
- `templates/flask-starter` — Python Flask app
- `templates/react-starter` — React SPA template

## License

MIT License — see [LICENSE](./LICENSE) for details.
