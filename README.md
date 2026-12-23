# Analyst Agent — v2.0.0

A multi-tenant, multi-provider AI data analysis workbench with an AES-256-GCM envelope-encrypted Bring Your Own Key (BYOK) vault, deterministic dataset profiling, and network-isolated Docker Python execution.

---

## Overview

**Analyst Agent v2.0.0** transforms the v1 single-provider prototype into a full-featured analytical workspace engineered on the MERN stack (MongoDB, Express, React 18, Node.js):

- **Multi-User Authentication & Tenant Isolation:** Cookie-backed (`HttpOnly`, `SameSite=Lax`, `Secure` in production) and `Bearer` JWT authentication with `bcrypt` password hashing, optional Google OAuth 2.0 sign-in, `tokenVersion` session revocation, and strict per-user database/filesystem isolation.
- **AES-256-GCM Envelope-Encrypted BYOK Vault:** Users supply and manage their own API keys across **Mistral AI**, **OpenAI**, **Google Gemini**, and **Anthropic**. Keys undergo mandatory live upstream verification prior to persistence, are encrypted with per-record 256-bit DEKs wrapped under versioned Master KEKs with AAD (`userId` + `provider`), and never touch browser Web Storage.
- **Deterministic Dataset Profiler:** Upload `.csv`, `.tsv`, `.json`, or `.ndjson` datasets (up to 10 MB) per session for automatic column type inference, completeness/null auditing, numeric min/mean/max statistics, and sample data grid previews.
- **Sandboxed Python Execution & Agent Tool Loop:** Both the AI analyst (via bounded multi-turn ```` ```python-exec ```` blocks) and the user (via the interactive Sandbox tab) can execute Python 3.12 (`pandas`, `numpy`, `matplotlib`) inside an ephemeral, network-disabled Docker container with read-only rootfs, strict memory/CPU/PID/file-size limits, and authenticated PNG chart extraction.
- **Obsidian Precision Workbench UI:** Responsive SaaS interface featuring a collapsible session-history rail, live workspace KPI overview, split-pane analytical conversation stream, collapsible **Schema / Preview / Sandbox / Charts** inspector, one-click table CSV export, and chart lightbox.

---

## System Architecture

```mermaid
graph TD
    User([Analyst / Browser])

    subgraph Client ["Frontend Layer (React 18 + Vite + Tailwind)"]
        AuthUI["AuthPage (Login / Register)"]
        Shell["AppShell + HomePage / ChatPage / SettingsPage"]
        Inspector["DatasetInspector (Schema / Preview / Sandbox / Charts)"]
        Ctx["AgentContext + sessionState (Authoritative State)"]
        API["Fetch API Client (HttpOnly Cookie Transport)"]
        AuthUI --> Ctx
        Shell --> Ctx
        Inspector --> API
        Ctx --> API
    end

    subgraph Server ["Backend Layer (Node.js + Express 4)"]
        SecMW["Security Headers / CSRF Origin / CORS / Rate Limiters"]
        AuthMW["requireDatabase + requireAuth (JWT + tokenVersion)"]
        Ctrls["Controllers: auth / key / session / chat"]
        Vault["BYOK Vault (AES-256-GCM Envelope + AAD)"]
        Profiler["Dataset Profiler & Storage (CSV/TSV/JSON/NDJSON)"]
        Registry["AdapterRegistry (Mistral / OpenAI / Gemini / Anthropic)"]
        Sandbox["DockerSandboxProvider (--network=none, Python 3.12)"]

        SecMW --> AuthMW --> Ctrls
        Ctrls --> Vault
        Ctrls --> Profiler
        Ctrls --> Registry
        Ctrls --> Sandbox
    end

    subgraph Persistence ["Persistence Layer"]
        Mongo[("MongoDB (Mongoose 9)<br>users • apikeys • sessions • messages")]
        Uploads[("Scoped Disk Storage<br>uploads/userId/sessionId/")]
        Ctrls <--> Mongo
        Profiler <--> Uploads
        Sandbox <--> Uploads
    end

    subgraph Providers ["Upstream LLM APIs"]
        LLMs["Mistral • OpenAI • Google Gemini • Anthropic"]
        Registry <--> LLMs
    end

    User <--> Shell
    API <--> SecMW
```

### Certified Provider & Model Matrix

| Provider | Certified Active Model | Upstream Auth Transport |
| :--- | :--- | :--- |
| **Mistral AI** | `mistral-large-latest` | `Authorization: Bearer` |
| **OpenAI** | `gpt-4o` | `Authorization: Bearer` |
| **Google Gemini** | `gemini-4-carbon` | `x-goog-api-key` header (zero URL query secrets) |
| **Anthropic** | `claude-sonnet-5-5` | `x-api-key` header + `anthropic-version` |

---

## API Endpoint Summary

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Service status, MongoDB state, and supported BYOK providers |
| `POST` | `/api/auth/register` | Public | Register local analyst account and set `HttpOnly` auth cookie |
| `POST` | `/api/auth/login` | Public | Authenticate local user and set `HttpOnly` auth cookie |
| `POST` | `/api/auth/google` | Public | Authenticate via verified Google OAuth ID token |
| `POST` | `/api/auth/logout` | Optional | Increment `tokenVersion` (revoke active JWTs) and clear cookie |
| `GET` | `/api/auth/me` | Required | Retrieve authenticated user profile |
| `GET` | `/api/keys` | Required | List masked BYOK credential metadata and validation statuses |
| `POST` | `/api/keys/:provider` | Required | Verify live with provider and store AES-256-GCM encrypted key |
| `POST` | `/api/keys/:provider/validate` | Required | Re-verify stored provider credential with optimistic concurrency |
| `DELETE` | `/api/keys/:provider` | Required | Permanently delete stored provider credential |
| `POST` | `/api/keys/rotate` | Required | Re-wrap user DEKs to a newer Master KEK version |
| `GET` | `/api/sessions` | Required | List paginated analysis sessions owned by the user |
| `POST` | `/api/sessions` | Required | Create a new session (optionally bound to a verified provider/model) |
| `GET` | `/api/sessions/:id` | Required | Retrieve session metadata, dataset summary, and message history |
| `PATCH` | `/api/sessions/:id` | Required | Update session title or authoritative provider/model binding |
| `DELETE` | `/api/sessions/:id` | Required | Delete session and cascade-remove messages, dataset, and charts |
| `DELETE` | `/api/sessions/:id/messages` | Required | Clear conversation messages while preserving the session |
| `POST` | `/api/sessions/:id/dataset` | Required | Upload and profile `.csv`, `.tsv`, `.json`, or `.ndjson` (<= 10 MB) |
| `DELETE` | `/api/sessions/:id/dataset` | Required | Detach and delete the session's dataset file |
| `POST` | `/api/sessions/:id/execute` | Required | Execute Python code inside the isolated Docker sandbox |
| `GET` | `/api/sessions/:id/artifacts/:filename` | Required | Stream session-scoped generated PNG chart artifact |
| `POST` | `/api/chat/completions` | Required | Run BYOK inference + bounded `python-exec` tool loop |

*See [API Reference](docs/api/endpoints.md) and [System Architecture](docs/architecture/system-design.md) for complete schemas and security contracts.*

---

## Installation & Local Setup

### Prerequisites
- **Node.js** v20.x or v22/v24 LTS and **npm** v10+
- **MongoDB** (local instance on `127.0.0.1:27017` or MongoDB Atlas URI)
- **Docker Engine** *(optional locally for non-sandbox flows; required for live Python code execution and chart generation)*
- At least one API key from Mistral AI, OpenAI, Google Gemini, or Anthropic

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/ydv-prince/Analyst_agent.git
cd Analyst_agent

npm install
npm --prefix server install
npm --prefix client install
```

### 2. Build the Python Sandbox Image (Optional for Local UI, Required for Code Execution)
```bash
docker build -t analyst-sandbox:latest docker/sandbox
```

### 3. Configure Environment Variables
Copy `server/.env.example` to `server/.env` and configure your secrets:

```env
NODE_ENV=development
PORT=5000
CLIENT_URL=http://localhost:5173
MONGODB_URI=mongodb://127.0.0.1:27017/analyst_agent
JWT_SECRET=replace_with_at_least_32_bytes_of_random_entropy
JWT_TTL_SECONDS=86400
ENCRYPTION_MASTER_KEY=replace_with_64_hex_chars_from_openssl_rand_hex_32
# Optional:
# TRUST_PROXY=1
# GOOGLE_CLIENT_ID=your_google_oauth_client_id
# SANDBOX_DOCKER_IMAGE=analyst-sandbox:latest
```

> **Production Fail-Closed Policy:** When `NODE_ENV` is `production` or `staging`, startup immediately aborts if `JWT_SECRET` (< 32 bytes or left as the example placeholder) or `ENCRYPTION_MASTER_KEY` (not 64 hex chars or left as the dev fallback) is missing or insecure.

### 4. Start Development Servers
```bash
# Terminal 1 — Express API (:5000)
npm run server

# Terminal 2 — Vite React Workbench (:5173)
npm run client
```

Open `http://localhost:5173`, create a local analyst account, add a verified provider API key under **Vault & Settings**, and start an analysis session.

---

## Testing & Verification

```bash
npm run build          # Compile production client bundle (client/dist)
npm run test:vitest    # Run Vitest unit suites (dataset profiler, chatService, sandbox)
npm run test:offline   # Run offline backend, universal adapter, and client suites
npm run test:server    # Run all server suites including MongoDB integration tests
npm test               # Run all server + client suites
```

Opt-in live provider certification (never invoked automatically in CI):
```bash
RUN_LIVE_CERTIFICATION=true LIVE_MISTRAL_API_KEY="..." node server/test/live_certification.js
```

*See [Verification Record](docs/testing/verification.md) and [CHANGELOG.md](CHANGELOG.md) for full v2.0.0 audit metrics.*

---

## Production Deployment & Known Limitations

- **Deployment Blueprint:** See [Deployment Guide](docs/deployment/render-guide.md) for environment configuration, HTTPS reverse-proxy (`TRUST_PROXY`), and Docker sandbox hosting requirements.
- **Docker Sandbox Host Requirement:** Standard static/PaaS Node containers without access to a Docker daemon will return `503 SANDBOX_UNAVAILABLE` on Python execution while keeping chat and dataset profiling operational. Deploy the backend on a VM/host with Docker Engine (and `analyst-sandbox:latest` built) to enable live Python execution.
- **Process-Local Rate Limiters:** Rate limiters and active session locks use bounded in-memory Maps suitable for single-instance deployments; horizontal multi-replica deployments should use a shared Redis backing store.
- **Email Verification:** Local `/api/auth/register` does not yet send verification emails; public deployments enabling Google OAuth alongside open registration should add email ownership verification.

---

## License

Released under the [MIT License](LICENSE).
