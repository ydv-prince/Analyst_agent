# Analyst Agent v2 — Phase 3.4 Integration Gap Analysis & Implementation Plan (Final Architecture Review)

**Role:** Senior Software Architect, Full-Stack Engineer, AI Infrastructure Engineer, and Application Security Reviewer  
**Workspace:** `C:\Users\psych\Desktop\Analyst_Agent\`  
**Target Branch:** `v2`  
**Current HEAD:** `a72cb95c2cbaf99cb51e7718a680d8b24b115c9b`  
**Accepted Baselines:**  
- Phase 3.1: Session Scoping and Multi-Tenant Authorization (Accepted)  
- Phase 3.2: Universal Multi-Provider Inference Adapters (Accepted)  
- Phase 3.3: Chat Controller Integration with BYOK Vault (Accepted & Remediated)  
**Status:** Planning & Gap Analysis Only (Phase 3.4 Implementation NOT Authorized / NOT Started)

---

## 1. Project Context & Accepted Baselines

The Analyst Agent v2 platform is transitioning from a single-provider prototype to an enterprise-grade multi-tenant architecture featuring Bring-Your-Own-Key (BYOK) credential management, universal multi-provider inference adapters (`mistral`, `openai`, `anthropic`, `gemini`), and session-level tenant isolation.

Prior engineering phases established the following accepted architectural baselines:
1. **Phase 3.1 (Session Scoping & Multi-Tenant Authorization):** Implemented strict tenant scoping on sessions and messages. All database queries enforce `{ userId: req.user._id }`. Cross-tenant queries return HTTP 404 `SESSION_NOT_FOUND` to prevent identifier enumeration.
2. **Phase 3.2 (Universal Multi-Provider Inference Adapters):** Standardized inference across Mistral, OpenAI, Anthropic, and Google Gemini using a unified `BaseAdapter` interface with contract normalization, plain-object validation, strict parameter allowlists, security redaction, and standardized `InferenceError` serialization.
3. **Phase 3.3 (Chat Controller Integration with BYOK Vault):** Integrated `POST /api/chat/completions` with user-owned credentials stored in MongoDB and decrypted in memory via AES-256-GCM envelope encryption bound with Authenticated Additional Data (`AAD`). Enforces strict provider validation, requires `validationStatus === 'verified'`, and validates model/provider compatibility. Backend regression tests currently pass at **118/118 tests**.

**Phase 3.4 Scope:** Full-stack integration connecting the React frontend (`client/src/`) to the accepted Phase 3.1, 3.2, and 3.3 backend capabilities. This document incorporates the final architectural consistency review (P34-FINAL-01 through P34-FINAL-04).

---

## 2. Pre-Inspection Git State

```powershell
git branch --show-current
# v2

git rev-parse HEAD
# a72cb95c2cbaf99cb51e7718a680d8b24b115c9b

git remote -v
# origin  https://github.com/ydv-prince/Analyst_agent.git (fetch)
# origin  https://github.com/ydv-prince/Analyst_agent.git (push)

git status --short
#  M client/src/services/api.js
#  M package.json
#  M server/.env.example
#  M server/src/controllers/authController.js
#  M server/src/controllers/chatController.js
#  M server/src/controllers/keyController.js
#  M server/src/controllers/sessionController.js
#  M server/src/middleware/errorHandler.js
#  M server/src/models/ApiKey.js
#  M server/src/models/Session.js
#  M server/src/routes/chatRoutes.js
#  M server/src/routes/keyRoutes.js
#  M server/src/routes/sessionRoutes.js
#  M server/src/server.js
#  M server/src/services/providerValidation.js
#  M server/src/utils/token.js
#  M server/src/utils/vault.js
#  M server/test/auth.test.js
#  M server/test/keys.test.js
#  M server/test/test_phase2.js
# ?? docs/
# ?? server/src/middleware/rateLimiter.js
# ?? server/src/services/adapters/
# ?? server/test/adapters.test.js
# ?? server/test/chat_byok.test.js
# ?? server/test/sessions.test.js
```

All existing tracked and untracked changes from Phases 1, 2, 2.1, 3.1, 3.2, and 3.3 are preserved in their entirety. No modifications to application code or configurations have been performed.

---

## 3. Executive Summary

A comprehensive source inspection of the frontend codebase (`client/src/`) against the accepted backend API endpoints reveals five primary integration gaps:
1. **Core Workflow Breakage (Chat):** The frontend chat client (`api.sendChatMessage`) transmits `{ sessionId, content }`, which is architecturally correct when a session is properly configured, but currently fails with HTTP 400 `MISSING_PROVIDER` because sessions are created with `provider: null` and the frontend lacks the `PATCH /api/sessions/:id` endpoint to establish the authoritative provider before sending messages.
2. **Complete Absence of BYOK Credential UI:** `SettingsPage.jsx` contains only a disabled, read-only placeholder input ("Managed on backend (server/.env)"). Users have no mechanism to input, view, validate, or delete API keys for any provider.
3. **Absence of Provider & Model Controls:** `ChatPage.jsx` hardcodes the model label to `currentSession?.model || 'mistral-large-latest'` and offers no selection controls.
4. **Lack of Authoritative Session Synchronization:** There is no mechanism to update session metadata when switching providers. Furthermore, the backend currently lacks a dedicated `PATCH /api/sessions/:id` endpoint.
5. **Dormant Session History:** `HomePage.jsx` displays a static placeholder ("No recent analysis history") without invoking `api.listSessions()`.

### Key Architectural Resolutions from Final Review:
- **Sole Source of Truth for Provider & Model (P34-FINAL-01):** The persisted, ownership-checked `Session` record in MongoDB is the sole authority for chat inference. Provider and model mutations occur exclusively through `PATCH /api/sessions/:id`. The chat completions endpoint resolves provider/model from the session record; client-supplied overrides in chat requests are rejected if they mismatch the persisted session.
- **Corrected Stage Dependency Ordering (P34-FINAL-02):** The backend `PATCH /api/sessions/:id` endpoint and its security tests are built and verified in **Stage 3** *before* the frontend UI selectors that depend on it are constructed in **Stage 4**.
- **Complete Credential Error Recovery Mapping (P34-FINAL-03):** All six backend credential error codes (`KEY_NOT_FOUND`, `UNVERIFIED_PROVIDER_KEY`, `INVALID_PROVIDER_KEY`, `EXPIRED_PROVIDER_KEY`, `RATE_LIMITED_PROVIDER_KEY`, `INVALID_CREDENTIAL_STATUS`) are mapped to concrete, actionable user recovery flows.
- **Accurate Test Command Specification (P34-FINAL-04):** Reconciled the root `package.json` test scripts with Phase 3.4 requirements, documenting exact existing commands and identifying the standalone invocation needed for `client/test_phase3_4.js`.
- **Elimination of Duplicate-Prone Post-Inference Retry:** Post-inference errors (where prompt and error bubble are already persisted in DB) do not provide a chat-completions retry button. Idempotent retry is formally deferred.
- **Strict Legacy Session Policy:** Legacy sessions (`provider: null`) are never silently defaulted to Mistral; chat input remains disabled until explicitly configured via `PATCH /api/sessions/:id`.

---

## 4. Current End-to-End Architecture & Workflow Tracing

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                   CLIENT (Browser)                                     │
│                                                                                        │
│   ┌────────────────────┐      ┌─────────────────────────┐      ┌───────────────────┐   │
│   │    HomePage.jsx    │      │       ChatPage.jsx      │      │  SettingsPage.jsx │   │
│   │ [Recent Sessions:  │      │ [Provider/Model Picker: │      │  [BYOK Vault UI:  │   │
│   │     DORMANT]       │      │         MISSING]        │      │     DISABLED]     │   │
│   └─────────┬──────────┘      └────────────┬────────────┘      └─────────┬─────────┘   │
│             │                              │                             │             │
│             └──────────────────────────────┼─────────────────────────────┘             │
│                                            ▼                                           │
│                              ┌───────────────────────────┐                             │
│                              │     AgentContext.jsx      │                             │
│                              │ (State & Screen Router)   │                             │
│                              └─────────────┬─────────────┘                             │
│                                            ▼                                           │
│                              ┌───────────────────────────┐                             │
│                              │   services/api.js (HTTP)  │                             │
│                              └─────────────┬─────────────┘                             │
└────────────────────────────────────────────┼───────────────────────────────────────────┘
                                             │ HTTP (Fetch with Same-Origin Cookie)
                                             ▼
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                              SERVER (Node.js / Express)                                │
│                                                                                        │
│   ┌────────────────────────────────────────────────────────────────────────────────┐   │
│   │ Middleware: requireDatabase -> requireAuth (sets req.user._id from JWT cookie) │   │
│   └────────────────────────────────────────┬───────────────────────────────────────┘   │
│                                            ▼                                           │
│       ┌────────────────────────────────────┼──────────────────────────────────┐        │
│       ▼                                    ▼                                  ▼        │
│ ┌───────────────┐                  ┌───────────────┐                  ┌──────────────┐ │
│ │  /api/keys    │                  │ /api/sessions │                  │  /api/chat   │ │
│ │(keyController)│                  │  (sessionCtrl)│                  │ (chatCtrl)   │ │
│ └─────┬─────────┘                  └───────┬───────┘                  └───────┬──────┘ │
│       │                                    │                                  │        │
│       ▼                                    ▼                                  ▼        │
│ ┌──────────────────────────────────────────────────┐        ┌────────────────────────┐ │
│ │      MongoDB Models (Tenant Scoped: userId)      │        │ Resolves Provider &    │ │
│ │  - ApiKey (AES-256-GCM + AAD v1)                 │◄───────┤ Model from Persisted   │ │
│ │  - Session (Sole Authority: provider, model)     │        │ Session Record         │ │
│ │  - Message (sessionId, content, role, isError)   │        └─────────┬──────────────┘ │
│ └──────────────────────────────────────────────────┘                  │                │
│                                                                       ▼                │
│                                                             ┌────────────────────────┐ │
│                                                             │ Decrypt BYOK Key (AAD) │ │
│                                                             └─────────┬──────────────┘ │
│                                                                       ▼                │
│                                                             ┌────────────────────────┐ │
│                                                             │ AdapterRegistry.js     │ │
│                                                             └─────────┬──────────────┘ │
│                                                                       ▼                │
│                                                   ┌──────────────────────────────────┐ │
│                                                   │ Universal Adapters (BaseAdapter) │ │
│                                                   │ - MistralAdapter                 │ │
│                                                   │ - OpenAIAdapter                  │ │
│                                                   │ - AnthropicAdapter               │ │
│                                                   │ - GeminiAdapter                  │ │
│                                                   └─────────────────┬────────────────┘ │
└─────────────────────────────────────────────────────────────────────┼──────────────────┘
                                                                      │ Upstream HTTPS
                                                                      ▼
                                                      ┌────────────────────────────────┐
                                                      │ External AI Provider APIs      │
                                                      │ (Mistral / OpenAI / Anthropic /│
                                                      │  Google Gemini)                │
                                                      └────────────────────────────────┘
```

