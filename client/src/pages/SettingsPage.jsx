import React, { useState, useMemo } from 'react';
import { useAgent } from '../context/AgentContext.jsx';
import api from '../services/api.js';
import { ApiKeyModal } from '../components/ApiKeyModal.jsx';
import { ConfirmDialog } from '../components/ConfirmDialog.jsx';
import {
  ArrowBackIcon,
  KeyIcon,
  CheckIcon,
  ExclamationIcon,
  RefreshIcon,
  TrashIcon,
  ShieldIcon,
  ProviderMark,
  LogoutIcon,
  PersonIcon
} from '../components/Icons.jsx';

const PROVIDERS = [
  {
    id: 'mistral',
    name: 'Mistral AI',
    titleLabel: 'Mistral API Key',
    certifiedModel: 'mistral-large-latest',
    description: 'High-reasoning analytical synthesis and structured Python tool generation.'
  },
  {
    id: 'openai',
    name: 'OpenAI',
    titleLabel: 'OpenAI API Key',
    certifiedModel: 'gpt-4o',
    description: 'Flagship multimodal reasoning and statistical code generation.'
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    titleLabel: 'Google Gemini API Key',
    certifiedModel: 'gemini-4-carbon',
    description: 'Header-authenticated x-goog-api-key inference over large tabular contexts.'
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    titleLabel: 'Anthropic API Key',
    certifiedModel: 'claude-sonnet-5-5',
    description: 'Nuanced data storytelling, edge-case auditing, and clean Python scripts.'
  }
];

/**
 * SettingsPage component managing BYOK Vault credentials, account security, and runtime preferences.
 */
