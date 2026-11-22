import React, { useState } from 'react';
import { useAgent } from '../context/AgentContext.jsx';
import api from '../services/api.js';
import { ApiKeyModal } from '../components/ApiKeyModal.jsx';
import {
  ArrowBackIcon,
  KeyIcon,
  ChevronRightIcon,
  CheckIcon,
  ExclamationIcon,
  RefreshIcon,
  TrashIcon
} from '../components/Icons.jsx';

const PROVIDERS = [
  { id: 'mistral', name: 'Mistral AI', note: 'Certified model: mistral-large-latest' },
  { id: 'openai', name: 'OpenAI', note: 'Certified model: gpt-4o' },
  { id: 'gemini', name: 'Google Gemini', note: 'Adapter certification in progress' },
  { id: 'anthropic', name: 'Anthropic', note: 'Adapter certification in progress' }
];

/**
 * SettingsPage component managing application preferences and full BYOK configuration.
 * Provides controls for listing, adding, replacing, validating, and deleting API keys.
 */
export function SettingsPage() {
  const { goBack, keys, refreshKeys } = useAgent();

  const [modalState, setModalState] = useState({
    isOpen: false,
    provider: null,
    existingMask: null
  });

  const [loadingProvider, setLoadingProvider] = useState({});
  const [providerError, setProviderError] = useState({});
  const [providerSuccess, setProviderSuccess] = useState({});
  const [showToast, setShowToast] = useState(false);
  const [showPlaceholderNotice, setShowPlaceholderNotice] = useState(false);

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
        setProviderSuccess((prev) => ({ ...prev, [provider]: 'Key verified successfully.' }));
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

  const handleDelete = async (provider) => {
    if (!window.confirm(`Are you sure you want to delete the ${provider} API key?`)) {
      return;
    }

    setLoadingProvider((prev) => ({ ...prev, [provider]: 'deleting' }));
    setProviderError((prev) => ({ ...prev, [provider]: null }));
    setProviderSuccess((prev) => ({ ...prev, [provider]: null }));

    try {
      await api.deleteKey(provider);
      setProviderSuccess((prev) => ({ ...prev, [provider]: 'Key removed successfully.' }));
      await refreshKeys();
    } catch (err) {
      setProviderError((prev) => ({
        ...prev,
        [provider]: err.message || 'Failed to delete key.'
      }));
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
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-500/10 text-green-400 border border-green-500/20">
            <CheckIcon className="w-3 h-3 mr-1" />
            Verified
          </span>
        );
      case 'rate_limited':
        return (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-500/10 text-amber-400 border border-amber-500/20">
            <ExclamationIcon className="w-3 h-3 mr-1" />
            Rate Limited
          </span>
        );
      case 'invalid':
        return (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-red-500/10 text-red-400 border border-red-500/20">
            <ExclamationIcon className="w-3 h-3 mr-1" />
            Invalid
          </span>
        );
      case 'expired':
        return (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-red-500/10 text-red-400 border border-red-500/20">
            <ExclamationIcon className="w-3 h-3 mr-1" />
            Expired
          </span>
        );
      case 'unverified':
        return (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-yellow-500/10 text-yellow-400 border border-yellow-500/20">
            Unverified
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-white/5 text-white/50 border border-white/10">
            Not Configured
          </span>
        );
    }
  };

  return (
    <div className="min-h-screen bg-scaffold text-white flex flex-col font-sans selection:bg-brand-primary/30">
      {/* Top App Bar */}
      <header className="sticky top-0 z-20 bg-scaffold/90 backdrop-blur-md border-b border-white/5 px-4 sm:px-6 py-4 flex items-center space-x-3">
        <button
          onClick={goBack}
          className="p-2 rounded-xl text-white/70 hover:text-white hover:bg-white/5 transition-colors"
          title="Back"
          aria-label="Back"
        >
          <ArrowBackIcon className="w-5 h-5" />
        </button>
        <h1 className="text-xl font-display font-bold text-white">Settings</h1>
      </header>

      {/* Settings Form Container */}
      <main className="flex-1 max-w-2xl w-full mx-auto p-6 sm:p-8 space-y-8">
        {/* Section 1: API Configuration (BYOK Vault) */}
        <section className="space-y-4">
          <div className="flex items-center space-x-3 text-brand-primary">
            <KeyIcon className="w-5 h-5" />
            <h2 className="text-sm font-bold tracking-wider text-white/90 uppercase">
              API Configuration
            </h2>
          </div>
          <p className="text-xs text-white/50 leading-relaxed">
            Mistral API credentials are managed securely on the backend. Configuration status has not yet been verified.
            Configure your individual provider API keys below with envelope encryption (AES-256-GCM).
          </p>

          <div className="space-y-3">
            {PROVIDERS.map((p) => {
              const keyRecord = getKeyForProvider(p.id);
              const isConfigured = !!keyRecord;
              const status = keyRecord ? keyRecord.validationStatus : 'not_configured';
              const isLoadingThis = !!loadingProvider[p.id];
              const err = providerError[p.id];
              const succ = providerSuccess[p.id];

              return (
                <div
                  key={p.id}
                  className="bg-card rounded-[20px] p-5 border border-white/5 space-y-3 hover:border-white/10 transition-colors"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-white text-sm font-bold flex items-center space-x-2">
                        <span>{p.id === 'mistral' ? 'Mistral API Key' : p.name}</span>
                        {renderStatusBadge(status)}
                      </div>
                      <div className="text-white/40 text-xs mt-0.5 font-mono">
                        {p.note}
                      </div>
                    </div>

                    <div className="flex items-center space-x-2">
                      {isConfigured ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleRevalidate(p.id)}
                            disabled={isLoadingThis}
                            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-white/70 hover:text-white text-xs flex items-center transition-colors disabled:opacity-40"
                            title="Re-verify Key"
                          >
                            <RefreshIcon className={`w-4 h-4 ${isLoadingThis === 'validating' ? 'animate-spin' : ''}`} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenReplace(p.id, keyRecord.keyMask)}
                            disabled={isLoadingThis}
                            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-white text-xs font-medium transition-colors disabled:opacity-40"
                          >
                            Replace
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(p.id)}
                            disabled={isLoadingThis}
                            className="p-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs transition-colors disabled:opacity-40"
                            title="Delete Key"
                          >
                            <TrashIcon className="w-4 h-4" />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleOpenAdd(p.id)}
                          className="px-3 py-1.5 rounded-xl bg-brand-primary hover:bg-brand-primary/90 text-white text-xs font-bold transition-all shadow-md shadow-brand-primary/20"
                        >
                          + Add Key
                        </button>
                      )}
                    </div>
                  </div>

                  {keyRecord && (
                    <div className="text-xs text-white/50 font-mono bg-black/20 rounded-xl px-3 py-2 flex items-center justify-between">
                      <span>Active: {keyRecord.keyMask}</span>
                      {keyRecord.lastValidatedAt && (
                        <span className="text-[11px] text-white/30">
                          Tested: {new Date(keyRecord.lastValidatedAt).toLocaleTimeString()}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Status Recovery Notices */}
                  {status === 'rate_limited' && (
                    <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs flex items-center justify-between">
                      <span>Rate limit reached upstream. Please wait or replace key.</span>
                      <button
                        onClick={() => handleRevalidate(p.id)}
                        disabled={isLoadingThis}
                        className="underline ml-2 text-xs hover:text-amber-300"
                      >
                        Retry Validation
                      </button>
                    </div>
                  )}

                  {(status === 'invalid' || status === 'expired') && (
                    <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs flex items-center justify-between">
                      <span>Credential is {status}. Update key to restore access.</span>
                      <button
                        onClick={() => handleOpenReplace(p.id, keyRecord.keyMask)}
                        className="underline ml-2 text-xs hover:text-red-300"
                      >
                        Update Key
                      </button>
                    </div>
                  )}

                  {err && (
                    <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs">
                      {err}
                    </div>
                  )}

                  {succ && (
                    <div className="p-2.5 rounded-xl bg-green-500/10 border border-green-500/20 text-green-400 text-xs">
                      {succ}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Section 2: Agent Preferences */}
        <section className="space-y-4">
          <div className="flex items-center space-x-3 text-brand-primary">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
            </svg>
            <h2 className="text-sm font-bold tracking-wider text-white/90 uppercase">
              Agent Preferences
            </h2>
          </div>

          <div className="space-y-3">
            {/* Model Selector Tile */}
            <div
              onClick={() => setShowPlaceholderNotice(true)}
              className="bg-card rounded-[20px] p-5 border border-white/5 flex items-center justify-between cursor-pointer hover:border-white/10 transition-colors"
            >
              <div>
                <div className="text-white text-sm font-bold">Mistral Model</div>
                <div className="text-white/40 text-xs font-mono mt-0.5">
                  mistral-large-latest
                </div>
              </div>
              <div className="w-8 h-8 rounded-full bg-white/5 flex items-center justify-center text-white/60">
                <ChevronRightIcon className="w-4 h-4" />
              </div>
            </div>

            {showPlaceholderNotice && (
              <div className="p-3 rounded-xl bg-white/[0.03] border border-white/10 text-xs text-white/60 flex items-center justify-between">
                <span>Model selection is configured directly per session on the Chat page.</span>
                <button
                  onClick={() => setShowPlaceholderNotice(false)}
                  className="text-white/40 hover:text-white ml-2 text-xs"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Toggle 1: Advanced Reasoning */}
            <div className="bg-card rounded-[20px] p-4 sm:p-5 border border-white/5 flex items-center justify-between select-none">
              <span className="text-white text-sm font-medium">Advanced Reasoning</span>
              <div
                className="relative inline-flex h-6 w-11 flex-shrink-0 cursor-default rounded-full border-2 border-transparent bg-brand-primary"
                role="switch"
                aria-checked={true}
                aria-disabled={true}
              >
                <span className="pointer-events-none inline-block h-5 w-5 transform translate-x-5 rounded-full bg-white shadow ring-0" />
              </div>
            </div>

            {/* Toggle 2: Streaming Responses */}
            <div className="bg-card rounded-[20px] p-4 sm:p-5 border border-white/5 flex items-center justify-between select-none">
              <span className="text-white text-sm font-medium">Streaming Responses</span>
              <div
                className="relative inline-flex h-6 w-11 flex-shrink-0 cursor-default rounded-full border-2 border-transparent bg-white/10"
                role="switch"
                aria-checked={false}
                aria-disabled={true}
              >
                <span className="pointer-events-none inline-block h-5 w-5 transform translate-x-0 rounded-full bg-white shadow ring-0" />
              </div>
            </div>
          </div>
        </section>

        {/* Section 3: About */}
        <section className="space-y-4">
          <div className="flex items-center space-x-3 text-brand-primary">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <h2 className="text-sm font-bold tracking-wider text-white/90 uppercase">
              About
            </h2>
          </div>

          <div className="bg-card rounded-[20px] p-5 border border-white/5 space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-white/60">Version</span>
              <span className="text-white font-bold font-mono">1.0.0</span>
            </div>
            <div className="h-px bg-white/5" />
            <div className="flex items-center justify-between">
              <span className="text-white/60">Architecture</span>
              <span className="text-white font-bold">Multi-Provider BYOK Vault</span>
            </div>
          </div>
        </section>

        {/* Save Configuration Button */}
        <div className="pt-2">
          <button
            onClick={handleSave}
            className="w-full py-3.5 px-6 rounded-2xl bg-gradient-to-r from-brand-primary to-brand-secondary text-white font-bold text-sm shadow-lg shadow-brand-primary/20 hover:opacity-95 active:scale-[0.99] transition-all flex items-center justify-center space-x-2"
          >
            <span>Save Configuration</span>
          </button>
        </div>

        {/* Success Toast */}
        {showToast && (
          <div className="fixed bottom-6 right-6 z-50 bg-green-500/90 backdrop-blur-md text-white px-5 py-3 rounded-2xl shadow-xl flex items-center space-x-2 border border-white/10 animate-fade-in">
            <CheckIcon className="w-5 h-5 text-white" />
            <span className="text-sm font-medium">Settings saved successfully</span>
          </div>
        )}
      </main>

      {/* BYOK Credential Modal */}
      <ApiKeyModal
        isOpen={modalState.isOpen}
        provider={modalState.provider}
        existingMask={modalState.existingMask}
        onClose={handleCloseModal}
        onRefreshKeys={refreshKeys}
      />
    </div>
  );
}

export default SettingsPage;
