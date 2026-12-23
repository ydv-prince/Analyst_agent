# Production Deployment Guide — Analyst Agent v2.0.0

> **Verification Scope Notice:** Build compilation, automated security/unit/integration suites (204 tests), and Playwright multi-viewport browser E2E flows (18 checks) have been verified locally against Node.js and MongoDB. Cloud hosting, TLS termination, live provider billing/quotas, and host Docker daemon provisioning must be verified in your target deployment environment.

---

## 1. Deployment Topology

1. **Frontend (`client/dist`):** Static SPA assets built via `npm run build` and served behind HTTPS (e.g., Render Static Site, Cloudflare Pages, Nginx, or CDN) with `/api/*` proxied same-origin to the Express backend so `HttpOnly` `SameSite=Lax` cookies operate seamlessly.
2. **Backend (`server/`):** Node.js 20/22+ Express service (`NODE_ENV=production`).
   - *Chat + Dataset Profiling only:* Can run on standard managed Node PaaS instances (Render, Railway, Fly.io).
   - *Full Python Sandbox Execution:* Deploy on a Linux VM or container host with access to a dedicated Docker Engine where `docker build -t analyst-sandbox:latest docker/sandbox` has been built.
3. **Database:** MongoDB 7+ / MongoDB Atlas replica set with TLS enabled and automated snapshots configured.

---

## 2. Required Production Environment Variables (`server`)

Startup enforces a **fail-closed** cryptographic check when `NODE_ENV` is `production` or `staging`:

| Variable | Required | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | **Yes** | Set to `production` (enables `Secure` cookies, HSTS, strict CORS, 5xx masking, and secret assertions). |
| `PORT` | No | Listening port (defaults to `5000`). |
| `CLIENT_URL` | **Yes** | Comma-separated allowed browser origins (e.g. `https://analytics.example.com`). `localhost` is disabled in production. |
| `TRUST_PROXY` | **Yes** (behind proxy) | Reverse-proxy hop count (e.g. `1`) so IP rate limiting reads real client IPs rather than the load balancer IP. |
| `MONGODB_URI` | **Yes** | Production MongoDB Atlas `mongodb+srv://...` URI with least-privilege DB credentials. |
| `JWT_SECRET` | **Yes** | High-entropy random secret (`>= 32` UTF-8 bytes). Example placeholders and dev fallbacks are rejected at boot. |
| `JWT_TTL_SECONDS` | No | Session cookie & JWT lifetime in seconds (default `86400`). |
| `ENCRYPTION_MASTER_KEY` | **Yes** | 64-character hex (256-bit) Master KEK (`openssl rand -hex 32`). Dev fallback hex is rejected at boot. |
| `GOOGLE_CLIENT_ID` | Optional | Required only if Google OAuth (`/api/auth/google`) is enabled. |
| `SANDBOX_DOCKER_IMAGE` | Optional | Docker image tag for Python execution (default `analyst-sandbox:latest`). |

---

## 3. Post-Deployment Smoke Checklist

1. Confirm `GET https://<host>/api/health` returns `200 OK` with `"version": "2.0.0"` and `"database": { "status": "connected", "connected": true }`.
2. Confirm `Set-Cookie` on `POST /api/auth/login` includes `HttpOnly; Secure; SameSite=Lax`.
3. Add a provider API key in **Vault & Settings** and verify live validation transitions status to `Verified`.
4. Upload a sample CSV in an analysis session and verify **Schema** and **Preview** populate in the Workspace Inspector.
5. *(If Docker Engine is provisioned)* Run a script in the **Sandbox** tab and confirm `Exit 0` and PNG chart rendering.
