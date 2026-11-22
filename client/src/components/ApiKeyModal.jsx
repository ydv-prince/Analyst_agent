import React, { useState, useRef, useEffect } from 'react';
import { api } from '../services/api.js';

export function ApiKeyModal({ isOpen, provider, existingMask, onClose, onRefreshKeys }) {
  const [rawKeyInput, setRawKeyInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);

  const isMountedRef = useRef(true);
  const abortControllerRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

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
      // Use api.setKey rather than raw fetch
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
        // Handled via handleCancelOrClose
        return;
      }

      // Outcome 2 & 3: Validation rejection (400/409) or Network failure.
      // Synchronously clear raw input to prevent secret retention in component state.
      if (isMountedRef.current) {
        setRawKeyInput('');
        setIsSubmitting(false);
        const displayMsg = err.status === 0 || err.code === 'NETWORK_ERROR'
          ? 'Network error while contacting server. Please check your connection.'
          : err.message || 'Key validation failed.';
        setErrorMessage(displayMsg);
      }
    } finally {
      abortControllerRef.current = null;
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-card w-full max-w-md rounded-2xl border border-white/10 p-6 shadow-2xl">
        <h3 className="text-lg font-bold text-white mb-2">
          {existingMask ? `Replace ${provider} Key` : `Add ${provider} Key`}
        </h3>
        {existingMask && (
          <p className="text-xs text-white/50 font-mono mb-4">
            Current active key: {existingMask}
          </p>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="password"
            autoComplete="off"
            spellCheck="false"
            value={rawKeyInput}
            onChange={(e) => setRawKeyInput(e.target.value)}
            placeholder="Paste your API key here..."
            disabled={isSubmitting}
            className="w-full bg-black/40 border border-white/10 text-white rounded-xl px-4 py-3 text-sm font-mono focus:border-brand-primary focus:outline-none"
            required
          />

          {errorMessage && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-red-400 text-xs leading-relaxed">
              {errorMessage}
            </div>
          )}

          <div className="flex items-center justify-end space-x-3 pt-2">
            {/* Cancel button is explicitly NOT disabled while isSubmitting is true */}
            <button
              type="button"
              onClick={handleCancelOrClose}
              className="px-4 py-2 rounded-xl text-white/60 hover:text-white hover:bg-white/5 text-sm font-medium transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !rawKeyInput.trim()}
              className="px-5 py-2 rounded-xl bg-brand-primary text-white text-sm font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-brand-primary/90 transition-all shadow-lg shadow-brand-primary/20"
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