### End-to-End Tracing Breakdown:

| Flow Stage | Current Backend Capability (`server/`) | Current Frontend State (`client/`) | Architecture Alignment / Gap |
| :--- | :--- | :--- | :--- |
| **1. Authentication** | JWT HttpOnly cookie verified via `requireAuth.js`. | Native `fetch` with `credentials: 'same-origin'`. | **Aligned** |
| **2. BYOK Credential Vault** | Endpoints `GET /api/keys`, `POST /api/keys/:provider`, `POST /api/keys/:provider/validate`, `DELETE /api/keys/:provider`. AES-256-GCM envelope encryption with AAD v1. | Zero methods in `api.js`. `SettingsPage.jsx` has disabled mock input. | **Critical (Gap 02)** |
| **3. Session Initialization** | `POST /api/sessions` accepts `{ agentName, model, provider }`. Scoped strictly to `req.user._id`. Legacy sessions have `provider: null`. | `startNewSession` sends only `{ agentName, model }` with hardcoded `mistral-large-latest`. `provider` defaults to `null`. | **Critical (Gap 01)** |
| **4. Session Metadata Update** | Backend currently **lacks** a `PATCH /api/sessions/:id` endpoint. | Frontend has no mechanism to update session metadata. | **Medium (Gap 04)** |
| **5. Chat Dispatch & Authority** | `POST /api/chat/completions` validates session ownership, retrieves persisted `session.provider` and `session.model`, decrypts user's verified BYOK key, and executes adapter. | `api.sendChatMessage` sends `{ sessionId, content }`. Chat immediately fails with 400 `MISSING_PROVIDER` because `session.provider` is null. | **Critical (Gap 01)** |
| **6. Provider / Model UI** | Backend supports 4 providers (`mistral`, `openai`, `anthropic`, `gemini`) and validates model compatibility via `isModelCompatibleWithProvider`. | `ChatPage.jsx` displays fixed string `mistral-large-latest`. No selectors or model catalogs exist. | **High (Gap 03)** |
| **7. Session History** | `GET /api/sessions` returns all sessions for user. | `HomePage.jsx` displays static empty card. `api.listSessions()` is never called. | **Medium (Gap 05)** |
| **8. Error Recovery** | Returns structured error envelope `{ error: { code, message } }`. Post-inference errors persist user and error messages in MongoDB. | Errors rendered as raw strings in chat bubbles. No navigation to Settings for key errors; retry semantics unhandled. | **Medium (Gap 06)** |

---

## 5. Original Gap IDs & Evidence-Based Technical Findings

### P34-GAP-01: Session Record Lacks Authoritative Provider Configuration (Chat Rejection)
- **Finding ID:** `P34-GAP-01`
- **Severity:** High / Core Workflow Failure
- **Source Files & Functions:**
  - `client/src/services/api.js`: `sendChatMessage` (lines 62-67)
  - `client/src/context/AgentContext.jsx`: `sendMessage` (lines 104-168), `startNewSession` (lines 68-84)
  - `server/src/controllers/chatController.js`: `handleChatCompletion` (lines 121-149)
- **Verified Current Behavior:**
  In `client/src/services/api.js`, `sendChatMessage` is defined as:
  ```javascript
  sendChatMessage: (sessionId, content) =>
    request('/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ sessionId, content })
    })
  ```
  This request signature is conceptually sound (the chat completions request relies on the session), but `startNewSession` creates sessions with `provider: null` because `provider` is omitted from the creation payload. Furthermore, the frontend has no `PATCH /api/sessions/:id` endpoint to establish an authoritative provider.
