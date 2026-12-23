# System Architecture & Design — Analyst Agent v2.0.0

## 1. Architectural Principles

1. **Multi-Tenant Isolation by Construction:** Every `Session`, `Message`, `ApiKey`, dataset file (`uploads/<userId>/<sessionId>/`), and generated PNG artifact is strictly scoped to the authenticated `req.user._id`. Cross-tenant lookups return `404` to prevent resource enumeration.
2. **Zero Client-Side Secret Exposure:** Browser state never holds raw provider API keys or configuration overrides in `localStorage`/`sessionStorage`. Authentication uses `HttpOnly` (`SameSite=Lax`, `Secure` in production) cookies, and `ApiKeyModal` synchronously clears plaintext key inputs across all five terminal outcomes (success, rejection, network error, in-flight abort, close).
3. **Cryptographic Envelope Vault with AAD:** Each user API key is encrypted with a unique random 256-bit AES-GCM Data Encryption Key (DEK) and 96-bit IV. The DEK is wrapped by a versioned 256-bit Master Key Encryption Key (`ENCRYPTION_MASTER_KEY_V<N>`), and both layers bind `userId:provider:v1` as Authenticated Additional Data (AAD) to prevent cross-tenant or cross-provider ciphertext substitution.
4. **Universal Provider Adapter Boundary:** `BaseAdapter` and `AdapterRegistry` normalize message roles, system instructions, timeouts, `providerOptions` prototype validation, and upstream error classification across Mistral AI, OpenAI, Google Gemini (header-only `x-goog-api-key`), and Anthropic.
5. **Defense-in-Depth Code Execution:** Python code runs inside ephemeral Docker containers (`analyst-sandbox:latest`) with `--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--memory=256m`, `--memory-swap=256m`, `--cpus=0.5`, `--pids-limit=64`, `fsize`/`nofile` ulimits, non-root UID `1000:1000`, `fs.lstat` symlink rejection, and 8-byte PNG magic verification.

---

## 2. Chat & Sandboxed Tool-Loop Sequence

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant UI as React Workbench (ChatPage)
    participant API as Express (chatController)
    participant Vault as BYOK Vault + MongoDB
    participant LLM as AdapterRegistry (Mistral/OpenAI/Gemini/Anthropic)
    participant SB as Docker Python Sandbox

    User->>UI: Submits analysis prompt
    UI->>API: POST /api/chat/completions { sessionId, content }
    API->>Vault: Verify session ownership + active verified ApiKey
    Vault-->>API: Decrypt provider key in memory (verify AES-GCM AAD)
    API->>Vault: Persist user Message & load bounded history window
    loop Up to 3 Tool-Loop Iterations
        API->>LLM: generateCompletion(systemPrompt + datasetSummary, history)
        LLM-->>API: Assistant response text
        alt Response contains ```python-exec``` block
            API->>SB: executePython(code, datasetPath)
            SB-->>API: stdout, stderr, exitCode, validated PNG artifacts
            API->>API: Append execution feedback to working transcript
        else Final analytical synthesis
            API->>Vault: Persist assistant Message + chart attachment URLs
        end
    end
    API-->>UI: HTTP 200 { id, content, attachments, role: "assistant" }
```

---

## 3. Data Models (`server/src/models/`)

- **`User`:** `email` (unique, lowercase), `passwordHash` (bcrypt, 12 rounds), `displayName`, `authProvider` (`local | google | both`), `googleId` (sparse), `tokenVersion` (monotonic revocation counter). `toJSON()` strips `passwordHash`, `tokenVersion`, `__v`.
- **`ApiKey`:** Compound unique index `{ userId: 1, provider: 1 }`; `encryptedKey`, `wrappedDek`, `nonce`, `authTag`, `keyVersion`, `aadVersion` (`v1`), `keyMask`, `validationStatus` (`verified | unverified | invalid | expired | rate_limited`), `version` (optimistic concurrency integer). `toJSON()` strips all cryptographic and version fields.
- **`Session`:** Compound index `{ userId: 1, createdAt: -1 }`; `agentName`, `provider`, `model`, `datasetPath` (stripped by `toJSON()`), `datasetSummary`, `datasetMeta` (`originalName`, `format`, `sizeBytes`, `rowCount`, `columnCount`, `uploadedAt`).
- **`Message`:** Compound index `{ sessionId: 1, timestamp: 1 }`; `role` (`user | assistant | system`), `content`, `attachments` (validated artifact URLs), `isError`.
