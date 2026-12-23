# API Reference — Analyst Agent v2.0.0

Base URL: `http://localhost:5000/api` (or configured deployment host)

State-changing cookie-authenticated requests (`POST`, `PATCH`, `DELETE`) enforce Origin / `Sec-Fetch-Site` / Referer CSRF validation against configured `CLIENT_URL` origins. Protected routes accept either the `HttpOnly` `token` cookie (`credentials: 'same-origin'`) or `Authorization: Bearer <jwt>`.

All error responses use a consistent JSON envelope:
```json
{
  "error": {
    "code": "ERROR_CODE",
    "message": "Human-readable explanation."
  }
}
```

---

## 1. System Health

### `GET /api/health`
Returns service liveness, Mongoose connection state, and supported BYOK providers.

```json
{
  "status": "ok",
  "timestamp": "2026-12-23T16:00:00.000Z",
  "service": "AI-Assisted Data Analysis Agent Backend",
  "version": "2.0.0",
  "database": {
    "status": "connected",
    "connected": true
  },
  "providers": {
    "mode": "byok",
    "supported": ["mistral", "gemini", "openai", "anthropic"]
  }
}
```

---

## 2. Authentication (`/api/auth`)

- **`POST /api/auth/register`** *(Rate-limited by IP & email)*
  - Body: `{ "email": "analyst@example.com", "password": "min8characters", "displayName": "Optional Name" }`
  - Response `201`: `{ "user": { "_id": "...", "email": "...", "displayName": "...", "authProvider": "local" }, "token": "<jwt>" }` + sets `HttpOnly` `token` cookie.
  - Errors: `400 INVALID_EMAIL` | `400 WEAK_PASSWORD` | `409 EMAIL_ALREADY_EXISTS` | `429 TOO_MANY_REQUESTS`.
- **`POST /api/auth/login`** *(Rate-limited by IP & email)*
  - Body: `{ "email": "analyst@example.com", "password": "..." }`
  - Response `200`: `{ "user": { ... }, "token": "<jwt>" }` + sets `HttpOnly` `token` cookie.
  - Errors: `400 MISSING_CREDENTIALS` | `401 INVALID_CREDENTIALS` | `429 TOO_MANY_REQUESTS`.
- **`POST /api/auth/google`** *(Rate-limited by IP)*
  - Body: `{ "credential": "<google_id_token>" }`
  - Response `200`: `{ "user": { ... }, "token": "<jwt>" }`. Returns `503 GOOGLE_AUTH_UNAVAILABLE` if `GOOGLE_CLIENT_ID` is not configured, `403 UNVERIFIED_EMAIL` if Google email is unverified.
- **`POST /api/auth/logout`**
  - Increments `user.tokenVersion` (revoking all previously issued JWTs for the user) and clears the `token` cookie.
  - Response `200`: `{ "success": true, "message": "Logged out successfully." }`.
- **`GET /api/auth/me`** *(Auth required)*
  - Response `200`: `{ "user": { ... } }`.

---

## 3. BYOK Credential Vault (`/api/keys`)

All routes require `requireAuth`. Ciphertext, wrapped DEKs, nonces, auth tags, and concurrency versions are stripped by `ApiKey.toJSON()`.

- **`GET /api/keys`**
  - Response `200`: `{ "keys": [{ "provider": "openai", "keyMask": "sk-...abcd", "validationStatus": "verified", "lastValidatedAt": "..." }] }`.
- **`POST /api/keys/:provider`** *(Rate-limited)*
  - `:provider` in `mistral | openai | gemini | anthropic`.
  - Body: `{ "apiKey": "<raw_provider_secret>" }` (`validateOnSave: false` is rejected with `400 VALIDATION_REQUIRED`).
  - Validates live against the upstream provider before persisting. Zero DB writes occur on any failed/rate-limited/timed-out check. Concurrent stale replacements return `409 STALE_CREDENTIAL_UPDATE`.
  - Response `200`: `{ "success": true, "key": { ... }, "validation": { "status": "verified", "testedAt": "..." } }`.
- **`POST /api/keys/:provider/validate`** *(Rate-limited)*
  - Decrypts stored credential in memory with AAD verification, re-verifies upstream, and updates `validationStatus` with optimistic concurrency (`409 STALE_CREDENTIAL_UPDATE` if concurrently modified/deleted).
