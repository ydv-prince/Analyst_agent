import React, { useState, useRef, useEffect } from 'react';
import { api } from '../services/api.js';
import {
  KeyIcon,
  CloseIcon,
  ShieldIcon,
  ExclamationIcon,
  ProviderMark
} from './Icons.jsx';

const PROVIDER_META = {
  mistral: { name: 'Mistral AI', placeholder: 'Paste Mistral API key...' },
  openai: { name: 'OpenAI', placeholder: 'sk-proj-...' },
  gemini: { name: 'Google Gemini', placeholder: 'AIzaSy...' },
  anthropic: { name: 'Anthropic', placeholder: 'sk-ant-...' }
};

/**
 * Accessible BYOK credential modal enforcing mandatory upstream validation
 * and synchronous raw-key memory clearing across all 5 terminal outcomes.
 */
export function ApiKeyModal({ isOpen, provider, existingMask, onClose, onRefreshKeys }) {
  const [rawKeyInput, setRawKeyInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);

  const isMountedRef = useRef(true);
  const abortControllerRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    const timer = setTimeout(() => inputRef.current?.focus(), 30);

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleCancelOrClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, isSubmitting]);

  // Outcome 4 (Cancel/Abort) & Outcome 5 (Explicit Close)
  const handleCancelOrClose = () => {
    const wasInFlight = isSubmitting;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    // Synchronously clear raw input across abort and close
    setRawKeyInput('');
    setErrorMessage(null);
    setIsSubmitting(false);
    onClose();

    // Reconcile ambiguous server state if cancelled while in flight
    if (wasInFlight && onRefreshKeys) {
      onRefreshKeys();
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const candidate = rawKeyInput.trim();
    if (!candidate || isSubmitting) return;

    setIsSubmitting(true);
    setErrorMessage(null);
    abortControllerRef.current = new AbortController();

    try {
      await api.setKey(provider, candidate, {
        signal: abortControllerRef.current.signal
      });

      // Outcome 1: Successful submission. Synchronously clear raw input.
      if (isMountedRef.current) {
        setRawKeyInput('');
        setIsSubmitting(false);
        onClose();
        if (onRefreshKeys) {
          onRefreshKeys();
        }
      }
    } catch (err) {
      if (err.name === 'AbortError' || err.code === 'ABORT_ERR') {
        return;
      }

      // Outcome 2 & 3: Validation rejection (400/409) or Network failure.
      // Synchronously clear raw input to prevent secret retention in component state.
      if (isMountedRef.current) {
        setRawKeyInput('');
        setIsSubmitting(false);
        const displayMsg =
          err.status === 0 || err.code === 'NETWORK_ERROR'
            ? 'Network error while contacting server. Please check your connection.'
            : err.message || 'Key validation failed.';
        setErrorMessage(displayMsg);
      }
    } finally {
      abortControllerRef.current = null;
    }
  };

  if (!isOpen) return null;

  const meta = PROVIDER_META[provider] || {
    name: provider || 'Provider',
    placeholder: 'Paste your API key here...'
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          handleCancelOrClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="apikey-modal-title"
        className="w-full max-w-md rounded-xl border border-white/10 bg-panel p-5 shadow-panel"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-surface">
              {provider ? (
                <ProviderMark provider={provider} className="h-4 w-4" />
              ) : (
                <KeyIcon className="h-4 w-4 text-accent" />
              )}
            </div>
            <div>
              <h3 id="apikey-modal-title" className="text-sm font-semibold text-ink-primary">
                {existingMask ? `Replace ${meta.name} Key` : `Add ${meta.name} Key`}
              </h3>
              <p className="text-[11px] text-ink-secondary">
                Verified live against {meta.name} before vault encryption.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCancelOrClose}
            className="rounded-md p-1 text-ink-muted hover:bg-white/5 hover:text-ink-primary"
            aria-label="Close modal"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        {existingMask && (
          <div className="mt-3.5 rounded-md border border-white/[0.07] bg-surface px-3 py-2 font-mono text-xs text-ink-secondary">
            Current active key: <span className="text-ink-primary">{existingMask}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="byok-secret-input"
              className="mb-1.5 block text-xs font-medium text-ink-secondary"
            >
              API Secret Key
            </label>
            <input
              id="byok-secret-input"
              ref={inputRef}
              type="password"
              autoComplete="off"
              spellCheck="false"
              value={rawKeyInput}
              onChange={(e) => setRawKeyInput(e.target.value)}
              placeholder={meta.placeholder}
              disabled={isSubmitting}
              className="w-full rounded-md border border-white/10 bg-canvas px-3 py-2.5 font-mono text-xs text-ink-primary placeholder-ink-muted focus:border-accent focus:ring-1 focus:ring-accent disabled:opacity-50"
              required
            />
          </div>

          <div className="flex items-start gap-2 rounded-md border border-white/[0.06] bg-surface/60 px-3 py-2 text-[11px] text-ink-secondary">
            <ShieldIcon className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-emerald-400" />
            <span>
              Encrypted at rest with AES-256-GCM. Plaintext input is cleared immediately after verification or cancellation.
            </span>
          </div>

          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2.5 text-xs leading-relaxed text-red-300"
            >
              <ExclamationIcon className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-red-400" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 border-t border-white/[0.06] pt-4">
            {/* Cancel button remains explicitly enabled while isSubmitting is true to allow abort */}
            <button
              type="button"
              onClick={handleCancelOrClose}
              className="btn-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !rawKeyInput.trim()}
              className="btn-primary"
            >
              {isSubmitting ? 'Verifying with Provider...' : 'Verify & Save Key'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default ApiKeyModal;
