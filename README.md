# Zeeploy

A self-hosted PaaS (Platform as a Service) cloud hosting and deployment platform built with Node.js, Express, MongoDB, Socket.IO, Docker, and Caddy.

Deploy Git repositories or starter templates (Node.js/Express, Python/Flask, React), route wildcard subdomains and custom domains with automated HTTPS, stream live container logs, and access running containers through an interactive browser terminal.

## Architecture

Zeeploy separates the control plane from the user-application reverse proxy so platform restarts or upgrades do not drop live user traffic (see [README_PROXY.md](./README_PROXY.md)):

```
Internet (HTTPS / WSS)
        │
        ▼
  Caddy Edge Proxy (Caddyfile — automatic & on-demand TLS)
   ├── MAIN_APP_DOMAIN ──────────────► Control Plane (index.js, :3000)
   └── *.BASE_DOMAIN / Custom Domains ► Reverse Proxy (proxy.js, :8002) ──► App Containers
```

1. **Control Plane (`index.js`, default port `3000`)** — Web dashboard (`dashboard.html`), admin panel (`admin.html`), GitHub/Google OAuth (`passport`), MongoDB session store (`connect-mongo`), container deployment manager, GitHub webhook auto-redeploy, WebSocket log streaming, interactive container shell (`terminal.js`), and multi-server SSH orchestration (`utils/remoteServer.js`).
2. **Reverse Proxy (`proxy.js`, default port `8002`)** — Standalone HTTP and WebSocket proxy routing wildcard `*.BASE_DOMAIN` subdomains and verified custom domains to container ports with caching and rate limiting.
3. **Edge TLS & Process Supervision (`Caddyfile`, `ecosystem.config.js`)** — Caddy terminates TLS (including on-demand certificates validated against `/api/verify-domain`), while PM2 runs `zeeploy-api` and `zeeploy-proxy` as separate processes.

## Features

- **GitHub, ZIP & Template Deploys:** Connect Git repositories with webhook auto-redeploy (`GITHUB_WEBHOOK_SECRET`), upload ZIP archives (`multer`, `adm-zip`), or launch built-in starter templates.
- **Custom Domains & Wildcard Routing:** Instant subdomain routing under `*.BASE_DOMAIN` plus custom domain verification with on-demand HTTPS via Caddy.
- **Web Terminal & Live Streaming Logs:** Browser-based container shell over Socket.IO (`terminal.js`) with session/idle controls and plan bandwidth tracking.
- **Multi-Server & Role-Based Admin Panel:** Manage remote Docker nodes (`models/Server.js` with AES-256 encrypted SSH credentials), resource quotas, blocked IPs (`models/BlockedIP.js`), support tickets (`models/Ticket.js`), and bulk redeployments (`rerun.js`).
- **Security Hardening:** Configured with `helmet`, `express-rate-limit`, `express-mongo-sanitize`, `express-validator`, encrypted provider tokens (`ENCRYPTION_KEY`), and HTTP-only session cookies.
- **Plans & Billing Webhooks:** Built-in `free`, `hobby`, and `business` plan tiers with optional Polar.sh billing webhook support.

## Quick Start

### Prerequisites

- **Node.js** `>= 18`
- **MongoDB** (local instance or Atlas connection URI)
- **Docker** (used to build and isolate deployed applications)
- **Caddy** (optional for local dev; recommended in production for HTTPS, wildcard subdomains, and custom domains)

### 1. Install Dependencies & Build Assets

```bash
git clone https://github.com/aminulzisan/zeeploy.git
cd zeeploy
npm install
npm run build
```

### 2. Configure Environment

Copy [.env.example](./.env.example) to `.env` and fill in your values:

```bash
cp .env.example .env
```

See `.env.example` for the full list of variables:

| Group | Variables | Purpose |
| --- | --- | --- |
| Core & Routing | `NODE_ENV`, `PORT`, `PROXY_PORT`, `BASE_DOMAIN`, `MAIN_APP_DOMAIN`, `SERVER_IP`, `LOG_LEVEL` | Ports, base wildcard domain, main dashboard domain, server IP |
| Database | `MONGODB_URI` | MongoDB connection string for app state and sessions |
| Security & Admin | `SESSION_SECRET`, `ENCRYPTION_KEY`, `ADMIN_SECRET`, `ADMIN_EMAILS`, `ADMIN_GITHUB_IDS` | Session signing, AES-256 secret encryption (`64` hex chars), admin authentication |
| GitHub OAuth & Webhooks | `GITHUB_APP_NAME`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET` | GitHub login and push-to-deploy webhook verification |
| Optional Integrations | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `POLAR_API_KEY`, `POLAR_WEBHOOK_SECRET`, `SMTP_*` | Google OAuth, Polar.sh subscriptions, transactional email |

### 3. Run Locally or in Production

Run both processes in separate terminals:

```bash
# Control plane & dashboard (:3000)
npm start

# Standalone reverse proxy (:8002)
node proxy.js
```

Or supervise both services with PM2:

```bash
pm2 start ecosystem.config.js
```

For production edge TLS and wildcard/custom-domain routing, point Caddy at the included [Caddyfile](./Caddyfile) after updating your domain directives.

## Project Structure

- `index.js` — Control plane API, OAuth, dashboard routes, webhooks, and Docker deployment orchestration
- `proxy.js` — Standalone reverse proxy for deployed user applications and custom domains
- `terminal.js` — Socket.IO container terminal namespace and quota enforcement
- `rerun.js` — Admin utility to trigger bulk redeployments via `ADMIN_SECRET`
- `models/` — Mongoose models (`User`, `Deployment`, `Server`, `EnvironmentVariable`, `Log`, `Ticket`, `Payment`, `BlockedIP`, etc.)
- `utils/` — SSH remote-server management (`remoteServer.js`) and process helpers (`spawnPromise.js`)
- `templates/` — Starter app templates (`express-starter`, `flask-starter`, `react-starter`)
- `Caddyfile` & `ecosystem.config.js` — Edge TLS reverse-proxy and PM2 process definitions

## Contributing

Contributions, bug reports, and pull requests are welcome:

1. Fork the repository and create a feature branch (`git checkout -b feat/your-change`).
2. Keep secrets out of commits (`.env`, `*.pem`, and `*.key` are ignored by `.gitignore`).
3. Verify syntax before opening a pull request (`node --check index.js proxy.js terminal.js`).

If you discover a security vulnerability, please report it privately to the maintainer rather than opening a public issue.

## License

MIT License — see [LICENSE](./LICENSE) for details.