- **Evidence:**
  In `server/src/controllers/chatController.js` (lines 142-149):
  ```javascript
  if (session.provider && typeof session.provider === 'string' && SUPPORTED_PROVIDERS.includes(session.provider.toLowerCase().trim())) {
    selectedProvider = session.provider.toLowerCase().trim();
  } else {
    return res.status(400).json({
      error: {
        code: 'MISSING_PROVIDER',
        message: `An AI inference provider must be specified. Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
      }
    });
  }
  ```
  Every message dispatch from the UI triggers an immediate HTTP 400 `MISSING_PROVIDER` failure.
- **Expected Behavior (P34-FINAL-01):**
  The persisted `Session` record in MongoDB must be the sole authority for inference provider and model.
  1. New sessions must be created with an explicit, valid `{ provider, model }`.
  2. Provider and model changes must occur exclusively through `PATCH /api/sessions/:id`.
  3. Legacy sessions with `provider: null` must be updated via `PATCH /api/sessions/:id` before chat execution is allowed.
  4. If a client optionally includes `provider` or `model` in `POST /api/chat/completions`, the backend must strictly reject any mismatch against the persisted session record.
- **Gap:** The session document never establishes a provider, causing chat execution to fail.
- **Recommended Change:** Implement `PATCH /api/sessions/:id` (Stage 3), update `startNewSession` to establish valid provider/model upon creation, and update `sendChatMessage` to rely on the confirmed session.
- **Tests:** Add unit tests in `client/test_phase3_4.js` and `server/test/sessions.test.js` verifying that chat completions resolve metadata strictly from the persisted session.
- **Acceptance Criteria:** `POST /api/chat/completions` resolves provider and model from the persisted session and succeeds without returning `MISSING_PROVIDER`.

---

### P34-GAP-02: Complete Absence of Frontend BYOK Credential Management UI
- **Finding ID:** `P34-GAP-02`
- **Severity:** High / Core Workflow Failure
- **Source Files & Functions:**
  - `client/src/pages/SettingsPage.jsx` (lines 53-73)
  - `client/src/services/api.js` (lines 37-68)
  - `server/src/routes/keyRoutes.js` (lines 17-23)
  - `server/src/controllers/keyController.js` (lines 10-244)
- **Verified Current Behavior:**
  In `client/src/services/api.js`, zero BYOK key management methods exist. In `client/src/pages/SettingsPage.jsx`, the API configuration section consists of a disabled text input displaying `"Managed on backend (server/.env)"`.
- **Evidence:**
  `client/src/pages/SettingsPage.jsx` lines 58-69:
  ```jsx
  <input
    type="text"
    readOnly
    disabled
    placeholder="Managed on backend (server/.env)"
    className="w-full bg-black/30 border border-white/5 text-white/40 placeholder-white/20 rounded-xl px-4 py-3 text-sm font-mono cursor-not-allowed focus:outline-none"
  />
  ```
  The user cannot configure keys for `mistral`, `openai`, `anthropic`, or `gemini`.
- **Expected Behavior:**
  The frontend must provide an interactive BYOK Credential Manager supporting all four providers (`mistral`, `openai`, `anthropic`, `gemini`). It must consume the verified backend endpoints:
  - `GET /api/keys` to retrieve configured keys and validation statuses.
  - `POST /api/keys/:provider` to save new credentials (with `validateOnSave: true`).
  - `POST /api/keys/:provider/validate` to trigger on-demand validation.
  - `DELETE /api/keys/:provider` to delete credentials.
- **Gap:** Complete disconnect between the Phase 2/3.3 backend BYOK vault and the user interface.
- **Recommended Change:**
  1. Add `getKeys()`, `setKey(provider, apiKey, validateOnSave)`, `validateKey(provider)`, and `deleteKey(provider)` to `client/src/services/api.js`.
  2. Implement an interactive BYOK management card list in `SettingsPage.jsx` displaying masked keys (`keyMask`), validation status badges, validation timestamps, and action buttons (Save, Validate, Delete).
- **Tests:** Add tests in `client/test_phase3_4.js` validating key API payload serialization, masked key rendering, and status badge mapping.
- **Acceptance Criteria:** Users can enter, save, validate, and delete credentials for all 4 providers without exposing raw keys after submission.

---

### P34-GAP-03: Lack of Provider and Model Selection Controls in Chat Interface
- **Finding ID:** `P34-GAP-03`
- **Severity:** High / Core Workflow Failure
- **Source Files & Functions:**
  - `client/src/pages/ChatPage.jsx` (lines 76-85)
  - `client/src/context/AgentContext.jsx` (lines 20-35)
- **Verified Current Behavior:**
  In `ChatPage.jsx`, the header statically renders:
  ```jsx
  <div className="text-xs font-mono text-white/40">
    {currentSession?.model || 'mistral-large-latest'}
  </div>
  ```
  There is no dropdown or selector for inference provider (`mistral`, `openai`, `anthropic`, `gemini`) and no selector for compatible models.
- **Evidence:**
  `ChatPage.jsx` contains no UI elements allowing provider or model changes. Users cannot select between supported providers or compatible models.
- **Expected Behavior:**
  The chat interface must provide intuitive provider and model selectors in the header or configuration area. Selection must be constrained to compatible models per provider based on centralized configuration. Changing a selector must trigger `PATCH /api/sessions/:id` to update the authoritative session record before subsequent chat messages are sent.
- **Gap:** Multi-provider capabilities of the Phase 3.2 adapters are inaccessible to the end user.
- **Recommended Change:** Implement a provider selector (`mistral`, `openai`, `anthropic`, `gemini`) and a dynamic model selector in Stage 4 (after Stage 3 establishes the backend PATCH endpoint).
- **Tests:** Component interaction tests verifying that changing the provider updates the model selector options to compatible candidates and triggers `updateSession`.
- **Acceptance Criteria:** User can switch providers and models directly in the chat interface prior to sending prompts; updates are confirmed via PATCH.

---

### P34-GAP-04: Session Provider & Model Inconsistency on Provider Switch
- **Finding ID:** `P34-GAP-04`
- **Severity:** Medium / Synchronization
- **Source Files & Functions:**
  - `server/src/routes/sessionRoutes.js` (lines 14-26)
  - `server/src/controllers/sessionController.js` (lines 8-164)
  - `client/src/context/AgentContext.jsx` (lines 87-101)
- **Verified Current Behavior:**
  `server/src/routes/sessionRoutes.js` exposes only `GET /`, `POST /`, `GET /:id`, and `DELETE /:id/messages`. There is **no route** for updating an existing session. If a user switches providers during an active session, the backend session document retains its initial metadata.
- **Evidence:**
  `server/src/routes/sessionRoutes.js` lacks `router.patch('/:id', ...)`. There is no controller method in `sessionController.js` for updating session properties.
- **Expected Behavior (P34-FINAL-01):**
  An explicit `PATCH /api/sessions/:id` endpoint must exist to update session metadata (`provider`, `model`, `agentName`). The frontend must update session metadata through this endpoint before dispatching inference under a new provider. The persisted session record is the sole authority for inference; chat completions cannot override session metadata.
- **Gap:** Missing backend update endpoint and frontend synchronization mechanism.
- **Recommended Change:** Implement `updateSession` in `sessionController.js`, mount `PATCH /:id` in `sessionRoutes.js` in Stage 3, and wire frontend selectors to it in Stage 4.
- **Tests:** Add integration tests in `server/test/sessions.test.js` verifying tenant isolation, input validation, and model compatibility checks on `PATCH /api/sessions/:id`.
- **Acceptance Criteria:** Provider and model updates are persisted to MongoDB under the authenticated user's ownership and returned to the client.

---

### P34-GAP-05: "Recent Analysis" Session History Never Fetched or Displayed
- **Finding ID:** `P34-GAP-05`
- **Severity:** Medium / UX Deficiency
- **Source Files & Functions:**
  - `client/src/pages/HomePage.jsx` (lines 120-131)
  - `client/src/context/AgentContext.jsx` (lines 87-101)
- **Verified Current Behavior:**
  `HomePage.jsx` renders a static placeholder:
  ```jsx
  <div className="w-full py-12 px-6 rounded-3xl bg-white/[0.02] border border-white/5 flex flex-col items-center justify-center text-center">
    <HistoryIcon className="w-12 h-12 text-white/10 mb-3" />
    <p className="text-white/40 text-sm">No recent analysis history</p>
  </div>
  ```
  `api.listSessions()` is never invoked.
- **Evidence:**
  Inspection of `HomePage.jsx` confirms no `useEffect` or state hook retrieves past sessions from the backend.
- **Expected Behavior:**
  On mount, `HomePage.jsx` must fetch the authenticated user's chronological sessions via `api.listSessions()` and render them with title, provider/model badges, timestamp, and resume click handlers.
- **Gap:** Existing sessions cannot be viewed or resumed from the dashboard.
- **Recommended Change:** Add session list fetching in `HomePage.jsx` or `AgentContext.jsx` (implemented in Stage 3). Render a list of session cards that call `loadSession(id)` and navigate to `SCREENS.CHAT`.
- **Tests:** Verify in `client/test_phase3_4.js` that `listSessions` is invoked and mapped correctly to session cards.
- **Acceptance Criteria:** Authenticated user sees their past sessions on the home screen and can click any session to resume it.

---

### P34-GAP-06: Incomplete Credential Error Recovery & Duplicate-Prone Retry UX
- **Finding ID:** `P34-GAP-06`
- **Severity:** Medium / UX Deficiency
- **Source Files & Functions:**
  - `client/src/pages/ChatPage.jsx` (lines 100-140)
  - `client/src/context/AgentContext.jsx` (lines 145-165)
  - `server/src/controllers/chatController.js` (lines 188-216)
- **Verified Current Behavior:**
  When `api.sendChatMessage` throws an error, `AgentContext.jsx` catches it and creates a generic error bubble:
  ```javascript
  const errorBubble = {
    id: `err-${Date.now()}`,
    sessionId: activeSession.id,
    content: `Error: ${err.message}`,
    role: 'assistant',
    timestamp: new Date().toISOString(),
    isError: true
  };
  setMessages((prev) => [...prev, errorBubble]);
  ```
  The user is presented with raw error text. Credential errors (`KEY_NOT_FOUND`, `UNVERIFIED_PROVIDER_KEY`, `INVALID_PROVIDER_KEY`, `EXPIRED_PROVIDER_KEY`, `RATE_LIMITED_PROVIDER_KEY`, `INVALID_CREDENTIAL_STATUS`) offer no direct navigation to Settings. If inference failed post-inference (after persisting user prompt in DB), resending the prompt creates duplicate user messages.
- **Evidence:**
  `ChatPage.jsx` message rendering has no conditional actions for `isError` bubbles (no "Configure API Key" button).
- **Expected Behavior (P34-FINAL-03):**
  1. Map all 6 credential error codes to concrete, actionable UI actions (e.g., "Configure in Settings", "Validate Key in Settings").
  2. For pre-inference validation failures, preserve the unsent prompt in the input area for user correction and resubmission.
  3. For post-inference execution failures, clearly display the error bubble and inform the user that their prompt was recorded. **Do not provide a retry button calling the chat completion endpoint again**, preventing duplicate conversation turns.
- **Gap:** Incomplete error handling coverage; lack of actionable recovery paths; potential duplicate turns if post-inference failures are retried naively.
- **Recommended Change:** Implement the complete credential error recovery mapping in `ChatPage.jsx` and `AgentContext.jsx` in Stage 5. Strictly avoid duplicate-prone retries for persisted prompts.
- **Tests:** Test error code parsing, button rendering, and prompt retention in `client/test_phase3_4.js`.
- **Acceptance Criteria:** Users can click a direct link to Settings on all credential errors; unsent prompts are preserved for pre-inference corrections; no ordinary retry creates duplicate conversation turns.

---

### P34-GAP-07: Hardcoded Hero Branding on Dashboard
- **Finding ID:** `P34-GAP-07`
- **Severity:** Low / Usability
- **Source Files & Functions:**
  - `client/src/pages/HomePage.jsx` (lines 35-37, 50-65)
- **Verified Current Behavior:**
  The top header displays fixed text `"Mistral Analyst"` and the hero banner explicitly advertises Mistral features, conflicting with the multi-provider platform architecture.
- **Evidence:**
  `client/src/pages/HomePage.jsx` line 36: `<h1 ...>Mistral Analyst</h1>`.
- **Expected Behavior:**
  The dashboard should display neutral multi-provider agent branding (e.g., "Analyst Agent") or dynamically reflect the user's active/default provider preference.
- **Gap:** Outdated single-provider branding misrepresents platform capabilities.
- **Recommended Change:** Update static branding strings in `HomePage.jsx` to reflect "Analyst Agent" and multi-provider AI support (implemented in Stage 4).
- **Tests:** Verify brand text rendering in `client/test_phase3_4.js`.
- **Acceptance Criteria:** UI consistently reflects the unified multi-provider Analyst Agent brand.

---

## 6. Exact Existing Backend API Contracts (Verified from Source)

### A. BYOK Credential Vault Endpoints (`server/src/routes/keyRoutes.js`)

All endpoints require database availability (`requireDatabase`) and authentication (`requireAuth`). Tenant identity is derived strictly from `req.user._id`.

#### 1. `GET /api/keys`
- **Controller:** `keyController.getKeys`
- **Request:** Empty body.
- **Response (200 OK):**
  ```json
  {
    "keys": [
      {
        "_id": "6734c7a5f1e8a93b4c123456",
        "id": "6734c7a5f1e8a93b4c123456",
        "userId": "6734c7a5f1e8a93b4c111111",
        "provider": "openai",
        "keyVersion": 1,
        "aadVersion": "v1",
        "keyMask": "••••1234",
        "validationStatus": "verified",
        "lastValidatedAt": "2026-11-14T20:00:00.000Z",
        "createdAt": "2026-11-14T19:55:00.000Z",
        "updatedAt": "2026-11-14T20:00:00.000Z"
      }
    ]
  }
  ```
- **Security Invariant:** Ciphertext (`encryptedKey`), wrapped DEK (`wrappedDek`), IV (`nonce`), and tag (`authTag`) are stripped via `ApiKey.prototype.toJSON()`.

#### 2. `POST /api/keys/:provider`
- **Controller:** `keyController.setKey`
- **URL Parameters:** `:provider` (one of `mistral`, `openai`, `anthropic`, `gemini`)
- **Request Body:**
  ```json
  {
    "apiKey": "sk-proj-abc123xyz456...",
    "validateOnSave": true
  }
  ```
  - `apiKey`: String, minimum 8 characters (strictly validated).
  - `validateOnSave`: Boolean (optional, defaults to `true`).
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "key": {
      "id": "6734c7a5f1e8a93b4c123456",
      "provider": "openai",
      "keyMask": "••••456...",
      "validationStatus": "verified",
      "lastValidatedAt": "2026-11-14T20:05:00.000Z"
    },
    "validation": {
      "valid": true,
      "status": "verified",
      "code": "VALID",
      "message": "OpenAI API key verified successfully.",
      "testedAt": "2026-11-14T20:05:00.000Z"
    }
  }
  ```
- **Error Responses:**
  - `400 UNSUPPORTED_PROVIDER`: Provider not in `['mistral', 'gemini', 'openai', 'anthropic']`.
  - `400 INVALID_PAYLOAD`: Missing key or length < 8 chars.
  - `400 INVALID_PROVIDER_KEY` / `EXPIRED_PROVIDER_KEY`: Pre-storage validation failed upstream when `validateOnSave: true`.

