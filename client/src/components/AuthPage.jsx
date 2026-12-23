import React, { useState } from 'react';
import { useAgent } from '../context/AgentContext.jsx';
import {
  BrandLogoIcon,
  ShieldIcon,
  DatabaseIcon,
  TerminalIcon,
  EyeIcon,
  EyeOffIcon,
  ExclamationIcon,
  ProviderMark
} from './Icons.jsx';

/**
 * Production authentication workstation supporting local sign-in and account registration
 * backed by HttpOnly session cookies (/api/auth/login and /api/auth/register).
 */
export function AuthPage() {
  const { login, register, systemHealth } = useAgent();

  const [mode, setMode] = useState('login'); // 'login' | 'register'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);

  const isBackendHealthy =
    !systemHealth || (systemHealth.status === 'ok' && systemHealth.database !== 'disconnected');

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setFormError(null);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^\S+@\S+\.\S+$/.test(trimmedEmail)) {
      setFormError('Enter a valid work or personal email address.');
      return;
    }

    if (!password || (mode === 'register' && password.length < 8)) {
      setFormError(
        mode === 'register'
          ? 'Password must be at least 8 characters long.'
          : 'Enter your account password.'
      );
      return;
    }

    setIsSubmitting(true);
    try {
      if (mode === 'login') {
        await login({ email: trimmedEmail, password });
      } else {
        await register({
          email: trimmedEmail,
          password,
          displayName: displayName.trim() || undefined
        });
      }
    } catch (err) {
      setFormError(err.message || 'Authentication failed. Please check your credentials.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas text-ink-primary flex flex-col lg:grid lg:grid-cols-12">
      {/* Left Architectural Context Column */}
      <aside className="hidden lg:flex lg:col-span-5 flex-col justify-between border-r border-white/[0.07] bg-panel p-10">
        <div>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <BrandLogoIcon className="h-6 w-6 text-ink-primary" />
              <span className="text-sm font-semibold tracking-tight text-ink-primary">
                Analyst Agent
              </span>
              <span className="rounded border border-white/10 bg-surface px-1.5 py-0.5 font-mono text-[10px] font-medium text-ink-secondary">
                v2.0
              </span>
            </div>

            <div className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-surface px-2.5 py-1 text-[11px] text-ink-secondary">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isBackendHealthy ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span>{isBackendHealthy ? 'Runtime Ready' : 'Database Offline'}</span>
            </div>
          </div>

          <div className="mt-14 max-w-md">
            <h1 className="text-2xl font-semibold tracking-tight text-ink-primary leading-snug">
              Deterministic data profiling and multi-model analytical execution.
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-ink-secondary">
              Inspect tabular datasets, execute isolated Python computations, and synthesize findings across your own encrypted LLM credentials.
            </p>
          </div>

          <div className="mt-10 space-y-3.5 max-w-md">
            <div className="rounded-lg border border-white/[0.07] bg-surface/70 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
                <ShieldIcon className="h-4 w-4 text-accent" />
                <span>AES-256-GCM Envelope-Encrypted BYOK Vault</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                Provider keys are validated upstream before persistence, bound with per-tenant AAD, and never exposed to browser storage.
              </p>
              <div className="mt-3 flex items-center gap-3 border-t border-white/[0.06] pt-2.5 text-[11px] text-ink-muted">
                <span className="inline-flex items-center gap-1"><ProviderMark provider="mistral" className="h-3.5 w-3.5" /> Mistral</span>
                <span className="inline-flex items-center gap-1"><ProviderMark provider="openai" className="h-3.5 w-3.5" /> OpenAI</span>
                <span className="inline-flex items-center gap-1"><ProviderMark provider="gemini" className="h-3.5 w-3.5" /> Gemini</span>
                <span className="inline-flex items-center gap-1"><ProviderMark provider="anthropic" className="h-3.5 w-3.5" /> Anthropic</span>
              </div>
            </div>

            <div className="rounded-lg border border-white/[0.07] bg-surface/70 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
                <DatabaseIcon className="h-4 w-4 text-sky-400" />
                <span>Instant Schema & Distribution Profiling</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                Upload CSV, TSV, JSON, or NDJSON files up to 10 MB for automatic column type classification, null-rate auditing, and summary statistics.
              </p>
            </div>

            <div className="rounded-lg border border-white/[0.07] bg-surface/70 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
                <TerminalIcon className="h-4 w-4 text-emerald-400" />
                <span>Network-Isolated Python Docker Sandbox</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                Sandboxed pandas, numpy, and matplotlib execution with read-only rootfs, strict memory caps, and chart artifact capture.
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-white/[0.06] pt-5 text-xs text-ink-muted">
          <span>Multi-tenant isolated workspace</span>
          <span className="font-mono text-[11px]">HttpOnly • SameSite=Lax</span>
        </div>
      </aside>

      {/* Right Sign-In / Registration Form Column */}
      <main className="flex-1 lg:col-span-7 flex flex-col justify-between p-6 sm:p-10">
        {/* Mobile Header */}
        <div className="flex items-center justify-between lg:hidden">
          <div className="flex items-center gap-2">
            <BrandLogoIcon className="h-5 w-5 text-ink-primary" />
            <span className="text-sm font-semibold text-ink-primary">Analyst Agent</span>
          </div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-panel px-2.5 py-0.5 text-[11px] text-ink-secondary">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isBackendHealthy ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            <span>{isBackendHealthy ? 'Ready' : 'DB Offline'}</span>
          </div>
        </div>

        <div className="my-auto mx-auto w-full max-w-[380px] py-8">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-ink-primary">
              {mode === 'login' ? 'Sign in to your workspace' : 'Create your analyst account'}
            </h2>
            <p className="mt-1.5 text-xs text-ink-secondary">
              {mode === 'login'
                ? 'Authenticate to access your analysis sessions, datasets, and encrypted API keys.'
                : 'Set up an isolated multi-provider workspace in seconds.'}
            </p>
          </div>

          {/* Segmented Mode Control */}
          <div
            role="tablist"
            aria-label="Authentication mode"
            className="mt-6 grid grid-cols-2 rounded-lg border border-white/[0.08] bg-panel p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => switchMode('login')}
              className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                mode === 'login'
                  ? 'bg-elevated text-ink-primary shadow-hairline'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              onClick={() => switchMode('register')}
              className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                mode === 'register'
                  ? 'bg-elevated text-ink-primary shadow-hairline'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
            {mode === 'register' && (
              <div>
                <label
                  htmlFor="auth-display-name"
                  className="mb-1.5 block text-xs font-medium text-ink-secondary"
                >
                  Display name <span className="text-ink-muted">(optional)</span>
                </label>
                <input
                  id="auth-display-name"
                  type="text"
                  autoComplete="name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Alex Rivera"
                  disabled={isSubmitting}
                  className="input-field"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="mb-1.5 block text-xs font-medium text-ink-secondary"
              >
                Email address
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="analyst@company.com"
                disabled={isSubmitting}
                className="input-field"
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="auth-password"
                  className="block text-xs font-medium text-ink-secondary"
                >
                  Password
                </label>
                {mode === 'register' && (
                  <span className="text-[11px] text-ink-muted">Minimum 8 characters</span>
                )}
              </div>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'login' ? 'Enter your password' : 'Create a strong password'}
                  disabled={isSubmitting}
                  className="input-field pr-9"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute inset-y-0 right-0 flex items-center px-2.5 text-ink-muted hover:text-ink-primary"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOffIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {formError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2.5 text-xs text-red-300"
              >
                <ExclamationIcon className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-red-400" />
                <span className="leading-relaxed">{formError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full rounded-md bg-accent py-2.5 text-xs font-semibold text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting
                ? mode === 'login'
                  ? 'Signing in...'
                  : 'Creating workspace...'
                : mode === 'login'
                  ? 'Sign In to Workspace'
                  : 'Create Account & Continue'}
            </button>
          </form>

          <p className="mt-6 text-center text-xs text-ink-muted">
            {mode === 'login' ? "Don't have an account yet? " : 'Already registered? '}
            <button
              type="button"
              onClick={() => switchMode(mode === 'login' ? 'register' : 'login')}
              className="font-medium text-ink-primary underline decoration-white/25 underline-offset-4 hover:decoration-white"
            >
              {mode === 'login' ? 'Create an account' : 'Sign in instead'}
            </button>
          </p>
        </div>

        <div className="text-center text-[11px] text-ink-muted lg:text-right">
          Analyst Agent • Self-Hosted Analytical AI Platform
        </div>
      </main>
    </div>
  );
}

export default AuthPage;
