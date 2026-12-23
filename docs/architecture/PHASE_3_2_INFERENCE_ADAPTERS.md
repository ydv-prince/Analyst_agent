# Phase 3.2 Architecture Specification: Universal Multi-Provider Inference Adapters

## 1. Overview & Purpose

Phase 3.2 establishes a provider-neutral inference abstraction in the Analyst Agent backend. It provides uniform request/response contracts, standardized error normalization, and strict security isolation across four supported AI providers:
1. **Mistral AI** (`mistral`)
2. **OpenAI** (`openai`)
3. **Anthropic** (`anthropic`)
4. **Google Gemini** (`gemini`)

This phase establishes the foundational adapter infrastructure. It does **not** alter the chat controller, integrate decrypted BYOK credentials into end-user chat streams, or introduce frontend model-selection controls (which are scheduled for Phase 3.3 and Phase 3.4).

---

## 2. Architectural Design

```mermaid
flowchart TD
    Client[Chat Service / Controller - Phase 3.3] --> Registry[AdapterRegistry]
    Registry -->|Validates Provider Allowlist & Interface| Adapter[BaseAdapter]
    
    Adapter --> Mistral[MistralAdapter]
    Adapter --> OpenAI[OpenAIAdapter]
    Adapter --> Anthropic[AnthropicAdapter]
    Adapter --> Gemini[GeminiAdapter]
    
    Mistral -->|Bearer Auth / Native Fetch| MistralAPI[Mistral AI API]
    OpenAI -->|Bearer Auth / Native Fetch| OpenAIAPI[OpenAI API]
    Anthropic -->|x-api-key / System Extraction| AnthropicAPI[Anthropic API]
    Gemini -->|x-goog-api-key Header Only| GeminiAPI[Google Gemini API]
    
    MistralAPI --> LifecycleNorm[Full Lifecycle Guard: Fetch + Body + JSON]
    OpenAIAPI --> LifecycleNorm
    AnthropicAPI --> LifecycleNorm
    GeminiAPI --> LifecycleNorm
    
    LifecycleNorm --> NormalizedResponse[Normalized Response Object]
```

### 2.1. Zero-Dependency Native HTTP Wire Architecture
Rather than importing four heavyweight third-party SDK packages (`openai`, `@anthropic-ai/sdk`, `@google/genai`, `@mistralai/mistralai`), all adapters use standard native HTTP `fetch` and `AbortSignal.timeout(ms)` available in Node.js 18+.

**Benefits**:
- **Zero Package Bloat**: No additional external dependencies or transitive vulnerability churn.
- **Header-Level Control**: Enforces strict transport rules (e.g. Google Gemini API keys are strictly passed via `x-goog-api-key` headers and never exposed in URL query parameters).
- **Full Lifecycle Normalization (P32-03)**: Fetch invocation, response body streaming/consumption, and JSON parsing are executed within a unified guarded boundary.
- **Deterministic Redaction**: Upstream error bodies, connection sockets, and headers are intercepted and sanitized before any error object or log is constructed.
- **Uniform Mocking**: 100% deterministic, zero-network unit testing without mocking intricate SDK internal state machines.

---

## 3. Universal Interface Contract

### 3.1. Supported Common Request Fields (P32-02)
Adapters strictly validate input request objects against an allowlist of supported parameters:

```typescript
interface NormalizedRequest {
  messages: Array<{
    role: 'system' | 'user' | 'assistant';
    content: string;
  }>;
  model?: string;
  systemInstruction?: string;
  temperature?: number;       // Number: 0.0 - 2.0
  maxTokens?: number;         // Positive integer
  timeoutMs?: number;         // Positive integer, default 60000ms
  providerOptions?: object;   // Optional plain object for provider-specific extensions
}

interface AdapterOptions {
  apiKey: string; // MANDATORY: Explicit credential. Throws if missing or empty.
}
```

#### Strict Parameter Allowlist Enforcement
- Top-level fields are strictly validated against `['messages', 'model', 'systemInstruction', 'temperature', 'maxTokens', 'timeoutMs', 'providerOptions']`.
- Unsupported parameters (e.g. `topP`, `frequencyPenalty`, `top_k`, `presencePenalty`, `stream`, or arbitrary unknown fields) are rejected immediately with `CONFIG_ERROR`.
- `providerOptions` allows documented provider-specific extensions; if supplied, it must be a plain object.

#### Strict Namespaced Provider Options (P32-R01)
`providerOptions` enables caller customization without polluting the provider-neutral parameter interface:
- **Mandatory Namespacing**: Options must be nested under the target provider's identifier: `providerOptions: { [provider]: { ... } }`.
- **Supported Options Allowlist**:
  - `mistral`: `safe_prompt` (boolean), `random_seed` (integer >= 0).
  - `openai`: `user` (non-empty string), `seed` (integer).
  - `anthropic`: `top_k` (integer > 0).
  - `gemini`: `topK` (integer > 0).