#### 3. `POST /api/keys/:provider/validate`
- **Controller:** `keyController.validateKey`
- **URL Parameters:** `:provider`
- **Request Body:** None.
- **Behavior:** Decrypts the stored key in memory using AAD v1, tests it against upstream provider metadata endpoints with a 6-second timeout, updates `validationStatus` and `lastValidatedAt` in MongoDB, and returns the result.
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "key": {
      "id": "6734c7a5f1e8a93b4c123456",
      "provider": "anthropic",
      "keyMask": "••••7890",
      "validationStatus": "verified",
      "lastValidatedAt": "2026-11-14T20:10:00.000Z"
    },
    "validation": {
      "valid": true,
      "status": "verified",
      "code": "VALID",
      "message": "Anthropic API key verified successfully.",
      "testedAt": "2026-11-14T20:10:00.000Z"
    }
  }
  ```
- **Error Responses:** `404 KEY_NOT_FOUND`, `400 UNSUPPORTED_PROVIDER`, `500 CREDENTIAL_DECRYPTION_FAILED`.

#### 4. `DELETE /api/keys/:provider`
- **Controller:** `keyController.deleteKey`
- **URL Parameters:** `:provider`
- **Response (200 OK):**
  ```json
  {
    "success": true,
    "message": "Credential for provider 'openai' removed successfully."
  }
  ```
- **Error Responses:** `404 KEY_NOT_FOUND`, `400 UNSUPPORTED_PROVIDER`.

#### 5. `POST /api/keys/rotate`
- **Controller:** `keyController.rotateKeys`
- **Scope Distinction:** This endpoint re-wraps existing DEKs under a new server master Key Encryption Key (`KEK`). **It is not an end-user API key replacement endpoint.** Replacing an API key is performed via `POST /api/keys/:provider`. The frontend BYOK UI must not expose `/api/keys/rotate` to standard users.

---

### B. Session Management Endpoints (`server/src/routes/sessionRoutes.js`)

#### 1. `GET /api/sessions`
- **Controller:** `sessionController.listSessions`
- **Response (200 OK):**
  ```json
  {
    "sessions": [
      {
        "_id": "6734c7a5f1e8a93b4c999999",
        "id": "6734c7a5f1e8a93b4c999999",
        "userId": "6734c7a5f1e8a93b4c111111",
        "agentName": "Data analyst",
        "provider": "openai",
        "model": "gpt-4o",
        "createdAt": "2026-11-14T19:00:00.000Z"
      }
    ]
  }
  ```

#### 2. `POST /api/sessions`
- **Controller:** `sessionController.createSession`
- **Request Body:**
  ```json
  {
    "agentName": "Data Analyst",
    "provider": "openai",
    "model": "gpt-4o"
  }
  ```
  - `provider`: Optional in schema (defaults to `null`). If supplied, validated against `SUPPORTED_PROVIDERS`.
  - `model`: Optional (schema defaults to `'mistral-large-latest'`).
- **Response (201 Created):** Created session document.

#### 3. `GET /api/sessions/:id`
- **Controller:** `sessionController.getSessionById`
- **Response (200 OK):**
  ```json
  {
    "session": {
      "id": "6734c7a5f1e8a93b4c999999",
      "provider": "openai",
      "model": "gpt-4o"
    },
    "messages": [
      {
        "_id": "6734c7a5f1e8a93b4c888888",
        "sessionId": "6734c7a5f1e8a93b4c999999",
        "content": "Hello",
        "role": "user",
        "timestamp": "2026-11-14T19:01:00.000Z",
        "isError": false
      }
    ]
  }
  ```
- **Tenant Isolation:** Scoped with `Session.findOne({ _id: id, userId })`. Cross-tenant requests return 404 `SESSION_NOT_FOUND`.

#### 4. Proposed Endpoint: `PATCH /api/sessions/:id` (Implemented in Stage 3)
- **Target Route:** `PATCH /api/sessions/:id`
- **Controller:** `sessionController.updateSession`
- **Request Body:**
  ```json
  {
    "provider": "anthropic",
    "model": "claude-3-5-sonnet-20241022",
    "agentName": "Financial Analyst"
  }
  ```
- **Contract & Validation Rules (P34-FINAL-01 & Atomic Coupled-Pair Clarification):**
  - Authenticated user ownership enforced strictly via `Session.findOne({ _id: id, userId: req.user._id })`.
  - Non-existent or cross-tenant session returns 404 `SESSION_NOT_FOUND`.
  - **Coupled Provider/Model Requirement:** If `provider` or `model` is supplied, **both must be supplied together**. Supplying `provider` without `model`, or `model` without `provider`, is strictly rejected with HTTP 400 `INVALID_PAYLOAD` (`"When updating session provider or model, both fields must be supplied together."`).
  - **Pre-Modification Validation:** The provider/model combination is validated using `SUPPORTED_PROVIDERS.includes(provider)` and `isModelCompatibleWithProvider(model, provider)` **before** any database modification occurs. Incompatible combinations return HTTP 400 `CONFIG_ERROR`.
  - **Atomic Updates:** `provider` and `model` are updated together atomically in MongoDB. The session document is never left in an inconsistent intermediate state with a provider and an incompatible model.
  - **No Silent Defaulting:** The backend never silently selects a default model when changing providers; the client must explicitly specify a verified compatible model.
  - **Independent `agentName` Updates:** `agentName` (trimmed non-empty string) may be updated independently without supplying `provider` or `model`, or updated alongside them.
  - **Strict Payload Whitelist:** Rejects empty payloads (`{}`), unknown fields (e.g., `userId`, `_id`, `createdAt`, `environmentId`), invalid non-string or whitespace-only values, and incomplete provider/model pairs with HTTP 400.
  - **Failure Invariant:** Any failed validation, bad payload, or cross-tenant access leaves the persisted session in MongoDB completely unchanged.
- **Response (200 OK):** Returns the updated session document.

---

### C. Chat Completions Endpoint (`server/src/routes/chatRoutes.js`)

#### `POST /api/chat/completions`
- **Controller:** `chatController.handleChatCompletion`
- **Request Body (P34-FINAL-01):**
  ```json
  {
    "sessionId": "6734c7a5f1e8a93b4c999999",
    "content": "Analyze quarterly revenue trends",
    "provider": "openai",
    "model": "gpt-4o",
    "providerOptions": {}
  }
  ```
  - `sessionId`: Required valid MongoDB ObjectId.
  - `content`: Required non-empty string.
  - `provider` & `model`: Optional assertion fields.
- **Inference Authority & Mismatch Rejection Rule (P34-FINAL-01):**
  1. The chat completions controller resolves the inference provider and model **strictly from the persisted, ownership-checked session record** (`session.provider` and `session.model`).
  2. The chat completion request **cannot override** the persisted session configuration.
  3. If `provider` or `model` are explicitly supplied in the request body, the backend strictly verifies that they match `session.provider` and `session.model`. If a mismatch is detected, the backend rejects the request immediately with HTTP 400 `CONFIG_ERROR`:
     ```json
     {
       "error": {
         "code": "CONFIG_ERROR",
         "message": "Supplied provider/model does not match the persisted session configuration. Update session via PATCH /api/sessions/:id first."
       }
     }
     ```
  4. If `session.provider` is null or invalid (e.g. legacy session), the backend rejects the request with HTTP 400 `MISSING_PROVIDER`.
- **Response (200 OK):**
  ```json
  {
    "_id": "6734c7a5f1e8a93b4c777777",
    "sessionId": "6734c7a5f1e8a93b4c999999",
    "content": "Quarterly revenue increased by 14%...",
    "role": "assistant",
    "timestamp": "2026-11-14T19:02:00.000Z",
    "isError": false
  }
  ```
- **Pre-Inference Error Envelopes (No Messages Persisted in MongoDB):**
  - `400 INVALID_SESSION_ID`: Invalid MongoDB ObjectId format.
  - `400 INVALID_MESSAGE_CONTENT`: Empty or non-string message text.
  - `401 AUTHENTICATION_REQUIRED`: Missing or invalid session JWT.
  - `404 SESSION_NOT_FOUND`: Session does not exist or belongs to another user.
  - `400 INVALID_PROVIDER`: Supplied provider is not a non-empty string.
  - `400 UNSUPPORTED_PROVIDER`: Provider not in supported list.
  - `400 MISSING_PROVIDER`: Session has no valid provider configured (`session.provider` is null).
  - `404 KEY_NOT_FOUND`: No credential configured for the session's provider.
  - `400 UNVERIFIED_PROVIDER_KEY`: Credential exists but status is `'unverified'`.
  - `400 RATE_LIMITED_PROVIDER_KEY`: Credential status is `'rate_limited'`.
  - `400 INVALID_PROVIDER_KEY`: Credential status is `'invalid'`.
  - `400 EXPIRED_PROVIDER_KEY`: Credential status is `'expired'`.
  - `400 INVALID_CREDENTIAL_STATUS`: Credential status unrecognized.
  - `500 CREDENTIAL_DECRYPTION_FAILED`: AAD or cryptographic authentication failed.
  - `400 INVALID_MODEL`: Model is not a non-empty string.
  - `400 CONFIG_ERROR`: Model belongs to another provider, or client-supplied provider/model does not match persisted session.
- **Post-Inference Execution Error Envelopes (User & Error Messages Persisted in MongoDB):**
  When adapter inference fails during `adapter.generateCompletion()`:
  - User prompt has **already been persisted** to MongoDB.
  - An assistant message bubble with `isError: true` and `content: "Error: <safeMessage>"` is persisted to MongoDB.
  - HTTP Status: 401 (`AUTH_FAILED`), 429 (`RATE_LIMITED`), 504 (`TIMEOUT`), 502 (`NETWORK_ERROR` / `MALFORMED_RESPONSE`), or 400 (`CONTENT_FILTER`).
  - Response Body:
    ```json
    {
      "error": {
        "code": "RATE_LIMITED",
        "message": "Upstream provider rate limit exceeded. Please retry later."
      },
      "message": {
        "_id": "6734c7a5f1e8a93b4c666666",
        "sessionId": "6734c7a5f1e8a93b4c999999",
        "content": "Error: Upstream provider rate limit exceeded. Please retry later.",
        "role": "assistant",
        "timestamp": "2026-11-14T19:02:05.000Z",
        "isError": true
      }
    }
    ```

---

## 7. Session & Provider/Model State Design (P34-FINAL-01 & Legacy Sessions)

### A. Sole Authority: Persisted Session Record (P34-FINAL-01)

The persisted, ownership-checked `Session` record in MongoDB is the **sole authority** for the provider and model used by chat inference:

```
[User Changes Provider/Model in UI Selector]
                     │
                     ▼
  [Client issues PATCH /api/sessions/:id { provider, model }]
                     │
                     ▼
  [Server: Session.findOne({ _id: id, userId: req.user._id })]
        ├── Cross-tenant / not found ──> Return 404 SESSION_NOT_FOUND
        ├── Incompatible model ─────────> Return 400 CONFIG_ERROR
        └── Valid ──────────────────────> Persist to DB, return 200 OK { session }
                     │
                     ▼
  [Client receives 200 OK -> Updates local React currentSession state]
                     │
                     ▼
  [Client sends POST /api/chat/completions { sessionId, content }]
                     │
                     ▼
  [Server: Looks up session -> Resolves provider & model from session record]
        ├── Client sent mismatched provider/model ──> Return 400 CONFIG_ERROR
        └── Matches or omitted ─────────────────────> Proceed with inference
