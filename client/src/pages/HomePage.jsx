import React, { useState, useMemo } from 'react';
import { useAgent, SCREENS } from '../context/AgentContext.jsx';
import { ConfirmDialog } from '../components/ConfirmDialog.jsx';
import { formatBytes, formatTimestamp } from '../utils/datasetParser.js';
import {
  PlusIcon,
  KeyIcon,
  SearchIcon,
  RefreshIcon,
  InsightsIcon,
  BarChartIcon,
  CleaningIcon,
  SparklesIcon,
  HistoryIcon,
  DatabaseIcon,
  TrashIcon,
  ChevronRightIcon,
  ExclamationIcon,
  CloseIcon,
  ProviderMark
} from '../components/Icons.jsx';

const WORKFLOW_BLUEPRINTS = [
  {
    id: 'statistical',
    category: 'Statistical',
    title: 'Analysis',
    description: 'Descriptive statistics, confidence bounds, correlation matrices, and hypothesis checks.',
    icon: InsightsIcon,
    agentName: 'Statistical Analysis',
    prompt: 'Run a comprehensive statistical summary across all numeric and categorical columns, highlighting key correlations and variance.'
  },
  {
    id: 'charts',
    category: 'Visual',
    title: 'Charts',
    description: 'Generate publication-clean matplotlib distributions, time-series trends, and comparisons.',
    icon: BarChartIcon,
    agentName: 'Visual Distribution Study',
    prompt: 'Plot the primary distributions and key relationships in my dataset as clean matplotlib charts and explain what stands out.'
  },
  {
    id: 'cleaning',
    category: 'Data',
    title: 'Cleaning',
    description: 'Audit null density, schema drift, duplicate records, and formatting anomalies.',
    icon: CleaningIcon,
    agentName: 'Data Quality Audit',
    prompt: 'Audit this dataset for missing values, duplicate rows, schema inconsistencies, and extreme outliers, then recommend exact remediation steps.'
  },
  {
    id: 'insights',
    category: 'Deep',
    title: 'Insights',
    description: 'Synthesize multi-factor drivers, segment cohorts, and surface decision-ready caveats.',
    icon: SparklesIcon,
    agentName: 'Executive Cohort Synthesis',
    prompt: 'Identify the top 3 actionable findings, segment anomalies, and methodological caveats supported by the data.'
  }
];

/**
 * HomePage component providing the analytical operations overview:
 * Live workspace KPIs (derived strictly from real API data), quick-start analytical blueprints,
 * and a searchable/filterable Recent Analysis sessions table.
 */
