# Changelog

All notable changes to **Analyst Agent** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [2.0.0] - 2026-12-23

### Added
- **Multi-User Authentication & Identity (`/api/auth/*`):** Local email/password registration and sign-in (`bcrypt` 12 salt rounds), optional Google OAuth 2.0 ID token verification, `HttpOnly` + `SameSite=Lax` (`Secure` in production) session cookies alongside `Bearer` token support, and global JWT revocation via per-user `tokenVersion` counters on logout and OAuth linking.
- **AES-256-GCM Envelope-Encrypted BYOK Credential Vault (`/api/keys/*`):** Per-credential random 256-bit DEKs wrapped by versioned 256-bit Master KEKs (`ENCRYPTION_MASTER_KEY` / `ENCRYPTION_MASTER_KEY_V<N>`), cryptographic AAD binding (`userId` + `provider` + `v1`), mandatory pre-storage upstream provider validation, optimistic concurrency (`version` token + `409 STALE_CREDENTIAL_UPDATE`), and atomic KEK rotation.
- **Universal Multi-Provider Inference Adapters:** Unified `BaseAdapter` and `AdapterRegistry` supporting **Mistral AI** (`mistral-large-latest`), **OpenAI** (`gpt-4o`), **Google Gemini** (`gemini-4-carbon`, header-only `x-goog-api-key`), and **Anthropic** (`claude-sonnet-5-5`), with strict `providerOptions` plain-object validation and normalized error taxonomy.
- **Multi-Tenant Session Isolation & Configuration (`/api/sessions/*`):** Strict `userId`-scoped session CRUD, paginated session listing (`page`, `limit`), authoritative `PATCH /api/sessions/:id` provider/model binding with verified-credential readiness checks, and cascade deletion of messages, datasets, and chart artifacts.
- **Deterministic Dataset Upload & Profiler (`/api/sessions/:id/dataset`):** Raw streaming upload (up to 10 MB) and RFC-4180 / JSON / NDJSON profiling for `.csv`, `.tsv`, `.json`, and `.ndjson` datasets—computing column types, null counts, numeric min/mean/max summaries, and sample row previews.
- **Isolated Docker Python Sandbox & Agent Tool Loop (`/api/sessions/:id/execute`, `docker/sandbox/Dockerfile`):** Ephemeral Python 3.12 container execution (`--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--memory=256m`, `--memory-swap=256m`, `--cpus=0.5`, `--pids-limit=64`, `fsize`/`nofile` ulimits, non-root `1000:1000`), bounded multi-turn ```` ```python-exec ```` agent tool loop (up to 3 turns), and authenticated PNG chart artifact serving (`/api/sessions/:id/artifacts/:filename`).
- **Obsidian Precision Frontend Redesign (`client/src/`):**
  - Dedicated cookie-backed `AuthPage` (Sign In / Create Account with live runtime health indicator).
  - Persistent `AppShell` navigation rail (collapsible desktop sidebar, live session filter & history switcher, verified-key counter, and mobile slide-over drawer).
  - `HomePage` Workspace Overview with real API-driven KPI cards, analytical workflow blueprints, and searchable/filterable Recent Analysis table.
  - Split-pane `ChatPage` workbench with inline session rename, dynamic 4-provider model selector, drag-and-drop dataset attachment, chart lightbox, and collapsible `DatasetInspector` (**Schema**, **Preview**, **Sandbox**, and **Charts** tabs).
  - Enhanced `MarkdownRenderer` with one-click code copy, "Open in Sandbox" for Python blocks, automatic right-aligned tabular numbers, and table **Export CSV** download.
  - Upgraded `SettingsPage` BYOK Vault, accessible `ConfirmDialog` (replacing native `window.confirm`), and focus-managed `ApiKeyModal` clearing plaintext secrets across all 5 terminal outcomes.
- **CI & Automated Test Suites:** GitHub Actions workflow (`.github/workflows/ci.yml`), unified test runner (`scripts/run-tests.mjs`), Vitest unit suites (`dataset`, `chatService`, `sandbox`), multi-tenant integration suites (`auth`, `keys`, `sessions`, `chat_byok`), and opt-in live provider certification (`server/test/live_certification.js`).

### Changed
- Upgraded `server` `mongoose` to `^9.13.6` (resolving critical Mongoose and transitive MongoDB Node.js driver advisories to `0` production vulnerabilities).
- Enforced bounded chat history windows, per-session concurrency locks on chat completions, and bounded in-memory sliding-window rate limiters across auth, key operations, rotation, dataset upload, sandbox execution, and chat endpoints.

### Security
- Added `securityHeaders` middleware (`CSP`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, production `HSTS`) and `csrfProtection` Origin / `Sec-Fetch-Site` / Referer validation.
- Hardened `datasetProfiler` with strict column (`500`), row (`50,000`), and cell (`1,000,000`) DoS ceilings, null-prototype record maps, UTF-8 BOM handling across JSON/NDJSON/CSV/TSV, and `<dataset_summary>` prompt-tag neutralization.
- Hardened `sandboxRunner` with `fs.lstat` symlink rejection on container output artifacts, awaited `docker rm -f` cleanup on timeout, and PNG magic-byte verification.
- Rejected development fallback and `.env.example` placeholder secrets (`JWT_SECRET`, `ENCRYPTION_MASTER_KEY`) in `production`/`staging`, masked raw `5xx` internal errors in production, restricted `localhost` CORS origins to non-production, and added `TRUST_PROXY` configuration support.
- Redacted `Bearer`, `x-goog-api-key`, `x-api-key`, `sk-*`, `AIzaSy*`, and `mstrl_*` credential patterns in centralized error handling.

### Known Limitations
- Local `/api/auth/register` does not yet perform outbound email verification before Google OAuth email linking; public deployments enabling Google OAuth alongside open registration should integrate an email verification step.
- Rate limiters and active chat session locks are process-local in memory; multi-replica horizontal deployments should back them with Redis.
- Live upstream LLM calls and Docker daemon container execution require host-level provider API keys and a running Docker Engine with `analyst-sandbox:latest` built in the target deployment environment.

---

## [1.0.0] - 2026-11-13

### Added
- Initial decoupled MERN data analysis assistant with single-provider Mistral AI integration (`mistralService.js`), MongoDB session/message persistence, database circuit-breaker middleware (`dbCheck.js`), zero-dependency client navigation, and custom `MarkdownRenderer`.