export function SettingsPage() {
  const { goBack, keys, refreshKeys, user, logout } = useAgent();

  const [modalState, setModalState] = useState({
    isOpen: false,
    provider: null,
    existingMask: null
  });

  const [deleteTargetProvider, setDeleteTargetProvider] = useState(null);
  const [loadingProvider, setLoadingProvider] = useState({});
  const [providerError, setProviderError] = useState({});
  const [providerSuccess, setProviderSuccess] = useState({});
  const [showToast, setShowToast] = useState(false);

  const verifiedCount = useMemo(() => {
    if (!Array.isArray(keys)) return 0;
    return keys.filter((k) => k.validationStatus === 'verified').length;
  }, [keys]);

  const handleSave = () => {
    setShowToast(true);
    setTimeout(() => {
      setShowToast(false);
      goBack();
    }, 900);
  };

  const handleOpenAdd = (provider) => {
    setProviderError((prev) => ({ ...prev, [provider]: null }));
    setProviderSuccess((prev) => ({ ...prev, [provider]: null }));
    setModalState({
      isOpen: true,
      provider,
      existingMask: null
    });
  };

  const handleOpenReplace = (provider, mask) => {
    setProviderError((prev) => ({ ...prev, [provider]: null }));
    setProviderSuccess((prev) => ({ ...prev, [provider]: null }));
    setModalState({
      isOpen: true,
      provider,
      existingMask: mask
    });
  };

  const handleCloseModal = () => {
    setModalState({
      isOpen: false,
      provider: null,
      existingMask: null
    });
  };

  const handleRevalidate = async (provider) => {
    setLoadingProvider((prev) => ({ ...prev, [provider]: 'validating' }));
    setProviderError((prev) => ({ ...prev, [provider]: null }));
    setProviderSuccess((prev) => ({ ...prev, [provider]: null }));

    try {
      const res = await api.validateKey(provider);
      if (res?.key?.validationStatus === 'verified') {
        setProviderSuccess((prev) => ({ ...prev, [provider]: 'Credential verified with upstream provider.' }));
      } else {
        setProviderError((prev) => ({
          ...prev,
          [provider]: `Status: ${res?.key?.validationStatus || 'unverified'}`
        }));
      }
      await refreshKeys();
    } catch (err) {
      setProviderError((prev) => ({
        ...prev,
        [provider]: err.message || 'Key validation failed.'
      }));
      await refreshKeys();
    } finally {
      setLoadingProvider((prev) => ({ ...prev, [provider]: null }));
    }
  };

  const handleConfirmDelete = async () => {
    const provider = deleteTargetProvider;
    if (!provider) return;

    setLoadingProvider((prev) => ({ ...prev, [provider]: 'deleting' }));
    setProviderError((prev) => ({ ...prev, [provider]: null }));
    setProviderSuccess((prev) => ({ ...prev, [provider]: null }));

    try {
      await api.deleteKey(provider);
      setProviderSuccess((prev) => ({ ...prev, [provider]: 'Key removed from vault.' }));
      setDeleteTargetProvider(null);
      await refreshKeys();
    } catch (err) {
      setProviderError((prev) => ({
        ...prev,
        [provider]: err.message || 'Failed to delete key.'
      }));
      setDeleteTargetProvider(null);
    } finally {
      setLoadingProvider((prev) => ({ ...prev, [provider]: null }));
    }
  };

  const getKeyForProvider = (providerId) => {
    return Array.isArray(keys) ? keys.find((k) => k.provider === providerId) : null;
  };

  const renderStatusBadge = (status) => {
    switch (status) {
      case 'verified':
        return (
          <span className="inline-flex items-center gap-1 rounded border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
            <CheckIcon className="h-3 w-3" />
            <span>Verified</span>
          </span>
        );
      case 'rate_limited':
        return (
          <span className="inline-flex items-center gap-1 rounded border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
            <ExclamationIcon className="h-3 w-3" />
            <span>Rate Limited</span>
          </span>
        );
      case 'invalid':
        return (
          <span className="inline-flex items-center gap-1 rounded border border-red-500/25 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-400">
            <ExclamationIcon className="h-3 w-3" />
            <span>Invalid</span>
          </span>
        );
      case 'expired':
        return (
          <span className="inline-flex items-center gap-1 rounded border border-red-500/25 bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-400">
            <ExclamationIcon className="h-3 w-3" />
            <span>Expired</span>
          </span>
        );
      case 'unverified':
        return (
          <span className="inline-flex items-center rounded border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
            Unverified
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center rounded border border-white/[0.08] bg-canvas px-2 py-0.5 text-[11px] font-medium text-ink-muted">
            Not Configured
          </span>
        );
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-canvas text-ink-primary">
      {/* Top Page Header */}
      <header className="sticky top-0 z-10 border-b border-white/[0.07] bg-canvas/90 backdrop-blur-md px-5 py-3.5 sm:px-8">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={goBack}
              className="rounded-md p-1.5 text-ink-secondary hover:bg-white/5 hover:text-ink-primary"
              title="Back"
              aria-label="Back"
            >
              <ArrowBackIcon className="h-4 w-4" />
            </button>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-ink-primary sm:text-lg">
                Vault & Workspace Settings
              </h1>
              <p className="text-xs text-ink-secondary">
                Envelope-encrypted BYOK credentials, runtime policies, and session security.
              </p>
            </div>
          </div>

          <div className="hidden sm:inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-panel px-2.5 py-1 text-xs text-ink-secondary tabular-nums">
            <ShieldIcon className="h-3.5 w-3.5 text-emerald-400" />
            <span>{verifiedCount} / 4 Verified</span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-8 px-5 py-6 sm:px-8 pb-14">
        {/* Section 1: API Configuration (BYOK Vault) */}
        <section aria-labelledby="vault-heading" className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <KeyIcon className="h-4 w-4 text-accent" />
                <h2 id="vault-heading" className="text-sm font-semibold text-ink-primary">
                  API Configuration
                </h2>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                Provider API credentials are verified upstream prior to storage and encrypted on the backend with per-record AES-256-GCM DEKs and tenant AAD binding.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3">
            {PROVIDERS.map((p) => {
              const keyRecord = getKeyForProvider(p.id);
              const isConfigured = Boolean(keyRecord);
              const status = keyRecord ? keyRecord.validationStatus : 'not_configured';
              const isLoadingThis = Boolean(loadingProvider[p.id]);
              const err = providerError[p.id];
              const succ = providerSuccess[p.id];

              return (
                <div
                  key={p.id}
                  className="rounded-lg border border-white/[0.08] bg-panel p-4 transition-colors hover:border-white/15"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex items-start gap-3">
                      <div className="mt-0.5 flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-surface">
                        <ProviderMark provider={p.id} className="h-4 w-4" />
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs sm:text-sm font-semibold text-ink-primary">
                            {p.titleLabel}
                          </span>
                          {renderStatusBadge(status)}
                        </div>
                        <p className="mt-1 text-xs text-ink-secondary">{p.description}</p>
                        <div className="mt-1.5 inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-muted">
                          <span>Certified model:</span>
                          <span className="rounded border border-white/[0.07] bg-surface px-1.5 py-0.5 text-ink-secondary">
                            {p.certifiedModel}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-shrink-0 items-center gap-1.5 self-end sm:self-start">
                      {isConfigured ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleRevalidate(p.id)}
                            disabled={isLoadingThis}
                            className="btn-secondary py-1.5 px-2.5"
                            title="Re-verify Key"
                          >
                            <RefreshIcon
                              className={`h-3.5 w-3.5 ${
                                loadingProvider[p.id] === 'validating' ? 'animate-spin' : ''
                              }`}
                            />
                            <span>Verify</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenReplace(p.id, keyRecord.keyMask)}
                            disabled={isLoadingThis}
                            className="btn-secondary py-1.5 px-2.5"
                          >
                            Replace
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTargetProvider(p.id)}
                            disabled={isLoadingThis}
                            className="rounded-md border border-red-500/20 bg-red-500/10 p-1.5 text-red-400 transition-colors hover:bg-red-500/20 disabled:opacity-40"
                            title="Delete Key"
                            aria-label={`Delete ${p.name} key`}
                          >
                            <TrashIcon className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleOpenAdd(p.id)}
                          className="btn-primary py-1.5"
                        >
                          + Add Key
                        </button>
                      )}
                    </div>
                  </div>

                  {keyRecord && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/[0.06] bg-canvas px-3 py-2 font-mono text-xs text-ink-secondary">
                      <span>Active key: {keyRecord.keyMask}</span>
                      {keyRecord.lastValidatedAt && (
                        <span className="tabular-nums text-[11px] text-ink-muted">
                          Verified {new Date(keyRecord.lastValidatedAt).toLocaleString()}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Status Recovery Callouts */}
                  {status === 'rate_limited' && (
                    <div className="mt-3 flex items-center justify-between rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                      <span>Upstream rate limit reached during check. Wait briefly or replace key.</span>
                      <button
                        type="button"
                        onClick={() => handleRevalidate(p.id)}
                        disabled={isLoadingThis}
                        className="ml-2 font-medium underline hover:text-amber-200"
                      >
                        Retry Validation
                      </button>
                    </div>
                  )}

                  {(status === 'invalid' || status === 'expired') && (
                    <div className="mt-3 flex items-center justify-between rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                      <span>Credential is {status}. Replace key to restore inference access.</span>
                      <button
                        type="button"
                        onClick={() => handleOpenReplace(p.id, keyRecord.keyMask)}
                        className="ml-2 font-medium underline hover:text-red-200"
                      >
                        Update Key
                      </button>
                    </div>
                  )}

                  {err && (
                    <div className="mt-3 rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                      {err}
                    </div>
                  )}

                  {succ && (
                    <div className="mt-3 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                      {succ}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Section 2: Agent Preferences & Runtime Execution */}
        <section aria-labelledby="preferences-heading" className="space-y-3">
          <h2 id="preferences-heading" className="text-sm font-semibold text-ink-primary">
            Agent Preferences
          </h2>

          <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-panel">
            <div className="flex items-center justify-between gap-4 p-4">
              <div>
                <div className="text-xs font-semibold text-ink-primary">
                  Per-Session Authoritative Model Binding
                </div>
                <p className="mt-0.5 text-xs text-ink-secondary">
                  Provider and model selection (such as <code className="font-mono text-ink-primary">mistral-large-latest</code> or <code className="font-mono text-ink-primary">gpt-4o</code>) is locked per session on the workbench toolbar.
                </p>
              </div>
              <span className="rounded border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-400">
                Enforced
              </span>
            </div>

            <div className="flex items-center justify-between gap-4 p-4 select-none">
              <div>
                <div className="text-xs font-semibold text-ink-primary">Advanced Reasoning & Tool Loop</div>
                <p className="mt-0.5 text-xs text-ink-secondary">
                  Bounded multi-turn <code className="font-mono text-sky-300">python-exec</code> sandbox execution and automatic chart capture.
                </p>
              </div>
              <div
                className="relative inline-flex h-5 w-9 flex-shrink-0 cursor-default rounded-full border-2 border-transparent bg-accent"
                role="switch"
                aria-checked={true}
                aria-disabled={true}
              >
                <span className="pointer-events-none inline-block h-4 w-4 translate-x-4 transform rounded-full bg-white" />
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 p-4 select-none">
              <div>
                <div className="text-xs font-semibold text-ink-primary">Streaming Responses</div>
                <p className="mt-0.5 text-xs text-ink-secondary">
                  Responses currently deliver deterministically after tool-loop verification completes.
                </p>
              </div>
              <div
                className="relative inline-flex h-5 w-9 flex-shrink-0 cursor-default rounded-full border-2 border-transparent bg-white/10"
                role="switch"
                aria-checked={false}
                aria-disabled={true}
              >
                <span className="pointer-events-none inline-block h-4 w-4 translate-x-0 transform rounded-full bg-white/70" />
              </div>
            </div>
          </div>
        </section>

        {/* Section 3: Account & System About */}
        <section aria-labelledby="about-heading" className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Account Card */}
          <div className="rounded-lg border border-white/[0.08] bg-panel p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
                <PersonIcon className="h-4 w-4 text-accent" />
                <span>Authenticated Account</span>
              </div>
              <div className="mt-3 space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-ink-secondary">Display Name</span>
                  <span className="font-medium text-ink-primary">
                    {user?.displayName || 'Data Analyst'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-ink-secondary">Email</span>
                  <span className="font-mono text-ink-primary">{user?.email || '—'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-ink-secondary">Session Transport</span>
                  <span className="font-mono text-[11px] text-ink-secondary">HttpOnly Cookie</span>
                </div>
              </div>
            </div>

            <div className="mt-4 border-t border-white/[0.06] pt-3 flex justify-end">
              <button
                type="button"
                onClick={logout}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-500/25 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-300 transition-colors hover:bg-red-500/20"
              >
                <LogoutIcon className="h-3.5 w-3.5" />
                <span>Sign Out Everywhere</span>
              </button>
            </div>
          </div>

          {/* About Card */}
          <div className="rounded-lg border border-white/[0.08] bg-panel p-4 flex flex-col justify-between">
            <div>
              <h2 id="about-heading" className="text-xs font-semibold text-ink-primary">
                About
              </h2>
              <div className="mt-3 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-ink-secondary">Version</span>
                  <span className="font-mono font-semibold text-ink-primary">2.0.0</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-ink-secondary">Architecture</span>
                  <span className="font-medium text-ink-primary">Multi-Provider BYOK Vault</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-ink-secondary">Sandbox Runtime</span>
                  <span className="font-mono text-[11px] text-ink-secondary">
                    Docker Python 3.12 (pandas/matplotlib)
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-4 border-t border-white/[0.06] pt-3 flex justify-end">
              <button type="button" onClick={handleSave} className="btn-primary">
                Save Configuration
              </button>
            </div>
          </div>
        </section>

        {/* Success Toast */}
        {showToast && (
          <div
            role="status"
            className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-panel px-4 py-2.5 text-xs font-medium text-emerald-300 shadow-panel"
          >
            <CheckIcon className="h-4 w-4 text-emerald-400" />
            <span>Settings saved successfully</span>
          </div>
        )}
      </main>

      {/* BYOK Credential Add/Replace Modal */}
      <ApiKeyModal
        isOpen={modalState.isOpen}
        provider={modalState.provider}
        existingMask={modalState.existingMask}
        onClose={handleCloseModal}
        onRefreshKeys={refreshKeys}
      />

      {/* Delete Credential Confirmation Modal */}
      <ConfirmDialog
        isOpen={Boolean(deleteTargetProvider)}
        title={`Remove ${deleteTargetProvider || ''} API key?`}
        description="This permanently deletes the encrypted credential from the vault. Sessions configured for this provider will pause until a new verified key is added."
        confirmLabel="Delete Key"
        variant="danger"
        isProcessing={Boolean(deleteTargetProvider && loadingProvider[deleteTargetProvider] === 'deleting')}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTargetProvider(null)}
      />
    </div>
  );
}

export default SettingsPage;