export function HomePage() {
  const {
    user,
    systemHealth,
    sessions,
    sessionsPagination,
    isSessionsLoading,
    refreshSessions,
    startNewSession,
    loadSession,
    deleteSessionById,
    navigateTo,
    keys,
    isLoading,
    error,
    clearError
  } = useAgent();

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'configured' | 'dataset'
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const verifiedKeys = useMemo(() => {
    if (!Array.isArray(keys)) return [];
    return keys.filter((k) => k.validationStatus === 'verified');
  }, [keys]);

  // Compute live workspace metrics strictly from real session & key payloads
  const metrics = useMemo(() => {
    const list = Array.isArray(sessions) ? sessions : [];
    const totalSessions = Math.max(sessionsPagination?.total || 0, list.length);
    const configuredCount = list.filter((s) => Boolean(s.provider && s.model)).length;
    const withDataset = list.filter((s) => Boolean(s.datasetMeta));
    const totalRows = withDataset.reduce((sum, s) => sum + (s.datasetMeta?.rowCount || 0), 0);
    const totalBytes = withDataset.reduce((sum, s) => sum + (s.datasetMeta?.sizeBytes || 0), 0);

    return {
      totalSessions,
      configuredCount,
      unconfiguredCount: Math.max(0, list.length - configuredCount),
      datasetsCount: withDataset.length,
      totalRows,
      totalBytes
    };
  }, [sessions, sessionsPagination]);

  const filteredSessions = useMemo(() => {
    const list = Array.isArray(sessions) ? sessions : [];
    const q = searchQuery.trim().toLowerCase();

    return list.filter((sess) => {
      if (statusFilter === 'configured' && !(sess.provider && sess.model)) return false;
      if (statusFilter === 'dataset' && !sess.datasetMeta) return false;

      if (!q) return true;
      const name = String(sess.agentName || 'Analysis Session').toLowerCase();
      const provider = String(sess.provider || '').toLowerCase();
      const model = String(sess.model || '').toLowerCase();
      const datasetName = String(sess.datasetMeta?.originalName || '').toLowerCase();
      return (
        name.includes(q) ||
        provider.includes(q) ||
        model.includes(q) ||
        datasetName.includes(q)
      );
    });
  }, [sessions, searchQuery, statusFilter]);

  const handleNewAnalysis = async (blueprint = null) => {
    try {
      if (blueprint && blueprint.agentName) {
        await startNewSession({
          agentName: blueprint.agentName,
          initialPrompt: blueprint.prompt
        });
      } else {
        await startNewSession({ agentName: 'Analysis Session' });
      }
    } catch {
      // Handled via AgentContext.error banner
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      await deleteSessionById(deleteTarget.id);
      setDeleteTarget(null);
    } catch {
      setDeleteTarget(null);
    } finally {
      setIsDeleting(false);
    }
  };

  const isHealthy =
    !systemHealth || (systemHealth.status === 'ok' && systemHealth.database !== 'disconnected');

  return (
    <div className="flex-1 overflow-y-auto bg-canvas text-ink-primary">
      {/* Top Page Control Header */}
      <header className="sticky top-0 z-10 border-b border-white/[0.07] bg-canvas/90 backdrop-blur-md px-5 py-3.5 sm:px-8">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-semibold tracking-tight text-ink-primary sm:text-lg">
                Workspace Overview
              </h1>
              <span className="hidden sm:inline-flex items-center rounded border border-white/[0.08] bg-panel px-2 py-0.5 font-mono text-[10px] text-ink-secondary">
                Multi-Provider BYOK
              </span>
            </div>
            <p className="mt-0.5 text-xs text-ink-secondary">
              {user?.displayName ? `${user.displayName} • ` : ''}
              Upload datasets and run reproducible Python-backed AI analysis.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => navigateTo(SCREENS.SETTINGS)}
              className="btn-secondary"
              aria-label="Settings"
            >
              <KeyIcon className="h-3.5 w-3.5 text-ink-secondary" />
              <span>Configure Keys</span>
            </button>

            <button
              type="button"
              onClick={() => handleNewAnalysis(null)}
              disabled={isLoading}
              className="btn-primary"
              aria-label="New Analysis"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              <span>{isLoading ? 'Creating...' : 'New Analysis'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-7 px-5 py-6 sm:px-8">
        {/* Global Operational Error Alert */}
        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-red-500/25 bg-red-500/10 px-4 py-3 text-xs text-red-300"
          >
            <div className="flex items-center gap-2.5">
              <ExclamationIcon className="h-4 w-4 flex-shrink-0 text-red-400" />
              <span>{error.message}</span>
            </div>
            <button
              type="button"
              onClick={clearError}
              className="rounded p-1 text-red-300 hover:bg-red-500/15"
              aria-label="Dismiss error"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Contextual Onboarding Strip when Zero Verified Keys Exist */}
        {verifiedKeys.length === 0 && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-amber-500/25 bg-amber-500/[0.07] px-4 py-3">
            <div className="flex items-start gap-3">
              <KeyIcon className="mt-0.5 h-4 w-4 flex-shrink-0 text-amber-400" />
              <div>
                <div className="text-xs font-semibold text-ink-primary">
                  Verify an AI provider credential to unlock chat inference
                </div>
                <p className="mt-0.5 text-xs text-ink-secondary">
                  Add a Mistral, OpenAI, Google Gemini, or Anthropic API key in the encrypted vault before running model queries.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigateTo(SCREENS.SETTINGS)}
              className="btn-secondary flex-shrink-0 self-start sm:self-center border-amber-500/30 text-amber-300 hover:border-amber-400/50"
            >
              <span>Open Key Vault</span>
              <ChevronRightIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Live Workspace KPI Strip (100% real backend state) */}
        <section aria-label="Workspace metrics" className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          {/* KPI 1: Sessions */}
          <div className="rounded-lg border border-white/[0.07] bg-panel p-4">
            <div className="text-xs font-medium text-ink-secondary">Analysis Sessions</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="tabular-nums text-2xl font-semibold tracking-tight text-ink-primary">
                {metrics.totalSessions}
              </span>
              <span className="tabular-nums font-mono text-[11px] text-ink-muted">
                {metrics.configuredCount} configured
              </span>
            </div>
            <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full bg-accent transition-all"
                style={{
                  width: `${
                    sessions.length > 0
                      ? Math.round((metrics.configuredCount / sessions.length) * 100)
                      : 0
                  }%`
                }}
              />
            </div>
          </div>

          {/* KPI 2: Verified BYOK Providers */}
          <div className="rounded-lg border border-white/[0.07] bg-panel p-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-ink-secondary">Verified Providers</span>
              <button
                type="button"
                onClick={() => navigateTo(SCREENS.SETTINGS)}
                className="text-[11px] text-accent hover:underline"
              >
                Manage
              </button>
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="tabular-nums text-2xl font-semibold tracking-tight text-ink-primary">
                {verifiedKeys.length}
                <span className="text-sm font-normal text-ink-muted"> / 4</span>
              </span>
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                  verifiedKeys.length > 0
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                    : 'bg-white/5 text-ink-muted border border-white/10'
                }`}
              >
                {verifiedKeys.length > 0 ? 'Ready' : 'Setup Needed'}
              </span>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {['mistral', 'openai', 'gemini', 'anthropic'].map((prov) => {
                const isVer = verifiedKeys.some((k) => k.provider === prov);
                return (
                  <span
                    key={prov}
                    title={`${prov}: ${isVer ? 'Verified' : 'Not verified'}`}
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] capitalize ${
                      isVer
                        ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                        : 'border-white/[0.06] bg-canvas text-ink-muted opacity-60'
                    }`}
                  >
                    <ProviderMark provider={prov} className="h-2.5 w-2.5" />
                    <span>{prov}</span>
                  </span>
                );
              })}
            </div>
          </div>

          {/* KPI 3: Profiled Datasets */}
          <div className="rounded-lg border border-white/[0.07] bg-panel p-4">
            <div className="text-xs font-medium text-ink-secondary">Attached Datasets</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="tabular-nums text-2xl font-semibold tracking-tight text-ink-primary">
                {metrics.datasetsCount}
              </span>
              <span className="tabular-nums font-mono text-[11px] text-ink-muted">
                {formatBytes(metrics.totalBytes)}
              </span>
            </div>
            <div className="mt-3 truncate font-mono text-[11px] text-ink-muted tabular-nums">
              {metrics.totalRows > 0
                ? `${metrics.totalRows.toLocaleString()} profiled rows across sessions`
                : 'Supports CSV, TSV, JSON, NDJSON'}
            </div>
          </div>

          {/* KPI 4: Runtime & Vault Posture */}
          <div className="rounded-lg border border-white/[0.07] bg-panel p-4">
            <div className="text-xs font-medium text-ink-secondary">System & Sandbox</div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="inline-flex items-center gap-2 text-lg font-semibold text-ink-primary">
                <span
                  className={`h-2 w-2 rounded-full ${
                    isHealthy ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                />
                <span>{isHealthy ? 'Operational' : 'Degraded'}</span>
              </span>
              <span className="font-mono text-[10px] text-ink-muted">AES-256-GCM</span>
            </div>
            <div className="mt-3 truncate font-mono text-[11px] text-ink-muted">
              DB: {systemHealth?.database || 'connected'} • Python Docker
            </div>
          </div>
        </section>

        {/* Quick-Start Analytical Blueprints */}
        <section aria-labelledby="capabilities-heading">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 id="capabilities-heading" className="text-sm font-semibold text-ink-primary">
                Analytical Workflows
              </h2>
              <p className="text-xs text-ink-secondary">
                Launch a pre-structured session tailored to your analytical objective.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {WORKFLOW_BLUEPRINTS.map((bp) => {
              const Icon = bp.icon;
              return (
                <button
                  key={bp.id}
                  type="button"
                  disabled={isLoading}
                  onClick={() => handleNewAnalysis(bp)}
                  className="group flex flex-col justify-between rounded-lg border border-white/[0.07] bg-panel p-4 text-left transition-colors hover:border-white/15 hover:bg-surface disabled:opacity-50"
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <div className="flex h-8 w-8 items-center justify-center rounded-md border border-white/[0.08] bg-surface text-accent group-hover:border-accent/40">
                        <Icon className="h-4 w-4" />
                      </div>
                      <ChevronRightIcon className="h-3.5 w-3.5 text-ink-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink-primary" />
                    </div>
                    <div className="mt-3 text-xs font-semibold text-ink-primary">
                      {bp.category} {bp.title}
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">
                      {bp.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Recent Analysis Sessions Table */}
        <section aria-labelledby="recent-analysis-heading" className="pb-10">
          <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <h2 id="recent-analysis-heading" className="text-sm font-semibold text-ink-primary">
                Recent Analysis
              </h2>
              <span className="tabular-nums rounded border border-white/[0.08] bg-panel px-1.5 py-0.5 font-mono text-[11px] text-ink-secondary">
                {filteredSessions.length}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Filter Pills */}
              <div className="inline-flex rounded-md border border-white/[0.08] bg-panel p-0.5 text-xs">
                {[
                  { id: 'all', label: 'All' },
                  { id: 'configured', label: 'Configured' },
                  { id: 'dataset', label: 'With Dataset' }
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setStatusFilter(f.id)}
                    className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      statusFilter === f.id
                        ? 'bg-elevated text-ink-primary'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              {/* Search Input */}
              <div className="relative flex-1 sm:w-56 sm:flex-initial">
                <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search sessions..."
                  aria-label="Search recent analysis sessions"
                  className="w-full rounded-md border border-white/[0.08] bg-panel py-1.5 pl-8 pr-2.5 text-xs text-ink-primary placeholder-ink-muted focus:border-accent"
                />
              </div>

              <button
                type="button"
                onClick={() => refreshSessions()}
                disabled={isSessionsLoading}
                className="btn-secondary py-1.5 px-2.5"
                title="Refresh sessions"
                aria-label="Refresh sessions"
              >
                <RefreshIcon className={`h-3.5 w-3.5 ${isSessionsLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {sessions.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-white/[0.07] bg-panel px-6 py-14 text-center">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/[0.08] bg-surface text-ink-muted mb-3">
                <HistoryIcon className="h-5 w-5" />
              </div>
              <p className="text-sm font-medium text-ink-primary">No recent analysis history</p>
              <p className="mt-1 max-w-sm text-xs text-ink-secondary">
                Create your first analysis session to upload tabular datasets, run sandboxed Python scripts, and generate insights.
              </p>
              <button
                type="button"
                onClick={() => handleNewAnalysis(null)}
                disabled={isLoading}
                className="btn-primary mt-4"
              >
                <PlusIcon className="h-3.5 w-3.5" />
                <span>Start First Analysis</span>
              </button>
            </div>
          ) : filteredSessions.length === 0 ? (
            <div className="rounded-lg border border-white/[0.07] bg-panel px-6 py-10 text-center text-xs text-ink-secondary">
              No sessions match your current filter.
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-white/[0.08] bg-panel">
              <div className="overflow-x-auto">
                <table className="min-w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-white/[0.07] bg-surface/60 text-[11px] font-medium text-ink-secondary">
                      <th className="px-4 py-2.5 text-left">Session</th>
                      <th className="px-4 py-2.5 text-left">Provider & Model</th>
                      <th className="hidden md:table-cell px-4 py-2.5 text-left">Dataset</th>
                      <th className="hidden sm:table-cell px-4 py-2.5 text-right">Created</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {filteredSessions.map((sess) => {
                      const id = sess.id || sess._id;
                      const configured = Boolean(sess.provider && sess.model);
                      const ds = sess.datasetMeta;

                      return (
                        <tr
                          key={id}
                          onClick={() => loadSession(id)}
                          className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                        >
                          <td className="px-4 py-3">
                            <div className="font-medium text-ink-primary">
                              {sess.agentName || 'Analysis Session'}
                            </div>
                            <div className="mt-0.5 font-mono text-[10px] text-ink-muted">
                              #{String(id).slice(-6)}
                              {ds && (
                                <span className="md:hidden ml-2 text-sky-400">
                                  • {ds.originalName}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-4 py-3">
                            {configured ? (
                              <div className="inline-flex items-center gap-1.5 rounded border border-white/[0.08] bg-surface px-2 py-0.5 font-mono text-[11px] text-ink-primary">
                                <ProviderMark provider={sess.provider} className="h-3 w-3" />
                                <span>{sess.model}</span>
                              </div>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded border border-amber-500/20 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300">
                                Unconfigured
                              </span>
                            )}
                          </td>

                          <td className="hidden md:table-cell px-4 py-3">
                            {ds ? (
                              <div className="flex items-center gap-2">
                                <span className="rounded border border-sky-500/20 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] uppercase text-sky-300">
                                  {ds.format}
                                </span>
                                <span className="max-w-[160px] truncate text-ink-primary">
                                  {ds.originalName}
                                </span>
                                <span className="tabular-nums font-mono text-[11px] text-ink-muted">
                                  ({ds.rowCount.toLocaleString()}×{ds.columnCount})
                                </span>
                              </div>
                            ) : (
                              <span className="text-ink-muted">—</span>
                            )}
                          </td>

                          <td className="hidden sm:table-cell px-4 py-3 text-right font-mono text-[11px] text-ink-secondary tabular-nums whitespace-nowrap">
                            {formatTimestamp(sess.createdAt)}
                          </td>

                          <td
                            className="px-4 py-3 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => loadSession(id)}
                                className="rounded px-2 py-1 text-xs font-medium text-accent hover:bg-accent/10"
                              >
                                Open
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setDeleteTarget({
                                    id,
                                    name: sess.agentName || 'Analysis Session'
                                  })
                                }
                                className="rounded p-1 text-ink-muted hover:bg-red-500/10 hover:text-red-400"
                                title="Delete session"
                                aria-label={`Delete ${sess.agentName || 'session'}`}
                              >
                                <TrashIcon className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </main>

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="Delete analysis session?"
        description={`This permanently deletes "${deleteTarget?.name || ''}", its message history, and any attached dataset or chart files.`}
        confirmLabel="Delete Session"
        variant="danger"
        isProcessing={isDeleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

export default HomePage;