```

#### Invariants:
1. **Exclusive Mutation via PATCH:** Provider and model changes occur exclusively through `PATCH /api/sessions/:id`.
2. **Coupled Atomic Updates:** If `provider` or `model` is updated, both must be supplied together in the PATCH payload and validated for compatibility before atomic persistence. The session is never left with an incompatible pair.
3. **Chat Resolves from Session:** `chatController.js` resolves provider and model from the persisted session record after verifying user ownership.
4. **No Overrides:** Chat requests cannot override the persisted session configuration.
5. **Mismatch Rejection:** If `provider` or `model` are transmitted in `POST /api/chat/completions`, the backend strictly rejects any divergence from `session.provider` or `session.model`.
6. **No Stale State:** No inference occurs using stale, conflicting, or unconfirmed client state.
7. **Confirmation Precedent:** Frontend `currentSession` state is updated **only after receiving HTTP 200 confirmation** from `PATCH /api/sessions/:id`.

---

### B. Explicit Handling of Legacy Sessions

Legacy sessions with `provider: null` are never silently defaulted to Mistral, and backend validation will not be weakened.

#### Mandatory Legacy Session Workflow:
1. **Detection on Load:** When the frontend loads a session via `GET /api/sessions/:id`, it inspects `session.provider`.
2. **Unconfigured Flag:** If `session.provider` is `null`, missing, or unsupported, the frontend marks the session as `requiresProviderConfiguration: true`.
3. **Disabled Chat Interface:** The chat input area and send button are strictly disabled while `requiresProviderConfiguration === true`.
4. **Configuration Prompt:** A prominent configuration banner or modal prompts the user to select an active inference provider and compatible model.
5. **Authoritative Update via PATCH:** When the user selects a provider and model, the client issues `PATCH /api/sessions/:id` with `{ provider, model }`.
6. **Backend Enforcement:** The backend enforces ownership, validates the provider against `SUPPORTED_PROVIDERS`, and validates model compatibility.
7. **Confirmation & Enablement:** Upon receiving HTTP 200 confirmation, the frontend clears `requiresProviderConfiguration`, sets `currentSession.provider`, and enables the chat input.
8. **Failure Handling:** If the PATCH request fails, the previous state is retained, chat submission remains disabled, an actionable error banner is displayed, and the user is permitted to retry the configuration update.

---

### C. Client Preference State vs. Server-Authoritative State

A strict separation is enforced between transient client preferences and authoritative session records:

```
┌─────────────────────────────────────────────────────────────┐
│                        BROWSER STORAGE                      │
│                                                             │
│  localStorage:                                              │
│  - "preferred_default_provider": "openai"                   │
│  - "preferred_default_model": "gpt-4o"                      │
│  (NON-SENSITIVE DEFAULT PREFERENCES ONLY)                   │
│                                                             │
│  STRICTLY FORBIDDEN IN localStorage / sessionStorage:       │
│  ❌ Raw API Keys                                            │
│  ❌ Decrypted secrets / tokens                              │
│  ❌ Chat completion text / message history                  │
│  ❌ Session ownership overrides                             │
└─────────────────────────────────────────────────────────────┘
                              │
                              │ Fallback on "New Session"
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                   AUTHORITATIVE SESSION RECORD              │
│                                                             │
│  Restored strictly from:                                    │
│  GET /api/sessions/:id -> { provider, model, agentName }    │
│                                                             │
│  - Never overwritten by localStorage values upon load       │
│  - Restored accurately on page refresh                      │
│  - Confirmed via PATCH before local state transition        │
└─────────────────────────────────────────────────────────────┘
```

#### Session Lifecycle State Matrix:

| Lifecycle Event | Source of Truth | Action / State Transition | Failure Mode / Fallback |
| :--- | :--- | :--- | :--- |
| **1. Create New Session** | User selection or `localStorage` default preference | `POST /api/sessions` with explicit `{ provider, model }`. | If API fails, display error toast; do not transition to Chat screen. |
| **2. Load Existing Session** | Backend `GET /api/sessions/:id` | Restore `currentSession` strictly from server response. `localStorage` is **ignored**. | If 404, display "Session not found", navigate back to Home. |
| **3. Load Legacy Session (`provider: null`)** | Backend `GET /api/sessions/:id` | Detect unconfigured provider; disable chat input; prompt user for provider/model selection. | If user cancels, chat remains disabled until configured. |
| **4. Switch Sessions** | Backend `GET /api/sessions/:id` | Fetch target session and messages; replace active session state completely. | If fetch fails, keep current session active and display toast. |
| **5. Refresh Page** | URL hash `#chat` + stored active `sessionId` | Re-fetch `GET /api/sessions/:id`. Populate provider and model from server response. | If invalid session ID, redirect to `#home`. |
| **6. Change Provider / Model** | User UI interaction | Dispatch `PATCH /api/sessions/:id`. Update local React state **only after 200 OK**. | If PATCH returns 400/404/500, revert UI dropdowns to previous server state. |
| **7. Failed Session Update** | Previous server state | Revert dropdown selection to matching `currentSession.provider` / `currentSession.model`. | Display error banner indicating update failure. |

---

## 8. Centralized Provider/Model Configuration & Compatibility

### Separation of Compatible Identifiers from Verified Availability
To maintain technical discipline:
1. **No Claims of Guaranteed Availability:** Static lists represent **illustrative/unverified examples**, not guaranteed available models. No external discovery or verification has been performed during this documentation-only task.
2. **Three Explicit Categories:**
   - **Verified Recommended Defaults:** None are currently verified against upstream providers in this documentation task. The final selection of verified default models is formally tracked as an **unresolved decision** requiring user guidance.
   - **Curated Illustrative Model Examples:** Model identifiers conforming to backend regex patterns, provided for UI demonstration and development testing only.
   - **Optional Custom Model Identifiers:** User-entered model strings, validated against provider prefix compatibility rules.
3. **Backend Regex Compatibility Authority:** The backend function `isModelCompatibleWithProvider(model, provider)` remains the authoritative gate for compatibility during session creation and `PATCH /api/sessions/:id`. A matching prefix does **not** guarantee that an upstream account has quota, access, or subscription tier permissions for that model.
4. **No Live Discovery Requirement:** Upstream dynamic model discovery (`GET /models`) is deferred as optional future work.

```javascript
// client/src/config/providers.js
// NOTE: Model identifiers below are curated illustrative examples, NOT verified current defaults.
export const PROVIDER_CONFIG = {
  mistral: {
    displayName: 'Mistral AI',
    defaultModelExample: 'mistral-large-latest',
    illustrativeModels: [
      { id: 'mistral-large-latest', name: 'Mistral Large (Example)', verified: false },
      { id: 'mistral-small-latest', name: 'Mistral Small (Example)', verified: false },
      { id: 'codestral-latest', name: 'Codestral (Example)', verified: false }
    ]
  },
  openai: {
    displayName: 'OpenAI',
    defaultModelExample: 'gpt-4o',
    illustrativeModels: [
      { id: 'gpt-4o', name: 'GPT-4o (Example)', verified: false },
      { id: 'gpt-4o-mini', name: 'GPT-4o Mini (Example)', verified: false },
      { id: 'o1-preview', name: 'o1 Preview (Example)', verified: false }
    ]
  },
  anthropic: {
    displayName: 'Anthropic',
    defaultModelExample: 'claude-3-5-sonnet-20241022',
    illustrativeModels: [
      { id: 'claude-3-5-sonnet-20241022', name: 'Claude 3.5 Sonnet (Example)', verified: false },
      { id: 'claude-3-haiku-20240307', name: 'Claude 3 Haiku (Example)', verified: false }
    ]
  },
  gemini: {
    displayName: 'Google Gemini',
    defaultModelExample: 'gemini-1.5-pro',
    illustrativeModels: [
      { id: 'gemini-1.5-pro', name: 'Gemini 1.5 Pro (Example)', verified: false },
      { id: 'gemini-1.5-flash', name: 'Gemini 1.5 Flash (Example)', verified: false }
    ]
  }
};
```

---

## 9. BYOK Credential UX & Technical Secret Handling Requirements

### A. Settings UI Specification (`SettingsPage.jsx`)
The Settings page must present an interactive BYOK Credential Manager featuring a card for each of the four supported providers:

```
┌─────────────────────────────────────────────────────────────────┐
│ Mistral AI                                 [ Status: Verified ] │
│ Key: ••••••••••••a1b2                      Last tested: 2m ago  │
│ [ Validate Key ]  [ Change Key ]  [ Remove ]                    │
└─────────────────────────────────────────────────────────────────┘
┌─────────────────────────────────────────────────────────────────┐
│ OpenAI                                  [ Status: Not Configured ]
│ Enter API Key: [ sk-proj-.................... ]                 │
│ [x] Validate with provider on save                              │
│ [ Save Credential ]                                             │
└─────────────────────────────────────────────────────────────────┘
```

