import React, { useState, useMemo, useEffect } from 'react';
import api from '../services/api.js';
import {
  parseDatasetProfile,
  formatBytes,
  serializeTableToCsv,
  triggerTextDownload
} from '../utils/datasetParser.js';
import {
  DatabaseIcon,
  TableIcon,
  TerminalIcon,
  BarChartIcon,
  SearchIcon,
  UploadIcon,
  TrashIcon,
  PlayIcon,
  DownloadIcon,
  ExpandIcon,
  CloseIcon
} from './Icons.jsx';

const SAFE_ARTIFACT_URL_RE = /^\/api\/sessions\/[0-9a-fA-F]{24}\/artifacts\/[0-9a-fA-F-]+\.png$/i;

function getTypeBadgeClasses(type) {
  switch (type) {
    case 'number':
      return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20';
    case 'date':
      return 'bg-amber-500/10 text-amber-400 border-amber-500/20';
    case 'boolean':
      return 'bg-purple-500/10 text-purple-300 border-purple-500/20';
    default:
      return 'bg-sky-500/10 text-sky-300 border-sky-500/20';
  }
}

function buildStarterPython(datasetMeta) {
  if (!datasetMeta) {
    return [
      'import numpy as np',
      'import pandas as pd',
      '',
      '# Quick computation in isolated Docker sandbox',
      'series = pd.Series([12, 18, 25, 31, 44, 52])',
      'print(series.describe())'
    ].join('\n');
  }
  const fmt = String(datasetMeta.format || 'csv').toLowerCase();
  const loader =
    fmt === 'tsv'
      ? "pd.read_csv(os.environ['DATASET_PATH'], sep='\\t')"
      : fmt === 'ndjson'
        ? "pd.read_json(os.environ['DATASET_PATH'], lines=True)"
        : fmt === 'json'
          ? "pd.read_json(os.environ['DATASET_PATH'])"
          : "pd.read_csv(os.environ['DATASET_PATH'])";

  return [
    'import os',
    'import pandas as pd',
    '',
    `df = ${loader}`,
    'print("Shape:", df.shape)',
    'print(df.describe(include="all").transpose().head(10))'
  ].join('\n');
}

/**
 * Right-hand collapsible Dataset Schema, Data Preview, Python Sandbox, and Charts Inspector.
 * Powered strictly by real backend session dataset summaries and POST /api/sessions/:id/execute.
 */