- **`DELETE /api/keys/:provider`**
  - Permanently removes the user's stored credential for `:provider` (`404 KEY_NOT_FOUND` if absent).
- **`POST /api/keys/rotate`** *(Burst + window rate-limited)*
  - Body: `{ "fromVersion": 1, "toVersion": 2 }` (`toVersion` must be strictly greater than `fromVersion`; downgrades return `400 KEK_DOWNGRADE_FORBIDDEN`). Re-wraps DEKs without decrypting underlying API keys.

---

## 4. Sessions, Datasets & Python Sandbox (`/api/sessions`)

All routes require `requireAuth` and scope strictly to `req.user._id` (cross-tenant IDs return `404 SESSION_NOT_FOUND`).

- **`GET /api/sessions?page=1&limit=20`**
  - Returns `{ "sessions": [...], "pagination": { "page": 1, "limit": 20, "total": 4, "totalPages": 1, "hasMore": false } }`.
- **`POST /api/sessions`**
  - Body: `{ "agentName": "Optional Title", "provider": "mistral", "model": "mistral-large-latest" }` (`provider`/`model` optional; when supplied, requires an eligible certified model and a `verified` user key).
- **`GET /api/sessions/:id`**
  - Returns `{ "session": { ... }, "messages": [...] }` ordered chronologically.
- **`PATCH /api/sessions/:id`**
  - Body: `{ "agentName": "New Title", "provider": "openai", "model": "gpt-4o" }`. Enforces paired provider/model compatibility, `MODEL_CATALOGUE` eligibility (`400 UNSUPPORTED_MODEL`), and verified key readiness (`400 CREDENTIAL_NOT_READY`).
- **`DELETE /api/sessions/:id`**
  - Deletes the session, all session messages, and `uploads/<userId>/<sessionId>/` (datasets + chart artifacts).
- **`DELETE /api/sessions/:id/messages`**
  - Clears message history for the session while retaining session configuration and dataset.
- **`POST /api/sessions/:id/dataset`** *(Rate-limited; raw binary body up to `10mb`)*
  - Headers: `Content-Type: application/octet-stream` (or `text/csv` / `application/json`), `X-Filename: <url_encoded_filename>`.
  - Supported extensions: `.csv`, `.tsv`, `.json`, `.ndjson` (binary NUL-containing files rejected).
  - Profiles columns, types, null counts, numeric min/max/mean, and sample rows (`<= 500` cols, `<= 50,000` rows, `<= 1,000,000` cells).
  - Response `200`: `{ "session": { ... }, "datasetMeta": { ... }, "datasetSummary": "..." }`.
- **`DELETE /api/sessions/:id/dataset`**
  - Removes the attached dataset file and resets `datasetMeta` / `datasetSummary`.
- **`POST /api/sessions/:id/execute`** *(Rate-limited)*
  - Body: `{ "code": "import pandas as pd\n..." }` (max 32 KB).
  - Executes inside an ephemeral `--network=none` Python 3.12 Docker container and extracts up to 4 validated PNG figures.
  - Response `200`: `{ "stdout": "...", "stderr": "...", "exitCode": 0, "timedOut": false, "durationMs": 410, "artifacts": [{ "filename": "<uuid>.png", "url": "/api/sessions/:id/artifacts/<uuid>.png", "sizeBytes": 18420 }] }`.
- **`GET /api/sessions/:id/artifacts/:filename`**
  - Serves session-scoped PNG charts with `Content-Type: image/png` and `X-Content-Type-Options: nosniff`.

---

## 5. Chat Completions & Agent Tool Loop (`/api/chat`)

### `POST /api/chat/completions` *(Auth required; per-user rate-limited & per-session concurrency-locked)*
- Body: `{ "sessionId": "<24_hex_object_id>", "content": "Analyze churn by region" }`.
- Resolves authoritative `provider` and `model` from the session, verifies `validationStatus === 'verified'`, decrypts the user's API key in memory with AAD verification, injects any attached `datasetSummary`, and runs up to 3 bounded tool-loop turns when the model emits ```` ```python-exec ```` blocks—persisting generated chart URLs on `message.attachments`.