#### Credential Status Badges:
- `verified` (Green): Key validated and ready for inference.
- `unverified` (Amber): Key saved without validation (`validateOnSave: false`).
- `invalid` (Red): Upstream provider rejected the key (HTTP 401).
- `expired` (Red): Upstream provider reported token expiration.
- `rate_limited` (Purple): Upstream provider reported rate limits during validation.
- `not_configured` (Gray): No record exists in MongoDB for this provider.

---

### B. Realistic Technical Secret Handling Requirements

Claims of guaranteed complete in-memory erasure of JavaScript strings are technically unsound due to browser engine string interning and garbage collection mechanics. The following concrete web-engineering security guarantees must be enforced:
1. **Transient State Lifecycle:** Raw API keys exist solely in transient React component state (`useState`) during user entry.
2. **Prompt State Clearance:** Upon form submission (or modal cancellation), state variables holding the raw key are immediately overwritten with `null` or empty string `''`.
3. **Zero Browser Persistence:** Raw API keys must **never** be written to `localStorage`, `sessionStorage`, cookies, IndexedDB, or cache storage.
4. **Zero Diagnostic Leakage:** Raw API keys must **never** be logged to `console.*`, emitted into DOM attributes, passed as URL query parameters, or transmitted to third-party analytics.
5. **Masked Display Exclusivity:** The UI must **never** attempt to reconstruct or display a previously saved raw key. Only the server-supplied `keyMask` (e.g., `••••1234`) is rendered.
6. **Error Envelope Sanitization:** Submission error states and network failure handlers must display sanitized error messages (`INVALID_PROVIDER_KEY`), never embedding the user-submitted key string.

---

## 10. Complete Credential Error Recovery Mapping (P34-FINAL-03)

### A. Comprehensive Credential Error Matrix
Every credential error emitted by `chatController.js` and `keyController.js` is mapped to an explicit frontend recovery flow:

| Backend Error Code | HTTP Status | Context / Trigger | Specific UI Presentation | Prescribed User Action | Resubmission Rule |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `KEY_NOT_FOUND` | 404 | User has not configured any credential for the session's provider in MongoDB. | Red error banner in chat: *"No API key found for provider {provider}. Please add your key in Settings."* | Action: **[Configure Key in Settings]** button navigates to `SCREENS.SETTINGS` with active provider tab focused. | Pre-inference error. Prompt preserved in input box. Resubmission allowed immediately after key is saved and verified in Settings. |
| `UNVERIFIED_PROVIDER_KEY` | 400 | Key exists in MongoDB but `validationStatus === 'unverified'` (`validateOnSave: false` was used). | Amber warning banner: *"Your API key for {provider} has not been verified yet."* | Action: **[Validate Key in Settings]** button navigates to Settings or triggers on-demand validation. | Pre-inference error. Prompt preserved in input box. Resubmission allowed after key validation succeeds (`status === 'verified'`). |
| `INVALID_PROVIDER_KEY` | 400 | Upstream provider rejected key (HTTP 401 Unauthorized / Invalid Key). | Red error banner: *"The stored API key for {provider} was rejected by the provider as invalid."* | Action: **[Update Key in Settings]** button prompts user to enter a fresh, valid API key. | Pre-inference error. Prompt preserved in input box. Resubmission allowed after new key is entered and verified. |
| `EXPIRED_PROVIDER_KEY` | 400 | Upstream provider reported token or key expiration. | Red error banner: *"Your API key for {provider} has expired."* | Action: **[Replace Key in Settings]** button directs user to renew/replace credential. | Pre-inference error. Prompt preserved in input box. Resubmission allowed after key replacement. |
| `RATE_LIMITED_PROVIDER_KEY`| 400 | Upstream provider returned rate-limit during key validation or credential check. | Purple warning banner: *"Your API key for {provider} is currently rate-limited by the provider."* | Action: Inform user to wait or upgrade quota; offers **[Check Status in Settings]** button. | Pre-inference error. Prompt preserved in input box. **No automatic resubmission.** User must wait or update key before retrying. |
| `INVALID_CREDENTIAL_STATUS`| 400 | Stored credential record has an unrecognized or corrupted validation status string. | Red error banner: *"Stored credential status is invalid or unsupported."* | Action: **[Reset Key in Settings]** button allows user to delete and re-enter credential. | Pre-inference error. Prompt preserved in input box. Resubmission allowed after key reset. |

---

### B. Pre-Inference vs. Post-Inference Failure Semantics

| Failure Type | Error Codes | Message Persisted in MongoDB? | Phase 3.4 Handling Strategy |
| :--- | :--- | :--- | :--- |
| **Pre-Inference Validation** | `KEY_NOT_FOUND`, `UNVERIFIED_PROVIDER_KEY`, `INVALID_PROVIDER`, `MISSING_PROVIDER`, `CONFIG_ERROR`, `INVALID_MODEL`, `RATE_LIMITED_PROVIDER_KEY`, etc. | **NO.** `Message.create()` has not been called. Session in DB is untouched. | Prompt remains in input textarea. User corrects provider, model, or credential in Settings, then safely submits. **Zero duplicate risk.** |
| **Post-Inference Execution** | `RATE_LIMITED`, `TIMEOUT`, `NETWORK_ERROR`, `MALFORMED_RESPONSE`, `CONTENT_FILTER` | **YES.** Both user prompt and an assistant error bubble (`isError: true`) are already saved in DB. | Display the error bubble clearly and indicate that the prompt was recorded. **Do NOT provide a retry button calling the chat completion endpoint.** |

---

### C. Deferred Idempotent Retry Enhancement
A robust, duplicate-free post-inference retry mechanism cannot be implemented simply by resending prompts or blindly deleting trailing error messages. A future retry design must formally define:
- How the original user message is identified and bound to a retry token.
- How the existing error message is cleanly superseded without database inconsistency.
- How concurrent submissions and double-click races are prevented at the database level.
- How session ownership and scoping are verified on retry.
- How exponential backoff and `Retry-After` headers are enforced.
- How repeated retry failures are tracked and capped.

**Post-inference retry is formally deferred to a subsequent phase.** Phase 3.4 implements only actionable error guidance and safe pre-inference resubmission.

---

## 11. Existing Capabilities That Must NOT Be Rebuilt

To preserve stability and avoid redundant engineering, the following fully functional Phase 2, Phase 3.1, 3.2, and 3.3 implementations must remain untouched:
1. **AES-256-GCM Envelope Encryption (`server/src/utils/vault.js`):** Key encryption, DEK wrapping, and AAD v1 binding are complete and verified.
2. **Mongoose Sanitization & Schemas (`ApiKey.js`, `Session.js`, `Message.js`):** Schema definitions, indexes, virtuals, and `toJSON()` secret-stripping methods are active and tested.
3. **Universal Inference Adapters (`server/src/services/adapters/`):** `BaseAdapter`, `AdapterRegistry`, and the four concrete provider adapters (`MistralAdapter`, `OpenAIAdapter`, `AnthropicAdapter`, `GeminiAdapter`) are accepted.
4. **Chat Controller Decryption & Adapter Invocation (`chatController.js`):** Credential resolution, in-memory decryption, model validation, and adapter dispatch are fully functional.
5. **Upstream Key Validation (`server/src/services/providerValidation.js`):** Zero-token and low-cost metadata validation queries for all four providers are implemented.
6. **Master KEK Rotation (`keyController.rotateKeys` & `rateLimiter.js`):** Server-side cryptographic rotation is verified and must not be repurposed for client key editing.

---

## 12. Revised Implementation Roadmap with Corrected Dependencies (P34-FINAL-02)

```
┌────────────────────────────────────────────────────────────────────────┐
│ Stage 1: API Client & Frontend State Foundation                        │
│ - Implement api.js client methods (keys, sessions, chat)               │
│ - Extend AgentContext with provider/model state & preference scoping   │
│ - Add legacy session detection (requiresProviderConfiguration)         │
│ - Client wire & contract unit tests (client/test_phase3_4.js)          │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ Stage 2: BYOK Credential Vault Screen in Settings                      │
│ - Interactive 4-provider credential management cards in SettingsPage   │
│ - Masked key display, status badges, save/validate/delete operations   │
│ - Enforce transient secret handling & zero localStorage key leakage   │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ Stage 3: Authoritative Session Synchronization Endpoint & History      │
│ - Implement PATCH /api/sessions/:id endpoint with strict tenant scoping│
│ - Enforce provider validation and model compatibility in sessionCtrl   │
│ - Backend integration tests in server/test/sessions.test.js            │
│ - Fetch and render authenticated user's recent sessions in HomePage   │
│ (COMPLETION GATE: Backend PATCH endpoint is verified BEFORE Stage 4)   │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ Stage 4: Provider/Model Selection & Chat Integration                   │
│ - Add provider & model selectors to ChatPage header                    │
│ - Connect selectors directly to Stage 3 PATCH /api/sessions/:id endpoint│
│ - Disable chat & prompt configuration when session has provider: null  │
│ - Chat completions rely strictly on persisted session record           │
│ - Multi-provider branding updates in HomePage                          │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ Stage 5: Actionable Error Recovery & Pre-Inference Resubmission        │
│ - Complete credential error mapping (all 6 codes) in ChatPage / Context│
│ - "Configure in Settings" & "Validate Key" buttons                     │
│ - Preserve unsent prompt for pre-inference validation errors           │
│ - Clear display of persisted post-inference errors (NO retry button)   │
│ - In-flight protection against concurrent duplicate submissions        │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────┐
│ Stage 6: End-to-End Regression Verification & Acceptance Gate          │
│ - Run full backend suite (118+ tests including new session PATCH tests)│
│ - Run complete client test suite (client/test_phase3_4.js)             │
│ - Verify Vite production build and inspect complete git diff           │
└────────────────────────────────────────────────────────────────────────┘
```

---

### Stage 1: API Client & Frontend State Foundation
- **Required Files:**
  - `client/src/services/api.js`
  - `client/src/context/AgentContext.jsx`
  - `client/src/config/providers.js` (centralized illustrative config)
  - `client/test_phase3_4.js` (new test suite)