- **Strict Validation Rules**:
  - Cross-provider options (e.g., passing `{ mistral: { ... } }` to `OpenAIAdapter`) are rejected with `CONFIG_ERROR`.
  - Unknown nested options are rejected with `CONFIG_ERROR`.
  - Security-sensitive overrides (`apiKey`, `headers`, `url`, `endpoint`, `signal`, etc.) are rejected with `CONFIG_ERROR`.
  - Invalid value types or bounds violations are rejected with `CONFIG_ERROR`.
  - An empty object `{}` or omitting `providerOptions` is a deterministic no-op.
- **Wire Payload Integration**:
  - `MistralAdapter`: wires `safe_prompt` and `random_seed` directly into the chat completion JSON payload.
  - `OpenAIAdapter`: wires `user` and `seed` directly into the chat completion JSON payload.
  - `AnthropicAdapter`: wires `top_k` directly into the messages JSON payload.
  - `GeminiAdapter`: wires `topK` into `generationConfig.topK` in the generateContent payload.

#### Deterministic System Instruction Extraction
Providers treat system prompts differently:
- **Anthropic**: Requires a top-level `system` string and rejects `system` roles inside `messages`.
- **Google Gemini**: Uses `systemInstruction: { parts: [{ text }] }`.
- **Mistral & OpenAI**: Accept `{ role: 'system', content }` within the `messages` array.

`BaseAdapter.normalizeRequest` deterministically resolves this:
1. `request.systemInstruction` (if provided) is taken as the initial instruction.
2. Any message in `request.messages` where `role === 'system'` is extracted in its exact chronological order.
3. All system parts are combined with `\n\n`.
4. Only `'user'` and `'assistant'` messages remain in the conversation history.
5. Adapters format the combined system prompt according to the upstream provider's expected wire protocol.

### 3.2. Normalized Response Structure & Multi-Block Text Preservation (P32-05)
Adapters validate the upstream response structure and return a sanitized, normalized object.

#### Multi-Block Text Preservation Policy
- **Anthropic**: Collects all blocks where `type === 'text'`, preserves their chronological order, and joins them deterministically. Non-text blocks (e.g. tool use or citations) are filtered out without discarding accompanying text.
- **Gemini**: Collects all candidate parts where `typeof part.text === 'string'`, preserves their chronological order, and joins them deterministically.
- **Validation**: If a provider returns no text blocks, or if the concatenated text is empty/whitespace, adapters reject with `MALFORMED_RESPONSE`.

```typescript
interface NormalizedResponse {
  provider: 'mistral' | 'openai' | 'anthropic' | 'gemini';
  model: string;
  text: string;
  finishReason: 'stop' | 'length' | 'content_filter' | 'unknown';
  usage: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  metadata: {
    provider: string;
    model: string;
    id?: string;
  };
}
```
*Raw upstream response bodies are NEVER attached to prevent secret or prompt leakage.*

---

## 4. Provider-Specific Implementations

| Provider | Endpoint | Wire Protocol | System Prompt Mapping | Wire Authentication |
| :--- | :--- | :--- | :--- | :--- |
| **Mistral** | `https://api.mistral.ai/v1/chat/completions` | POST JSON | Prepended `{ role: 'system' }` | `Authorization: Bearer <key>` |
| **OpenAI** | `https://api.openai.com/v1/chat/completions` | POST JSON | Prepended `{ role: 'system' }` | `Authorization: Bearer <key>` |
| **Anthropic** | `https://api.anthropic.com/v1/messages` | POST JSON | Top-level `system: string` | `x-api-key: <key>`, `anthropic-version: 2023-06-01` |
| **Gemini** | `https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` | POST JSON | `systemInstruction: { parts: [{ text }] }` | `x-goog-api-key: <key>` (Header only, NO query params) |

---

## 5. Error Taxonomy & Security Boundaries

### 5.1. Standard Error Codes (`InferenceError`)
All provider errors, network failures, timeouts, and validation faults are normalized to standard `InferenceError` codes:
- `MISSING_CREDENTIALS` (401): API key omitted or empty.
- `AUTH_FAILED` (401): Upstream 401 Unauthorized / invalid key.
- `PERMISSION_DENIED` (403): Upstream 403 Forbidden / insufficient project scopes.
- `RATE_LIMITED` (429): Upstream 429 Too Many Requests / quota exhausted.
- `INVALID_REQUEST` (400): Bad parameters, unsupported configuration.
- `CONTEXT_LENGTH_EXCEEDED` (400): Model context window exceeded.
- `CONTENT_FILTER` (400): Request or response flagged by upstream safety/content moderation (P32-04).
- `PROVIDER_UNAVAILABLE` (502): Upstream 5xx server outage.
- `NETWORK_ERROR` (502): DNS failure, socket reset, ECONNREFUSED.
- `TIMEOUT` (504): `AbortSignal.timeout(ms)` elapsed during fetch or body consumption.
- `MALFORMED_RESPONSE` (502): Non-JSON payload, HTML error page, empty text, or missing candidates/choices.
- `CONFIG_ERROR` (400): Unspecified model, invalid temperature, unsupported provider, or unsupported parameter.

