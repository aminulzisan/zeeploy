# Zeeploy Proxy Service Separation

We have separated the Deployment Proxy (User Apps) from the Main API Server.
This allows you to restart the Main API Server (`node index.js`) without taking down user applications or the proxy that routes traffic to them.

## Architecture Changes

1.  **Main Server (`index.js`)**: Runs on port `3000`. Handles API, Dashboard, Authentication.
2.  **Proxy Service (`proxy.js`)**: Runs on port `8002`. Handles wildcards (`*.zeeploy.xyz`) and custom domains.
3.  **Caddy**: Updates to route traffic accordingly.

## How to Run

You now need to run **BOTH** services.

### 1. Main Server
```bash
node index.js
```
(Or `npm start` as usual)

### 2. Proxy Service (NEW)
Open a new terminal and run:
```bash
node proxy.js
```

## Configuration
- `proxy.js` reads from the same `.env` file.
- It listens on port `8002` by default (configurable via `PROXY_PORT`).
- It connects to the same MongoDB database.

## Caddy
The `Caddyfile` has been updated to route user traffic to port `8002`.
**You must restart/reload Caddy for changes to take effect.**