export function DatasetInspector({
  session,
  messages,
  activeTab,
  onTabChange,
  sandboxCode,
  onSandboxCodeChange,
  onInsertColumn,
  onTriggerUpload,
  onRequestRemoveDataset,
  onInspectImage,
  onClose,
  isUploading
}) {
  const [columnSearch, setColumnSearch] = useState('');
  const [rowSearch, setRowSearch] = useState('');
  const [isExecuting, setIsExecuting] = useState(false);
  const [execResult, setExecResult] = useState(null);
  const [execError, setExecError] = useState(null);
  const [sandboxArtifacts, setSandboxArtifacts] = useState([]);

  const sessionId = session?.id || session?._id || null;

  const profile = useMemo(() => {
    return parseDatasetProfile(session?.datasetSummary, session?.datasetMeta);
  }, [session?.datasetSummary, session?.datasetMeta]);

  // Reset sandbox results and seed starter code when session or dataset changes
  useEffect(() => {
    setExecResult(null);
    setExecError(null);
    setSandboxArtifacts([]);
  }, [sessionId]);

  useEffect(() => {
    if (!sandboxCode) {
      onSandboxCodeChange?.(buildStarterPython(session?.datasetMeta));
    }
  }, [session?.datasetMeta]);

  const filteredColumns = useMemo(() => {
    if (!profile?.columns) return [];
    const q = columnSearch.trim().toLowerCase();
    if (!q) return profile.columns;
    return profile.columns.filter(
      (c) => c.name.toLowerCase().includes(q) || c.type.toLowerCase().includes(q)
    );
  }, [profile, columnSearch]);

  const filteredRows = useMemo(() => {
    if (!profile?.sampleRows) return [];
    const q = rowSearch.trim().toLowerCase();
    if (!q) return profile.sampleRows;
    return profile.sampleRows.filter((row) =>
      Object.values(row).some((v) => String(v ?? '').toLowerCase().includes(q))
    );
  }, [profile, rowSearch]);

  const allArtifacts = useMemo(() => {
    const urls = new Set();
    if (Array.isArray(messages)) {
      for (const msg of messages) {
        if (Array.isArray(msg.attachments)) {
          msg.attachments.forEach((u) => {
            if (typeof u === 'string' && SAFE_ARTIFACT_URL_RE.test(u)) urls.add(u);
          });
        }
      }
    }
    sandboxArtifacts.forEach((u) => {
      if (typeof u === 'string' && SAFE_ARTIFACT_URL_RE.test(u)) urls.add(u);
    });
    return Array.from(urls);
  }, [messages, sandboxArtifacts]);

  const handleRunSandbox = async () => {
    if (!sessionId || !sandboxCode?.trim() || isExecuting) return;
    setIsExecuting(true);
    setExecError(null);
    try {
      const res = await api.executeSessionCode(sessionId, sandboxCode);
      setExecResult(res);
      if (Array.isArray(res?.artifacts) && res.artifacts.length > 0) {
        setSandboxArtifacts((prev) => Array.from(new Set([...res.artifacts, ...prev])));
      }
    } catch (err) {
      setExecError(err.message || 'Sandbox execution failed.');
    } finally {
      setIsExecuting(false);
    }
  };

  const handleExportSampleCsv = () => {
    if (!profile || profile.sampleRows.length === 0) return;
    const headers = profile.sampleHeaders;
    const rows = profile.sampleRows.map((r) => headers.map((h) => r[h] ?? ''));
    const csv = serializeTableToCsv(headers, rows);
    triggerTextDownload(`${profile.originalName.replace(/\.[^.]+$/, '')}-sample.csv`, csv);
  };

  return (
    <aside
      aria-label="Dataset and sandbox inspector"
      className="flex h-full w-full flex-col bg-panel text-ink-primary"
    >
      {/* Inspector Header & Tabs */}
      <div className="flex items-center justify-between border-b border-white/[0.07] px-3.5 py-2.5">
        <span className="text-xs font-semibold tracking-tight text-ink-primary">
          Workspace Inspector
        </span>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-ink-muted hover:bg-white/5 hover:text-ink-primary"
            aria-label="Close inspector"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Tab Bar */}
      <div
        role="tablist"
        aria-label="Inspector sections"
        className="grid grid-cols-4 border-b border-white/[0.07] bg-canvas/50 px-2 pt-1.5 text-[11px] font-medium"
      >
        {[
          { id: 'schema', label: 'Schema', icon: DatabaseIcon },
          { id: 'preview', label: 'Preview', icon: TableIcon },
          { id: 'sandbox', label: 'Sandbox', icon: TerminalIcon },
          { id: 'charts', label: `Charts${allArtifacts.length ? ` (${allArtifacts.length})` : ''}`, icon: BarChartIcon }
        ].map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onTabChange(tab.id)}
              className={`flex items-center justify-center gap-1 border-b-2 pb-2 pt-1 transition-colors ${
                selected
                  ? 'border-accent text-ink-primary'
                  : 'border-transparent text-ink-muted hover:text-ink-secondary'
              }`}
            >
              <Icon className="h-3.5 w-3.5 flex-shrink-0" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Panels */}
      <div className="flex-1 overflow-y-auto p-3.5">
        {/* 1. SCHEMA TAB */}
        {activeTab === 'schema' && (
          <>
            {!profile ? (
              <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-white/10 bg-surface/40 px-4 py-10 text-center">
                <DatabaseIcon className="h-7 w-7 text-ink-muted mb-2.5" />
                <div className="text-xs font-medium text-ink-primary">No dataset attached</div>
                <p className="mt-1 text-[11px] leading-relaxed text-ink-secondary max-w-[230px]">
                  Attach a CSV, TSV, JSON, or NDJSON file (up to 10 MB) to inspect column types, null rates, and distributions.
                </p>
                <button
                  type="button"
                  onClick={onTriggerUpload}
                  disabled={isUploading}
                  className="btn-secondary mt-4"
                >
                  <UploadIcon className="h-3.5 w-3.5" />
                  <span>{isUploading ? 'Profiling...' : 'Upload Dataset'}</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3.5">
                {/* Dataset Summary Card */}
                <div className="rounded-lg border border-white/[0.08] bg-surface p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                          {profile.format}
                        </span>
                        <span className="truncate text-xs font-semibold text-ink-primary">
                          {profile.originalName}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] text-ink-secondary tabular-nums">
                        <span>{profile.rowCount.toLocaleString()} rows</span>
                        <span>•</span>
                        <span>{profile.columnCount} cols</span>
                        <span>•</span>
                        <span>{formatBytes(profile.sizeBytes)}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button
                        type="button"
                        onClick={onTriggerUpload}
                        disabled={isUploading}
                        title="Replace dataset"
                        className="rounded p-1 text-ink-muted hover:bg-white/5 hover:text-ink-primary disabled:opacity-40"
                      >
                        <UploadIcon className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={onRequestRemoveDataset}
                        disabled={isUploading}
                        title="Remove dataset"
                        className="rounded p-1 text-ink-muted hover:bg-red-500/10 hover:text-red-400 disabled:opacity-40"
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>

                {/* Column Search */}
                {profile.columns.length > 4 && (
                  <div className="relative">
                    <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
                    <input
                      type="search"
                      value={columnSearch}
                      onChange={(e) => setColumnSearch(e.target.value)}
                      placeholder="Filter columns or types..."
                      aria-label="Filter schema columns"
                      className="w-full rounded-md border border-white/[0.08] bg-canvas py-1.5 pl-8 pr-2.5 text-xs text-ink-primary placeholder-ink-muted focus:border-accent"
                    />
                  </div>
                )}

                {/* Column List */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-ink-muted px-0.5">
                    <span>Columns ({filteredColumns.length})</span>
                    <span>Click to insert</span>
                  </div>

                  {filteredColumns.map((col) => (
                    <button
                      key={col.name}
                      type="button"
                      onClick={() => onInsertColumn?.(col.name)}
                      className="w-full rounded-md border border-white/[0.07] bg-surface/70 p-2.5 text-left transition-colors hover:border-white/15 hover:bg-elevated"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-medium text-ink-primary">
                          {col.name}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${getTypeBadgeClasses(
                            col.type
                          )}`}
                        >
                          {col.type}
                        </span>
                      </div>

                      {/* Completeness Progress Bar */}
                      <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-ink-muted tabular-nums">
                        <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
                          <div
                            className={`h-full rounded-full ${
                              col.nullCount === 0 ? 'bg-emerald-400/80' : 'bg-sky-400/80'
                            }`}
                            style={{ width: `${col.completenessPct}%` }}
                          />
                        </div>
                        <span className="font-mono">
                          {col.completenessPct.toFixed(0)}% filled ({col.nullCount} null)
                        </span>
                      </div>

                      {/* Numeric Summary Range */}
                      {col.type === 'number' && col.min !== undefined && (
                        <div className="mt-2 grid grid-cols-3 gap-1 border-t border-white/[0.05] pt-1.5 font-mono text-[10px] text-ink-secondary tabular-nums">
                          <div>
                            <span className="text-ink-muted">min </span>
                            {col.min}
                          </div>
                          <div className="text-center">
                            <span className="text-ink-muted">μ </span>
                            {col.mean}
                          </div>
                          <div className="text-right">
                            <span className="text-ink-muted">max </span>
                            {col.max}
                          </div>
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {/* 2. PREVIEW TAB */}
        {activeTab === 'preview' && (
          <>
            {!profile || profile.sampleRows.length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/10 bg-surface/40 px-4 py-10 text-center">
                <TableIcon className="mx-auto h-7 w-7 text-ink-muted mb-2" />
                <div className="text-xs font-medium text-ink-primary">
                  {profile ? 'Sample rows truncated due to wide schema' : 'No sample preview available'}
                </div>
                <p className="mt-1 text-[11px] text-ink-secondary">
                  {profile
                    ? 'Use the Sandbox tab to inspect head/tail rows with pandas.'
                    : 'Upload a dataset to preview its profiled sample records.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="relative flex-1">
                    <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
                    <input
                      type="search"
                      value={rowSearch}
                      onChange={(e) => setRowSearch(e.target.value)}
                      placeholder="Filter sample values..."
                      aria-label="Filter sample rows"
                      className="w-full rounded-md border border-white/[0.08] bg-canvas py-1.5 pl-8 pr-2 text-xs text-ink-primary placeholder-ink-muted focus:border-accent"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleExportSampleCsv}
                    className="btn-secondary flex-shrink-0 py-1.5 px-2.5"
                    title="Download sample CSV"
                  >
                    <DownloadIcon className="h-3.5 w-3.5" />
                    <span>CSV</span>
                  </button>
                </div>

                <div className="overflow-hidden rounded-lg border border-white/[0.08] bg-canvas">
                  <div className="overflow-x-auto">
                    <table className="min-w-full border-collapse text-[11px]">
                      <thead>
                        <tr className="border-b border-white/[0.08] bg-panel">
                          <th className="px-2 py-1.5 text-left font-mono text-[10px] text-ink-muted border-r border-white/[0.05]">
                            #
                          </th>
                          {profile.sampleHeaders.map((header) => (
                            <th
                              key={header}
                              className="px-2.5 py-1.5 text-left font-mono font-semibold text-ink-primary whitespace-nowrap border-r border-white/[0.05] last:border-r-0"
                            >
                              {header}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRows.map((row, idx) => (
                          <tr
                            key={idx}
                            className="border-b border-white/[0.05] last:border-b-0 hover:bg-white/[0.025]"
                          >
                            <td className="px-2 py-1.5 font-mono text-[10px] text-ink-muted tabular-nums border-r border-white/[0.04]">
                              {idx + 1}
                            </td>
                            {profile.sampleHeaders.map((header) => {
                              const colMeta = profile.columns.find((c) => c.name === header);
                              const isNum = colMeta?.type === 'number';
                              const val = row[header] ?? '';
                              return (
                                <td
                                  key={header}
                                  className={`px-2.5 py-1.5 whitespace-nowrap border-r border-white/[0.04] last:border-r-0 ${
                                    val === ''
                                      ? 'italic text-ink-muted'
                                      : isNum
                                        ? 'font-mono tabular-nums text-right text-emerald-300/90'
                                        : 'text-ink-primary/90'
                                  }`}
                                >
                                  {val === '' ? 'null' : String(val)}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
                <p className="text-[11px] text-ink-muted tabular-nums">
                  Showing {filteredRows.length} profiled preview rows of {profile.rowCount.toLocaleString()} total records.
                </p>
              </div>
            )}
          </>
        )}

        {/* 3. PYTHON SANDBOX TAB */}
        {activeTab === 'sandbox' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-[11px] text-ink-secondary">
                Isolated Docker Python (<code className="font-mono text-sky-300">--network none</code>)
              </div>
              <button
                type="button"
                onClick={() => onSandboxCodeChange?.(buildStarterPython(session?.datasetMeta))}
                className="text-[11px] text-ink-muted hover:text-ink-primary underline"
              >
                Reset template
              </button>
            </div>

            <div className="overflow-hidden rounded-lg border border-white/[0.09] bg-canvas">
              <div className="flex items-center justify-between border-b border-white/[0.07] bg-panel px-3 py-1.5">
                <span className="font-mono text-[11px] text-ink-secondary">script.py</span>
                <button
                  type="button"
                  onClick={handleRunSandbox}
                  disabled={isExecuting || !sandboxCode?.trim() || !sessionId}
                  className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <PlayIcon className="h-3 w-3" />
                  <span>{isExecuting ? 'Executing...' : 'Run Code'}</span>
                </button>
              </div>
              <textarea
                rows={9}
                spellCheck="false"
                value={sandboxCode || ''}
                onChange={(e) => onSandboxCodeChange?.(e.target.value)}
                aria-label="Python sandbox code editor"
                placeholder="Write Python analysis code (pandas, numpy, matplotlib)..."
                className="w-full resize-y bg-canvas p-3 font-mono text-xs leading-relaxed text-slate-200 placeholder-ink-muted focus:outline-none"
              />
            </div>

            {execError && (
              <div className="rounded-md border border-red-500/25 bg-red-500/10 p-2.5 text-xs text-red-300">
                {execError}
              </div>
            )}

            {execResult && (
              <div className="overflow-hidden rounded-lg border border-white/[0.08] bg-canvas font-mono text-xs">
                <div className="flex items-center justify-between border-b border-white/[0.07] bg-panel px-3 py-1.5 text-[11px]">
                  <span
                    className={
                      execResult.exitCode === 0 && !execResult.timedOut
                        ? 'text-emerald-400'
                        : 'text-red-400'
                    }
                  >
                    {execResult.timedOut
                      ? 'Timed Out'
                      : `Exit ${execResult.exitCode ?? 0}`}
                  </span>
                  {execResult.durationMs !== undefined && (
                    <span className="tabular-nums text-ink-muted">{execResult.durationMs} ms</span>
                  )}
                </div>

                <div className="max-h-60 overflow-y-auto p-3 space-y-2">
                  {execResult.stdout ? (
                    <pre className="whitespace-pre-wrap text-[11px] leading-relaxed text-slate-200">
                      {execResult.stdout}
                    </pre>
                  ) : null}
                  {execResult.stderr ? (
                    <pre className="whitespace-pre-wrap text-[11px] leading-relaxed text-red-300">
                      {execResult.stderr}
                    </pre>
                  ) : null}
                  {!execResult.stdout && !execResult.stderr && (
                    <span className="text-[11px] text-ink-muted">
                      Completed with no console output.
                    </span>
                  )}
                </div>

                {Array.isArray(execResult.artifacts) &&
                  execResult.artifacts.filter((u) => SAFE_ARTIFACT_URL_RE.test(u)).length > 0 && (
                    <div className="border-t border-white/[0.07] p-2.5 space-y-2">
                      {execResult.artifacts
                        .filter((u) => SAFE_ARTIFACT_URL_RE.test(u))
                        .map((url) => (
                          <div
                            key={url}
                            className="overflow-hidden rounded-md border border-white/10 bg-panel"
                          >
                            <img
                              src={url}
                              alt="Sandbox generated chart"
                              className="w-full cursor-zoom-in object-contain"
                              onClick={() => onInspectImage?.(url)}
                            />
                          </div>
                        ))}
                    </div>
                  )}
              </div>
            )}
          </div>
        )}

        {/* 4. CHARTS / ARTIFACTS TAB */}
        {activeTab === 'charts' && (
          <>
            {allArtifacts.length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/10 bg-surface/40 px-4 py-10 text-center">
                <BarChartIcon className="mx-auto h-7 w-7 text-ink-muted mb-2" />
                <div className="text-xs font-medium text-ink-primary">No chart artifacts yet</div>
                <p className="mt-1 text-[11px] text-ink-secondary">
                  Ask the analyst to plot distributions or save matplotlib figures to <code className="font-mono text-sky-300">OUTPUT_DIR</code> in the Sandbox.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {allArtifacts.map((url, idx) => (
                  <div
                    key={url}
                    className="overflow-hidden rounded-lg border border-white/[0.09] bg-surface"
                  >
                    <div className="flex items-center justify-between border-b border-white/[0.06] px-2.5 py-1.5 text-[11px]">
                      <span className="font-mono text-ink-secondary">Chart #{idx + 1}</span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onInspectImage?.(url)}
                          className="rounded p-1 text-ink-secondary hover:bg-white/5 hover:text-ink-primary"
                          title="Expand chart"
                        >
                          <ExpandIcon className="h-3.5 w-3.5" />
                        </button>
                        <a
                          href={url}
                          download={`chart-${idx + 1}.png`}
                          className="rounded p-1 text-ink-secondary hover:bg-white/5 hover:text-ink-primary"
                          title="Download PNG"
                        >
                          <DownloadIcon className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </div>
                    <img
                      src={url}
                      alt={`Generated chart ${idx + 1}`}
                      loading="lazy"
                      onClick={() => onInspectImage?.(url)}
                      className="w-full cursor-zoom-in bg-canvas object-contain max-h-56"
                    />
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

export default DatasetInspector;