### 5.2. Public vs Internal Error Information (P32-01)
1. **Public Messages**: Public error messages (`err.message`) are fixed, safe, and provider-neutral (e.g. `'Authentication failed with the upstream AI provider. Please verify your credentials.'`).
2. **Zero Leakage**: Upstream raw response bodies, arbitrary provider error strings, prompt content, authorization headers, and API keys are **strictly excluded** from `message`, `cause`, and serialized error output.
3. **Safe Serialization**: `err.toJSON()` emits strictly `{ name, code, provider, status, message }`.
4. **Internal Diagnostics**: Allowlisted, non-sensitive categories (e.g. `reasonCategory: 'CONTEXT_LENGTH_EXCEEDED'`, `reasonCategory: 'SAFETY'`) are retained internally for authorized logging; raw error bodies or HTML snippets are never stored.

### 5.3. Gemini Safety Classification (P32-04, P32-R03)
A safety filter block is classified as `CONTENT_FILTER` (HTTP 400), distinguishing:
- **Valid safety block**:
  - Detected via prompt feedback: `data.promptFeedback?.blockReason` (e.g. `SAFETY`, `BLOCKLIST`, `PROHIBITED_CONTENT`).
  - Detected via candidate finish reason: `candidate.finishReason` matching any documented Gemini block reason (`SAFETY`, `RECITATION`, `BLOCKLIST`, `PROHIBITED_CONTENT`, `SPII`).
  - Both map to `CONTENT_FILTER` (HTTP 400) with safe allowlisted `reasonCategory`.
- **Non-blocked finish reasons**: Finish reasons indicating normal completions (`STOP` -> `'stop'`, `MAX_TOKENS` -> `'length'`, `OTHER` -> `'unknown'`) are never classified as content filters.
- **Empty candidate without block reason**: Provider returned empty array without safety reasons -> maps to `MALFORMED_RESPONSE` (HTTP 502).
- **Malformed candidate structure**: Missing parts or invalid candidate object -> maps to `MALFORMED_RESPONSE` (HTTP 502).

---

## 6. Full Lifecycle Request Execution (P32-03)

`BaseAdapter.executeHttpRequest(url, fetchOptions, timeoutMs, apiKey)` guards the complete request lifecycle:
1. `fetch(...)` invocation with `AbortSignal.timeout(timeoutMs)`.
2. Response body streaming and consumption via `await response.text()`.
3. Distinguishes timeouts (`TimeoutError` / `AbortError` -> 504 `TIMEOUT`) from network failures (`TypeError` / socket close -> 502 `NETWORK_ERROR`).
4. HTTP status verification (non-200 -> mapped safely via `InferenceError.fromHttpStatus`).
5. Body verification and JSON parsing (empty or invalid JSON -> 502 `MALFORMED_RESPONSE`).

---

## 7. Provider Registry & Adapter Validation (P32-06, P32-R02)

`AdapterRegistry` enforces strict runtime checks:
- **Allowlist**: Bound strictly to `SUPPORTED_PROVIDERS = ['mistral', 'gemini', 'openai', 'anthropic']`.
- **Callable Contract**: Registered adapters must be non-null objects implementing a callable `generateCompletion()` method.
- **Mandatory Provider Identity (P32-R02)**: The adapter must declare a non-empty string `provider` property. Missing, undefined, null, non-string, or empty/whitespace identities are rejected with `CONFIG_ERROR`.
- **Identity Matching**: The normalized (lowercase, trimmed) declared provider identity must strictly match the registration key. Mismatches throw `CONFIG_ERROR`.
- **Unsupported Providers**: Registering or querying unsupported providers throws `CONFIG_ERROR` (HTTP 400).
- **No Implicit Fallback**: No silent fallback to default providers or shared system credentials.

---

## 8. Limitations & Scope Boundaries

- **Phase 3.3 Scope**: Integrating `AdapterRegistry` with decrypted BYOK credentials from `server/src/utils/vault.js` in `server/src/controllers/chatController.js`.
- **Phase 3.4 Scope**: Full end-to-end integration and frontend model selector UI.
- **Streaming**: Streaming responses are not implemented in Phase 3.2.