- **Dependencies:** Existing backend endpoints (`/api/keys`, `/api/sessions`, `/api/chat/completions`).
- **Security Invariants:**
  - Zero raw keys in `localStorage` or `sessionStorage`.
  - Non-sensitive defaults only in `localStorage` (`preferred_default_provider`).
- **Implementation Tasks:**
  1. Create `client/src/config/providers.js` containing `PROVIDER_CONFIG` with illustrative models.
  2. In `client/src/services/api.js`, add `getKeys()`, `setKey(provider, apiKey, validateOnSave)`, `validateKey(provider)`, `deleteKey(provider)`, and `updateSession(id, data)`.
  3. Ensure `sendChatMessage(sessionId, content)` respects the session as the sole authority (does not override session provider/model).
  4. In `AgentContext.jsx`, add state for `activeProvider` and `activeModel`. When loading an existing session, initialize them strictly from the server record.
  5. Add logic detecting legacy sessions (`provider: null`) and set `requiresProviderConfiguration: true`.
- **Tests:** `node client/test_phase3_4.js` contract tests verifying endpoint paths, headers, HTTP methods, and payload structures.
- **Acceptance Criteria:** Client methods accurately format payloads matching backend contracts.
- **Completion Gate:** `node client/test_phase3_4.js` passes all Stage 1 wire tests.

---

### Stage 2: BYOK Credential Vault Screen in Settings
- **Required Files:**
  - `client/src/pages/SettingsPage.jsx`
  - `client/src/services/api.js`
- **Dependencies:** Stage 1 API client methods.
- **Security Invariants:**
  - Raw key string held only in transient form state; cleared immediately on submit or cancel.
  - Zero raw keys logged to console or exposed in DOM attributes.
  - Display only `keyMask` returned by server.
- **Implementation Tasks:**
  1. Replace static placeholder in `SettingsPage.jsx` with dynamic provider cards for `mistral`, `openai`, `anthropic`, and `gemini`.
  2. Implement `loadKeys()` on mount using `api.getKeys()`.
  3. Add input dialog/form for saving a key (with "Validate on save" checkbox).
  4. Add "Validate Now" button triggering `api.validateKey(provider)`.
  5. Add "Delete" button triggering `api.deleteKey(provider)` with confirmation.
  6. Map backend `validationStatus` to status badges (`verified`, `unverified`, `invalid`, `expired`, `rate_limited`).
- **Tests:** Component mock tests validating state clearance after save and masked key rendering.
- **Acceptance Criteria:** User can save, validate, and delete credentials for any provider; raw keys are cleared from memory.
- **Completion Gate:** Successful execution of all credential vault UI flows.

---

### Stage 3: Authoritative Session Synchronization Endpoint & History (P34-FINAL-02)
- **Required Files:**
  - `server/src/controllers/sessionController.js`
  - `server/src/routes/sessionRoutes.js`
  - `server/test/sessions.test.js`
  - `client/src/pages/HomePage.jsx`
- **Dependencies:** Stage 1 client methods.
- **Security Invariants:**
  - Strict tenant scoping on `PATCH /api/sessions/:id`: `Session.findOne({ _id: id, userId: req.user._id })`.
  - Rejection of client-supplied `userId` or arbitrary fields.
  - Cross-tenant requests return 404 `SESSION_NOT_FOUND`.
- **Implementation Tasks:**
  1. Implement `updateSession` in `server/src/controllers/sessionController.js`.
  2. Mount `PATCH /:id` in `server/src/routes/sessionRoutes.js`.
  3. Validate coupled provider/model requirement (both must be supplied together if either is provided), check provider against `SUPPORTED_PROVIDERS`, verify model compatibility via `isModelCompatibleWithProvider()`, and persist updates atomically.
  4. In `HomePage.jsx`, call `api.listSessions()` on mount and render recent sessions.
  5. Add click handler to resume existing sessions via `loadSession(id)`.
- **Tests:** Add unit and integration tests in `server/test/sessions.test.js` covering successful PATCH, invalid provider, incompatible model, and cross-tenant rejection.
- **Acceptance Criteria:** Switching providers updates MongoDB session record; dashboard lists past sessions.
- **Completion Gate:** `node server/test/sessions.test.js` passes 100% of tests. The backend PATCH endpoint is live and verified before UI selectors in Stage 4 are activated.

---

### Stage 4: Provider/Model Selection & Chat Integration (P34-FINAL-02)
- **Required Files:**
  - `client/src/pages/ChatPage.jsx`
  - `client/src/pages/HomePage.jsx`
  - `client/src/context/AgentContext.jsx`
- **Dependencies:** Stage 1 centralized configuration and Stage 3 backend `PATCH /api/sessions/:id` endpoint.
- **Security Invariants:**
  - Persisted session record is sole authority.
  - Chat input disabled while session requires provider configuration.
- **Implementation Tasks:**
  1. Add provider dropdown and model selector in `ChatPage.jsx` header.
  2. Populate model selector based on `PROVIDER_CONFIG[activeProvider].illustrativeModels` and support custom model entry.
  3. Bind selectors to `AgentContext` and trigger explicit `updateSession` (calling Stage 3's PATCH endpoint) on change.
  4. Disable chat input and display configuration banner if `requiresProviderConfiguration === true`.
  5. Update `startNewSession` in `HomePage.jsx` to establish valid provider and model on session creation.
  6. Update static branding in `HomePage.jsx` from "Mistral Analyst" to neutral "Analyst Agent".
- **Tests:** Tests verifying model selector updates dynamically when provider is switched, chat remains disabled for unconfigured sessions, and PATCH is confirmed before state transition.
- **Acceptance Criteria:** Provider and model selectors reflect current session state; chat prompts rely on the confirmed session.
- **Completion Gate:** Chat completions successfully execute with non-Mistral providers.

---

### Stage 5: Actionable Error Recovery & Pre-Inference Resubmission (P34-FINAL-03)
- **Required Files:**
  - `client/src/context/AgentContext.jsx`
  - `client/src/pages/ChatPage.jsx`
- **Dependencies:** Stages 1-4.
- **Security Invariants:**
  - Complete coverage of all 6 credential error codes.
  - Prevent concurrent duplicate submissions via loading guards.
  - No post-inference retry button calling `POST /api/chat/completions`.
- **Implementation Tasks:**
  1. Implement complete credential error recovery mapping in `ChatPage.jsx` and `AgentContext.jsx` for:
     - `KEY_NOT_FOUND`
     - `UNVERIFIED_PROVIDER_KEY`
     - `INVALID_PROVIDER_KEY`
     - `EXPIRED_PROVIDER_KEY`
     - `RATE_LIMITED_PROVIDER_KEY`
     - `INVALID_CREDENTIAL_STATUS`
  2. For pre-inference validation errors: retain prompt text in input area for correction and resubmission.
  3. For post-inference errors: render error bubble explaining that the prompt was saved; do not provide a chat-completions retry button.
  4. Implement duplicate-prevention: disable input and submit buttons while `isLoading === true`.
- **Tests:** Verify error code detection, banner presentation, button navigation, and prompt preservation in `client/test_phase3_4.js`.
- **Acceptance Criteria:** Users can navigate directly to Settings to fix key issues; pre-inference prompts are preserved; no duplicate turns are created.
- **Completion Gate:** Error recovery guidance functions correctly under simulated backend failures.

---

### Stage 6: End-to-End Regression Verification & Acceptance Gate
- **Required Files:** Entire repository.
- **Dependencies:** Stages 1 through 5.
- **Security Invariants:** Zero regression in Phase 2, 3.1, 3.2, or 3.3 security guarantees.
- **Implementation Tasks:**
  1. Run full backend test suite (`npm run test:server`).
  2. Run standalone Phase 3.4 client test suite (`node client/test_phase3_4.js`).
  3. Run full client suite (`node client/test_phase3.js && node client/test_phase4.js && node client/test_phase3_4.js`).
  4. Execute production Vite build (`npm run build`).
  5. Perform Git diff check verifying zero unintended file modifications.
- **Acceptance Criteria:** All test suites pass with 100% success; production build generates clean assets.
- **Completion Gate:** Formal Phase 3.4 verification report generated.

---

## 13. Stage-by-Stage Acceptance Criteria

| Stage | Focus Area | Mandatory Verification Criteria |
| :--- | :--- | :--- |
| **Stage 1** | API Client & State | 1. `api.js` exports `getKeys`, `setKey`, `validateKey`, `deleteKey`, `updateSession`.<br>2. `sendChatMessage` relies on session authority.<br>3. `AgentContext` initializes provider/model strictly from server record upon session load.<br>4. Legacy sessions (`provider: null`) are flagged as requiring configuration. |
| **Stage 2** | BYOK Settings UI | 1. Settings page lists all 4 providers with status badges.<br>2. Saving a key calls `POST /api/keys/:provider` and updates UI with returned `keyMask`.<br>3. Validation status reflects backend enum (`verified`, `unverified`, `invalid`, `expired`, `rate_limited`).<br>4. Raw key is cleared from React state immediately after submit. |
| **Stage 3** | Authoritative Session Endpoint & History | 1. `PATCH /api/sessions/:id` updates provider/model in MongoDB under `{ userId: req.user._id }`.<br>2. Cross-tenant PATCH returns HTTP 404 `SESSION_NOT_FOUND`.<br>3. Incompatible model returns HTTP 400 `CONFIG_ERROR`.<br>4. Dashboard displays authenticated user's recent sessions and resumes them on click.<br>5. **Completion Gate:** Stage 3 backend tests pass before Stage 4 UI is activated. |
| **Stage 4** | Provider/Model UI & Chat Integration | 1. `ChatPage` header displays provider and model selectors.<br>2. Changing provider updates model dropdown with compatible options and triggers Stage 3 PATCH.<br>3. Chat input remains disabled while a session requires provider configuration.<br>4. Dashboard branding displays neutral "Analyst Agent". |
| **Stage 5** | Credential Error Recovery | 1. Complete coverage of all 6 credential error codes (`KEY_NOT_FOUND`, `UNVERIFIED_PROVIDER_KEY`, `INVALID_PROVIDER_KEY`, `EXPIRED_PROVIDER_KEY`, `RATE_LIMITED_PROVIDER_KEY`, `INVALID_CREDENTIAL_STATUS`).<br>2. Pre-inference failures retain prompt in input for correction.<br>3. Post-inference failures display persisted error bubble without a duplicate-prone retry button.<br>4. Submit button disabled during active requests (`isLoading`). |
| **Stage 6** | E2E Regression | 1. All backend tests pass (`npm run test:server`).<br>2. Client test suite passes (`node client/test_phase3_4.js`).<br>3. Production build succeeds (`npm run build`). |

---

## 14. Required End-to-End Acceptance Scenarios

1. **Sole Authority for Provider & Model:** Chat completions resolve provider and model strictly from the persisted session record; client requests cannot override session configuration.
2. **Rejection of Client-Session Mismatch:** If a client explicitly includes `{ provider, model }` in `POST /api/chat/completions` that conflicts with the persisted session, the backend immediately rejects with HTTP 400 `CONFIG_ERROR`.
3. **Explicit Provider/Model on New Session:** A newly initialized session receives an explicit valid provider and compatible model upon creation; chat completion executes without `MISSING_PROVIDER`.
4. **Legacy Session Explicit Configuration Requirement:** A legacy session with `provider: null` is loaded; the frontend detects the missing provider, marks the session as requiring setup, and prompts the user.
5. **Chat Disabled Until Legacy Session Update Succeeds:** Chat input and submit actions remain strictly disabled on legacy sessions until `PATCH /api/sessions/:id` successfully records a valid provider/model pair.
6. **Failed PATCH Reversion:** A failed `PATCH /api/sessions/:id` (e.g., network error or 400 rejection) leaves frontend session state unchanged and does not enable chat.
7. **Successful PATCH Synchronization:** A successful `PATCH /api/sessions/:id` updates both MongoDB and frontend state; subsequent chat dispatches use the confirmed provider/model.
8. **Incompatible Model/Provider Rejection:** Attempting to assign an incompatible model (e.g., `gpt-4o` to Mistral) via PATCH is rejected with HTTP 400 `CONFIG_ERROR` and rejected by frontend validation.
9. **Stage Dependency Precedence:** Stage 3 backend PATCH endpoint and security tests pass prior to Stage 4 UI selector activation.
10. **Complete Credential Error Recovery:** Each of the 6 credential error codes (`KEY_NOT_FOUND`, `UNVERIFIED_PROVIDER_KEY`, `INVALID_PROVIDER_KEY`, `EXPIRED_PROVIDER_KEY`, `RATE_LIMITED_PROVIDER_KEY`, `INVALID_CREDENTIAL_STATUS`) renders its specific prescribed recovery action and guidance.
11. **Pre-Inference Prompt Preservation:** When a pre-inference error occurs (e.g., `KEY_NOT_FOUND` or `UNVERIFIED_PROVIDER_KEY`), the unsent prompt is preserved in the input textarea for correction and resubmission.
12. **Post-Inference Error Display Without Resend:** When an inference execution error occurs post-inference (`RATE_LIMITED`, `TIMEOUT`), the UI renders the persisted error bubble, explains that the prompt was saved, and does **not** provide a retry button calling the chat completion endpoint.
13. **In-Flight Duplicate Prevention:** Rapid repeated clicks on the submit button during an active request cannot trigger concurrent duplicate submissions.
14. **Zero Duplicate Conversation Turns:** No action in the chat interface causes an already persisted user prompt to be duplicated in MongoDB conversation history.
15. **Custom Model Realism:** Custom model identifiers can be entered but are not presented to the user as guaranteed available models.
16. **Security Invariant Preservation:** Envelope encryption with AAD v1, user ownership scoping, and adapter sanitization remain 100% intact across all workflows.
17. **New User Onboarding Guidance:** A user with zero configured keys receives clear guidance directing them to Settings and is prevented from sending unroutable requests.
18. **Masked Key Preview:** After saving an API key, only the server-returned `keyMask` (`••••1234`) is visible; raw keys do not appear in storage, DOM, or logs.
19. **On-Demand Credential Validation:** Clicking "Validate" triggers in-memory decryption with AAD v1 and upstream testing, updating UI status badges accurately.
20. **Credential Deletion:** Deleting a credential removes the record from MongoDB and reverts the provider card to "Not Configured".
21. **Multi-Tenant Scoping Enforcement:** Cross-tenant session retrieval and updates (`GET /api/sessions/:id`, `PATCH /api/sessions/:id`) strictly return HTTP 404 `SESSION_NOT_FOUND`.
22. **Secret Leakage Prevention:** Inspection of `localStorage`, `sessionStorage`, console logs, DOM attributes, and error responses confirms zero raw key exposure.

---

## 15. Verified Test Commands & Testing Strategy (P34-FINAL-04)

### A. Existing Package Scripts Analysis
Inspection of root `package.json`, `client/package.json`, and `server/package.json` confirms the following current definitions:

```json
// Root package.json scripts
{
  "client": "npm --prefix client run dev",
  "server": "npm --prefix server run dev",
  "build": "npm --prefix client run build",
  "test:server": "node server/test/test_phase2.js && node server/test/auth.test.js && node server/test/keys.test.js && node server/test/sessions.test.js && node server/test/adapters.test.js && node server/test/chat_byok.test.js",
  "test:client": "node client/test_phase3.js && node client/test_phase4.js",
  "test": "node server/test/test_phase2.js && node server/test/auth.test.js && node server/test/keys.test.js && node server/test/sessions.test.js && node server/test/adapters.test.js && node server/test/chat_byok.test.js && node client/test_phase3.js && node client/test_phase4.js"
}
```

### B. Verified Command Invocations for Phase 3.4
1. **Backend Test Suite:**
   ```powershell
   npm run test:server
   ```
   *Executes all 6 server test files (Phase 2 vault, auth, keys, sessions, adapters, chat BYOK). New session PATCH tests will be added directly into `server/test/sessions.test.js`.*

2. **Phase 3.4 Client Test Suite:**
   Notice: Root `package.json`'s `"test:client"` script currently executes only `client/test_phase3.js` and `client/test_phase4.js`. It does **not** include the new Phase 3.4 test file.
   *Standalone Phase 3.4 test command:*
   ```powershell
   node client/test_phase3_4.js
   ```
   *Comprehensive Client verification command:*
   ```powershell
   node client/test_phase3.js && node client/test_phase4.js && node client/test_phase3_4.js
   ```

3. **Production Build Verification:**
   ```powershell
   npm run build
   ```
   *Runs `vite build` within the `client/` package, compiling production static assets to `client/dist/`.*

4. **Planned Root Script Update (Post-Implementation):**
   Once Phase 3.4 is implemented, updating `"test:client"` in `package.json` to include `&& node client/test_phase3_4.js` will allow unified execution via `npm run test:client` and `npm test`.

---

## 16. Risks, Dependencies & Unresolved Decisions

### Dependencies
- Upstream provider API availability during validation testing (mocked in automated tests).
- MongoDB replica set availability for transaction/upsert consistency.

### Architectural Risks
1. **Model ID Evolution & Account Permissions:** Upstream AI providers frequently update or deprecate model identifiers, and accounts may lack access to specific tiers.
   - *Mitigation:* Treat static lists as illustrative examples, support custom model input, and preserve backend regex compatibility checks.
2. **Session Message Duplication on Retry:** As confirmed in source review, post-inference errors persist the user's prompt in MongoDB before failing.
   - *Mitigation:* Strictly eliminate post-inference retry from Phase 3.4; defer idempotent retry to a future design.

### Updated Unresolved Decisions for Reviewer Guidance
1. **Final Verified Default Model Selection:**
   - Static model identifiers (`mistral-large-latest`, `gpt-4o`, `claude-3-5-sonnet-20241022`, `gemini-1.5-pro`) are unverified illustrative examples.
   - *Decision Required:* Which specific model identifiers should be formally verified and designated as production defaults for each provider?
2. **Design of Future Idempotent Post-Inference Retry:**
   - Post-inference retry has been removed from Phase 3.4 to prevent duplicate turns.
   - *Decision Required:* Should a future phase introduce a dedicated `POST /api/chat/completions/retry` endpoint with message ID tracking and transactional rollback of trailing error bubbles?

---

## 17. Explicit Phase 3.4 Authorization Boundary & Final Git Safety Check

### Implementation Authorization Status
**PHASE 3.4 IMPLEMENTATION IS STRICTLY UNAUTHORIZED.**
This document represents an architectural planning revision and gap analysis only. No frontend code, backend controllers, routes, models, or tests have been modified or created.

### Final Git State Verification

```powershell
git branch --show-current
# v2

git rev-parse HEAD
# a72cb95c2cbaf99cb51e7718a680d8b24b115c9b

git remote -v
# origin  https://github.com/ydv-prince/Analyst_agent.git (fetch)
# origin  https://github.com/ydv-prince/Analyst_agent.git (push)

git status --short
#  M client/src/services/api.js
#  M package.json
#  M server/.env.example
#  M server/src/controllers/authController.js
#  M server/src/controllers/chatController.js
#  M server/src/controllers/keyController.js
#  M server/src/controllers/sessionController.js
#  M server/src/middleware/errorHandler.js
#  M server/src/models/ApiKey.js
#  M server/src/models/Session.js
#  M server/src/routes/chatRoutes.js
#  M server/src/routes/keyRoutes.js
#  M server/src/routes/sessionRoutes.js
#  M server/src/server.js
#  M server/src/services/providerValidation.js
#  M server/src/utils/token.js
#  M server/src/utils/vault.js
#  M server/test/auth.test.js
#  M server/test/keys.test.js
#  M server/test/test_phase2.js
# ?? docs/
# ?? server/src/middleware/rateLimiter.js
# ?? server/src/services/adapters/
# ?? server/test/adapters.test.js
# ?? server/test/chat_byok.test.js
# ?? server/test/sessions.test.js
```

The only file modified in this task is `docs/plans/PHASE_3_4_INTEGRATION_GAP_ANALYSIS.md`. All working tree modifications from prior phases remain preserved.
