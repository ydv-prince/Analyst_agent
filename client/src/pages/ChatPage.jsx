import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useAgent, SCREENS } from '../context/AgentContext.jsx';
import { MODEL_CATALOGUE } from '../context/sessionState.js';
import { MarkdownRenderer } from '../components/MarkdownRenderer.jsx';
import { DatasetInspector } from '../components/DatasetInspector.jsx';
import { ConfirmDialog } from '../components/ConfirmDialog.jsx';
import { parseDatasetProfile, formatBytes, formatTimestamp } from '../utils/datasetParser.js';
import {
  ArrowBackIcon,
  TrashIcon,
  AnalyticsIcon,
  PersonIcon,
  SparklesIcon,
  ArrowUpIcon,
  SettingsIcon,
  ExclamationIcon,
  DatabaseIcon,
  UploadIcon,
  PaperclipIcon,
  SidebarIcon,
  ProviderMark,
  ChevronDownIcon,
  DownloadIcon,
  ExpandIcon,
  CloseIcon,
  CopyIcon,
  CheckIcon,
  RefreshIcon,
  EditIcon
} from '../components/Icons.jsx';

const SAFE_ARTIFACT_URL_RE = /^\/api\/sessions\/[0-9a-fA-F]{24}\/artifacts\/[0-9a-fA-F-]+\.png$/i;
const ALLOWED_DATASET_EXT_RE = /\.(csv|tsv|json|ndjson)$/i;
const MAX_DATASET_BYTES = 10 * 1024 * 1024;

const PROVIDER_LABELS = {
  mistral: 'Mistral AI',
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  anthropic: 'Anthropic'
};

function isSafeArtifactUrl(url) {
  return typeof url === 'string' && SAFE_ARTIFACT_URL_RE.test(url);
}

/**
 * ChatPage component providing the split-pane analytical workbench:
 * - Authoritative multi-provider session configuration across all 4 certified providers
 * - Drag-and-drop dataset upload (.csv, .tsv, .json, .ndjson)
 * - Structured analytical conversation thread with chart lightbox & table CSV export
 * - Collapsible right-hand Dataset Schema, Sample Preview, Python Sandbox & Charts Inspector
 */
export function ChatPage() {
  const {
    currentSession,
    activeProvider,
    activeModel,
    isConfigured,
    messages,
    isLoading,
    pendingPromptDraft,
    setPendingPromptDraft,
    sendMessage,
    clearHistory,
    goBack,
    navigateTo,
    keys,
    configureSession,
    uploadDataset,
    removeDataset
  } = useAgent();

  const [inputText, setInputText] = useState('');
  const [selectedProvider, setSelectedProvider] = useState(activeProvider || 'mistral');
  const [selectedModel, setSelectedModel] = useState(activeModel || 'mistral-large-latest');
  const [showConfigDrawer, setShowConfigDrawer] = useState(false);
  const [configError, setConfigError] = useState(null);
  const [isConfiguring, setIsConfiguring] = useState(false);

  // Session title inline editing
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  // Dataset upload & drag-drop
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState(null);
  const [isDragActive, setIsDragActive] = useState(false);

  // Right-hand inspector state
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState('schema');
  const [sandboxCode, setSandboxCode] = useState('');

  // Dialogs & lightbox
  const [confirmAction, setConfirmAction] = useState(null); // 'clear_history' | 'remove_dataset' | null
  const [lightboxUrl, setLightboxUrl] = useState(null);
  const [copiedMsgId, setCopiedMsgId] = useState(null);

  const messagesEndRef = useRef(null);
  const fileInputRef = useRef(null);
  const textareaRef = useRef(null);

  // Consume any initial blueprint prompt draft passed when creating the session
  useEffect(() => {
    if (pendingPromptDraft) {
      setInputText(pendingPromptDraft);
      setPendingPromptDraft('');
    }
  }, [pendingPromptDraft, setPendingPromptDraft]);

  // Open desktop inspector automatically when a dataset is attached
  useEffect(() => {
    if (currentSession?.datasetMeta) {
      setInspectorOpen(true);
    }
  }, [currentSession?.id, currentSession?._id, Boolean(currentSession?.datasetMeta)]);

  // Sync local selector when activeProvider/activeModel updates
  useEffect(() => {
    if (activeProvider) {
      setSelectedProvider(activeProvider);
    } else if (Array.isArray(keys)) {
      const firstVerified = keys.find((k) => k.validationStatus === 'verified');
      if (firstVerified) {
        setSelectedProvider(firstVerified.provider);
      }
    }
    if (activeModel) {
      setSelectedModel(activeModel);
    }
  }, [activeProvider, activeModel, keys]);

  // Filter models strictly by enabled === true in MODEL_CATALOGUE
  const eligibleModels = useMemo(() => {
    return Object.entries(MODEL_CATALOGUE)
      .filter(([, meta]) => meta.provider === selectedProvider && meta.enabled === true)
      .map(([id]) => id);
  }, [selectedProvider]);

  useEffect(() => {
    if (eligibleModels.length > 0 && !eligibleModels.includes(selectedModel)) {
      setSelectedModel(eligibleModels[0]);
    }
  }, [eligibleModels, selectedModel]);

  const isCertificationPending = eligibleModels.length === 0;

  // Credential readiness for active session provider & currently selected dropdown provider
  const activeKeyRecord = useMemo(() => {
    if (!activeProvider || !Array.isArray(keys)) return null;
    return keys.find((k) => k.provider === activeProvider) || null;
  }, [activeProvider, keys]);

  const selectedProviderKey = useMemo(() => {
    if (!selectedProvider || !Array.isArray(keys)) return null;
    return keys.find((k) => k.provider === selectedProvider) || null;
  }, [selectedProvider, keys]);

  const hasVerifiedKey = Boolean(
    activeKeyRecord && activeKeyRecord.validationStatus === 'verified'
  );
  const selectedHasVerifiedKey = Boolean(
    selectedProviderKey && selectedProviderKey.validationStatus === 'verified'
  );
  const canChat = isConfigured && hasVerifiedKey;

  const datasetProfile = useMemo(() => {
    return parseDatasetProfile(currentSession?.datasetSummary, currentSession?.datasetMeta);
  }, [currentSession?.datasetSummary, currentSession?.datasetMeta]);

  // Contextual starter prompts grounded in actual attached dataset columns when available
  const starterPrompts = useMemo(() => {
    if (datasetProfile && datasetProfile.columns.length > 0) {
      const colNames = datasetProfile.columns.slice(0, 3).map((c) => `\`${c.name}\``).join(', ');
      const numCol = datasetProfile.columns.find((c) => c.type === 'number');
      return [
        `Summarize key distributions, missing values, and anomalies across ${colNames}.`,
        numCol
          ? `Generate a distribution chart for \`${numCol.name}\` and compute quantiles and outliers.`
          : `Break down top frequency categories and proportions in ${colNames}.`,
        'Check data quality: identify null patterns, duplicate rows, and schema caveats.',
        'Run a Python correlation and cohort breakdown and summarize actionable insights.'
      ];
    }
    return [
      'What analytical workflows and chart visualizations can you run on a CSV dataset?',
      'Outline a rigorous statistical methodology for detecting revenue anomalies.',
      'Write and run a Python simulation in the sandbox comparing normal vs skewed distributions.'
    ];
  }, [datasetProfile]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isLoading]);

  // Auto-resize composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [inputText]);

  // Close lightbox on Escape
  useEffect(() => {
    if (!lightboxUrl) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setLightboxUrl(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxUrl]);

  const processDatasetFile = async (file) => {
    if (!file) return;
    setUploadError(null);

    if (!ALLOWED_DATASET_EXT_RE.test(file.name)) {
      setUploadError('Unsupported file format. Upload a .csv, .tsv, .json, or .ndjson file.');
      return;
    }
    if (file.size > MAX_DATASET_BYTES) {
      setUploadError('Dataset exceeds the 10 MB upload limit.');
      return;
    }

    const sessionId = currentSession?.id || currentSession?._id;
    if (!sessionId) {
      setUploadError('No active session available for dataset upload.');
      return;
    }

    setIsUploading(true);
    try {
      await uploadDataset(sessionId, file);
      setInspectorOpen(true);
      setInspectorTab('schema');
      setInputText(`I've uploaded ${file.name}. Please analyze it.`);
    } catch (err) {
      setUploadError(err.message || 'Failed to upload dataset.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) {
      await processDatasetFile(file);
    }
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    if (!isUploading && currentSession) {
      setIsDragActive(true);
    }
  };

  const handleDragLeave = (e) => {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setIsDragActive(false);
  };

  const handleDrop = async (e) => {
    e.preventDefault();
    setIsDragActive(false);
    if (isUploading || !currentSession) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      await processDatasetFile(file);
    }
  };

  const handleConfirmDialogAction = async () => {
    if (confirmAction === 'clear_history') {
      setConfirmAction(null);
      await clearHistory();
    } else if (confirmAction === 'remove_dataset') {
      setConfirmAction(null);
      setUploadError(null);
      setIsUploading(true);
      try {
        const sessionId = currentSession?.id || currentSession?._id;
        await removeDataset(sessionId);
      } catch (err) {
        setUploadError(err.message || 'Failed to remove dataset.');
      } finally {
        setIsUploading(false);
      }
    }
  };

  const handleSend = async (overrideText = null) => {
    const candidate = typeof overrideText === 'string' ? overrideText : inputText;
    if (!canChat || !candidate.trim() || isLoading) return;
    if (typeof overrideText !== 'string') {
      setInputText('');
    }
    await sendMessage(candidate);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleSaveConfig = async () => {
    if (!selectedProvider || !selectedModel) return;
    setConfigError(null);
    setIsConfiguring(true);
    try {
      const sessionId = currentSession?.id || currentSession?._id;
      await configureSession(sessionId, {
        provider: selectedProvider,
        model: selectedModel
      });
      setShowConfigDrawer(false);
    } catch (err) {
      setConfigError(err.message || 'Failed to update session configuration.');
    } finally {
      setIsConfiguring(false);
    }
  };

  const handleStartTitleEdit = () => {
    setTitleDraft(currentSession?.agentName || 'Analysis Session');
    setIsEditingTitle(true);
  };

  const handleCommitTitleEdit = async () => {
    setIsEditingTitle(false);
    const trimmed = titleDraft.trim();
    const sessionId = currentSession?.id || currentSession?._id;
    if (!sessionId || !trimmed || trimmed === currentSession?.agentName) return;
    try {
      await configureSession(sessionId, { agentName: trimmed });
    } catch {
      // Revert silently if rename rejected
    }
  };

  const handleOpenCodeInSandbox = (code) => {
    setSandboxCode(code);
    setInspectorTab('sandbox');
    if (typeof window !== 'undefined' && window.innerWidth < 1280) {
      setMobileInspectorOpen(true);
    } else {
      setInspectorOpen(true);
    }
  };

  const handleInsertColumn = (colName) => {
    setInputText((prev) => {
      const token = `\`${colName}\``;
      if (!prev.trim()) return `Analyze ${token} `;
      return `${prev}${prev.endsWith(' ') ? '' : ' '}${token} `;
    });
    textareaRef.current?.focus();
  };

  const handleCopyMessage = async (msgId, text) => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopiedMsgId(msgId);
        setTimeout(() => setCopiedMsgId(null), 1500);
      }
    } catch {
      // Ignore clipboard failure
    }
  };

  const showConfigBanner = !isConfigured || !hasVerifiedKey || showConfigDrawer;

  return (
    <div
      className="relative flex h-full min-h-0 flex-1 overflow-hidden bg-canvas text-ink-primary"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag-and-Drop Dataset Overlay */}
      {isDragActive && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-canvas/85 backdrop-blur-xs p-6">
          <div className="flex flex-col items-center rounded-xl border-2 border-dashed border-accent bg-panel px-10 py-8 text-center shadow-panel">
            <UploadIcon className="h-8 w-8 text-accent mb-2.5" />
            <div className="text-sm font-semibold text-ink-primary">
              Drop dataset to attach & profile
            </div>
            <p className="mt-1 text-xs text-ink-secondary">
              CSV, TSV, JSON, or NDJSON up to 10 MB
            </p>
          </div>
        </div>
      )}

      {/* Hidden Dataset File Picker */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileChange}
        accept=".csv,.tsv,.json,.ndjson"
        className="hidden"
        disabled={!currentSession || isUploading}
      />

      {/* Primary Center Workbench Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Session Toolbar */}
        <header className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-white/[0.07] bg-panel/80 px-4 py-2.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={goBack}
              className="rounded-md p-1.5 text-ink-secondary hover:bg-white/5 hover:text-ink-primary"
              title="Back to Overview"
              aria-label="Back"
            >
              <ArrowBackIcon className="h-4 w-4" />
            </button>

            <div className="min-w-0">
              {isEditingTitle ? (
                <input
                  type="text"
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={handleCommitTitleEdit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCommitTitleEdit();
                    if (e.key === 'Escape') setIsEditingTitle(false);
                  }}
                  aria-label="Session title"
                  className="rounded border border-accent bg-canvas px-2 py-0.5 text-xs font-semibold text-ink-primary focus:outline-none"
                />
              ) : (
                <div className="flex items-center gap-1.5">
                  <h1 className="truncate text-xs sm:text-sm font-semibold text-ink-primary">
                    {currentSession?.agentName || 'Analysis Session'}
                  </h1>
                  {currentSession && (
                    <button
                      type="button"
                      onClick={handleStartTitleEdit}
                      className="rounded p-0.5 text-ink-muted hover:bg-white/5 hover:text-ink-primary"
                      title="Rename session"
                      aria-label="Rename session"
                    >
                      <EditIcon className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}

              {/* Authoritative Model & Readiness Metadata */}
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                {isConfigured ? (
                  <button
                    type="button"
                    onClick={() => setShowConfigDrawer((v) => !v)}
                    className="inline-flex items-center gap-1.5 rounded border border-white/[0.08] bg-surface px-1.5 py-0.5 font-mono text-[10.5px] text-ink-secondary hover:border-white/20 hover:text-ink-primary"
                    title="Change session provider or model"
                  >
                    <ProviderMark provider={activeProvider} className="h-3 w-3" />
                    <span>{currentSession?.model}</span>
                    <ChevronDownIcon className="h-3 w-3 text-ink-muted" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowConfigDrawer(true)}
                    className="inline-flex items-center gap-1 rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                    <span>Unconfigured</span>
                  </button>
                )}

                {isConfigured && (
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                      hasVerifiedKey
                        ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-400'
                        : 'border-red-500/20 bg-red-500/10 text-red-400'
                    }`}
                  >
                    {hasVerifiedKey ? 'Verified Key' : 'Key Required'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Right Toolbar Controls */}
          <div className="flex flex-shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={!currentSession || isUploading}
              className="btn-secondary hidden sm:inline-flex py-1.5 px-2.5"
              title="Attach or replace dataset"
            >
              <UploadIcon className="h-3.5 w-3.5 text-sky-400" />
              <span>{currentSession?.datasetMeta ? 'Replace Data' : 'Attach Data'}</span>
            </button>

            {/* Mobile/Tablet Inspector Toggle */}
            <button
              type="button"
              onClick={() => setMobileInspectorOpen(true)}
              className="btn-secondary xl:hidden py-1.5 px-2.5"
              title="Open Dataset & Sandbox Inspector"
              aria-label="Open Inspector"
            >
              <DatabaseIcon className="h-3.5 w-3.5 text-sky-400" />
              <span className="hidden sm:inline">Inspector</span>
            </button>

            {/* Desktop Inspector Toggle */}
            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              className={`hidden xl:inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                inspectorOpen
                  ? 'border-accent/40 bg-accent/15 text-ink-primary'
                  : 'border-white/10 bg-surface text-ink-secondary hover:text-ink-primary'
              }`}
              title="Toggle Workspace Inspector"
              aria-expanded={inspectorOpen}
            >
              <SidebarIcon className="h-3.5 w-3.5" />
              <span>Inspector</span>
            </button>

            <button
              type="button"
              onClick={() => navigateTo(SCREENS.SETTINGS)}
              className="rounded-md p-1.5 text-ink-secondary hover:bg-white/5 hover:text-ink-primary"
              title="Vault & Settings"
              aria-label="Open Settings"
            >
              <SettingsIcon className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => setConfirmAction('clear_history')}
              disabled={isLoading || messages.length === 0}
              className="rounded-md p-1.5 text-ink-secondary hover:bg-red-500/10 hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-35"
              title="Clear conversation history"
              aria-label="Clear History"
            >
              <TrashIcon className="h-4 w-4" />
            </button>
          </div>
        </header>

        {/* Session Provider & Model Configuration Panel */}
        {showConfigBanner && (
          <div className="flex-shrink-0 border-b border-white/[0.08] bg-panel px-4 py-3.5 sm:px-6">
            <div className="mx-auto max-w-3xl space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink-primary">
                  <ExclamationIcon
                    className={`h-4 w-4 flex-shrink-0 ${
                      !isConfigured || !hasVerifiedKey ? 'text-amber-400' : 'text-accent'
                    }`}
                  />
                  <span>
                    {!isConfigured
                      ? 'Bind an inference provider and certified model to this session'
                      : !hasVerifiedKey
                        ? `Verified API credential required for ${PROVIDER_LABELS[activeProvider] || activeProvider}`
                        : 'Update Session Model Configuration'}
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => navigateTo(SCREENS.SETTINGS)}
                    className="text-xs font-medium text-accent hover:underline"
                  >
                    Manage Keys in Vault →
                  </button>
                  {isConfigured && hasVerifiedKey && (
                    <button
                      type="button"
                      onClick={() => setShowConfigDrawer(false)}
                      className="rounded p-1 text-ink-muted hover:bg-white/5 hover:text-ink-primary"
                      aria-label="Close configuration panel"
                    >
                      <CloseIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-white/[0.08] bg-surface p-3.5 space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="session-provider-select"
                      className="mb-1 block text-[11px] font-medium text-ink-secondary"
                    >
                      Inference Provider
                    </label>
                    <select
                      id="session-provider-select"
                      value={selectedProvider}
                      onChange={(e) => {
                        setSelectedProvider(e.target.value);
                        setConfigError(null);
                      }}
                      className="w-full rounded-md border border-white/10 bg-canvas px-3 py-2 text-xs text-ink-primary focus:border-accent"
                    >
                      {Object.entries(PROVIDER_LABELS).map(([provId, label]) => {
                        const keyRec = Array.isArray(keys)
                          ? keys.find((k) => k.provider === provId)
                          : null;
                        const verified = keyRec?.validationStatus === 'verified';
                        return (
                          <option key={provId} value={provId}>
                            {label} {verified ? '(Verified)' : '(No Verified Key)'}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="session-model-select"
                      className="mb-1 block text-[11px] font-medium text-ink-secondary"
                    >
                      Certified Model
                    </label>
                    <select
                      id="session-model-select"
                      value={selectedModel}
                      onChange={(e) => setSelectedModel(e.target.value)}
                      disabled={isCertificationPending}
                      className="w-full rounded-md border border-white/10 bg-canvas px-3 py-2 font-mono text-xs text-ink-primary focus:border-accent disabled:opacity-50"
                    >
                      {eligibleModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {!selectedHasVerifiedKey && (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-300">
                    <span>
                      No verified {PROVIDER_LABELS[selectedProvider] || selectedProvider} key found in your vault.
                    </span>
                    <button
                      type="button"
                      onClick={() => navigateTo(SCREENS.SETTINGS)}
                      className="font-medium underline hover:text-amber-200 whitespace-nowrap"
                    >
                      Add Key
                    </button>
                  </div>
                )}

                {configError && (
                  <div className="rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                    {configError}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleSaveConfig}
                    disabled={isConfiguring || isCertificationPending || !selectedHasVerifiedKey}
                    className="btn-primary"
                  >
                    {isConfiguring ? 'Saving...' : 'Save Session Configuration'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Analytical Conversation Stream */}
        <main className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
          <div className="mx-auto max-w-3xl space-y-5">
            {messages.length === 0 ? (
              <div className="py-10">
                <div className="rounded-xl border border-white/[0.07] bg-panel p-6 sm:p-8">
                  <div className="flex items-start gap-4">
                    <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg border border-accent/30 bg-accent/15 text-accent">
                      <AnalyticsIcon className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-ink-primary">
                        Ready to analyze
                      </h2>
                      <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                        Upload a dataset or ask a question to begin. Python code generated during analysis executes inside an isolated Docker sandbox.
                      </p>
                    </div>
                  </div>

                  {/* Dataset Dropzone Strip if none attached */}
                  {!currentSession?.datasetMeta && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={isUploading}
                      className="mt-5 flex w-full items-center justify-between rounded-lg border border-dashed border-white/15 bg-surface/60 px-4 py-3.5 text-left transition-colors hover:border-accent/50 hover:bg-surface disabled:opacity-50"
                    >
                      <div className="flex items-center gap-3">
                        <UploadIcon className="h-4 w-4 text-sky-400 flex-shrink-0" />
                        <div>
                          <div className="text-xs font-medium text-ink-primary">
                            {isUploading ? 'Profiling dataset...' : 'Attach tabular or JSON dataset'}
                          </div>
                          <div className="text-[11px] text-ink-muted">
                            Click to browse or drag & drop .csv, .tsv, .json, .ndjson (max 10 MB)
                          </div>
                        </div>
                      </div>
                      <span className="rounded border border-white/10 bg-panel px-2 py-1 font-mono text-[10px] text-ink-secondary">
                        Browse
                      </span>
                    </button>
                  )}

                  {/* Contextual Analytical Prompt Starters */}
                  <div className="mt-5">
                    <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                      {datasetProfile ? `Suggested queries for ${datasetProfile.originalName}` : 'Suggested prompts'}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {starterPrompts.map((promptText, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            setInputText(promptText);
                            textareaRef.current?.focus();
                          }}
                          className="rounded-lg border border-white/[0.07] bg-surface/60 p-3 text-left text-xs leading-relaxed text-ink-secondary transition-colors hover:border-white/15 hover:bg-elevated hover:text-ink-primary"
                        >
                          {promptText}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              messages.map((msg, index) => {
                const msgId = msg.id || msg._id || `msg-${index}`;
                const isUser = msg.sender === 'user' || msg.role === 'user';
                const isErr = Boolean(msg.isError);
                const textContent = msg.content || msg.text || '';
                const validCharts = Array.isArray(msg.attachments)
                  ? msg.attachments.filter(isSafeArtifactUrl)
                  : [];

                return (
                  <article
                    key={msgId}
                    className={`rounded-lg border p-4 ${
                      isUser
                        ? 'border-white/[0.08] bg-surface/80'
                        : isErr
                          ? 'border-red-500/25 bg-red-500/[0.06]'
                          : 'border-white/[0.07] bg-panel'
                    }`}
                  >
                    {/* Message Header */}
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <div
                          className={`flex h-6 w-6 items-center justify-center rounded-md border text-xs ${
                            isUser
                              ? 'border-white/10 bg-elevated text-ink-secondary'
                              : isErr
                                ? 'border-red-500/30 bg-red-500/15 text-red-400'
                                : 'border-accent/30 bg-accent/15 text-accent'
                          }`}
                        >
                          {isUser ? (
                            <PersonIcon className="h-3.5 w-3.5" />
                          ) : isErr ? (
                            <ExclamationIcon className="h-3.5 w-3.5" />
                          ) : activeProvider ? (
                            <ProviderMark provider={activeProvider} className="h-3.5 w-3.5" />
                          ) : (
                            <SparklesIcon className="h-3.5 w-3.5" />
                          )}
                        </div>

                        <span className="text-xs font-semibold text-ink-primary">
                          {isUser
                            ? 'You'
                            : isErr
                              ? 'Execution Error'
                              : PROVIDER_LABELS[activeProvider] || 'Analyst Agent'}
                        </span>

                        {!isUser && !isErr && currentSession?.model && (
                          <span className="hidden sm:inline font-mono text-[10.5px] text-ink-muted">
                            {currentSession.model}
                          </span>
                        )}

                        {isErr && msg.code && (
                          <span className="rounded border border-red-500/25 bg-red-500/10 px-1.5 py-0.5 font-mono text-[10px] text-red-300">
                            {msg.code}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {msg.timestamp && (
                          <span className="tabular-nums font-mono text-[10.5px] text-ink-muted">
                            {formatTimestamp(msg.timestamp)}
                          </span>
                        )}
                        {!isErr && textContent && (
                          <button
                            type="button"
                            onClick={() => handleCopyMessage(msgId, textContent)}
                            className="rounded p-1 text-ink-muted hover:bg-white/5 hover:text-ink-primary"
                            title="Copy message"
                            aria-label="Copy message"
                          >
                            {copiedMsgId === msgId ? (
                              <CheckIcon className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <CopyIcon className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Message Body */}
                    {isUser ? (
                      <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-ink-primary pl-8">
                        {textContent}
                      </p>
                    ) : isErr ? (
                      <div className="pl-8 space-y-2.5">
                        <p className="text-xs leading-relaxed text-red-200">{textContent}</p>
                        {msg.failedPrompt && canChat && !isLoading && (
                          <button
                            type="button"
                            onClick={() => handleSend(msg.failedPrompt)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-xs font-medium text-red-200 hover:bg-red-500/20"
                          >
                            <RefreshIcon className="h-3 w-3" />
                            <span>Retry Query</span>
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="pl-0 sm:pl-8">
                        <MarkdownRenderer
                          content={textContent}
                          onRunPython={handleOpenCodeInSandbox}
                        />

                        {validCharts.length > 0 && (
                          <div className="mt-3.5 grid grid-cols-1 gap-3">
                            {validCharts.map((url, cIdx) => (
                              <figure
                                key={url}
                                className="overflow-hidden rounded-lg border border-white/10 bg-canvas"
                              >
                                <figcaption className="flex items-center justify-between border-b border-white/[0.07] bg-surface px-3 py-1.5 text-[11px] text-ink-secondary">
                                  <span className="font-mono">Figure {cIdx + 1} • Sandbox Output</span>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setLightboxUrl(url)}
                                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-ink-secondary hover:bg-white/5 hover:text-ink-primary"
                                    >
                                      <ExpandIcon className="h-3 w-3" />
                                      <span>Expand</span>
                                    </button>
                                    <a
                                      href={url}
                                      download={`analysis-figure-${cIdx + 1}.png`}
                                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-ink-secondary hover:bg-white/5 hover:text-ink-primary"
                                    >
                                      <DownloadIcon className="h-3 w-3" />
                                      <span>PNG</span>
                                    </a>
                                  </div>
                                </figcaption>
                                <img
                                  src={url}
                                  alt="Generated analysis chart"
                                  loading="lazy"
                                  onClick={() => setLightboxUrl(url)}
                                  className="max-h-[420px] w-full cursor-zoom-in object-contain p-2"
                                />
                              </figure>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })
            )}

            {isLoading && (
              <div className="flex items-center justify-between rounded-lg border border-accent/25 bg-panel px-4 py-3">
                <div className="flex items-center gap-3">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-accent" />
                  </span>
                  <span className="text-xs font-medium text-ink-primary">
                    Thinking...
                  </span>
                  <span className="hidden sm:inline text-xs text-ink-muted">
                    Running inference & sandbox tool loop
                  </span>
                </div>
                {currentSession?.model && (
                  <span className="font-mono text-[11px] text-ink-muted">
                    {currentSession.model}
                  </span>
                )}
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
        </main>

        {/* Bottom Analytical Composer Dock */}
        <footer className="flex-shrink-0 border-t border-white/[0.07] bg-panel px-4 py-3 sm:px-6">
          <div className="mx-auto max-w-3xl space-y-2">
            {uploadError && (
              <div className="flex items-center justify-between rounded-md border border-red-500/25 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                <span>{uploadError}</span>
                <button
                  type="button"
                  onClick={() => setUploadError(null)}
                  className="ml-2 text-red-300 hover:text-white"
                  aria-label="Dismiss upload error"
                >
                  <CloseIcon className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Attached Dataset Pill */}
            {currentSession?.datasetMeta && (
              <div className="flex items-center justify-between gap-2 rounded-md border border-white/[0.08] bg-surface px-3 py-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setInspectorTab('schema');
                    if (window.innerWidth < 1280) setMobileInspectorOpen(true);
                    else setInspectorOpen(true);
                  }}
                  className="flex min-w-0 items-center gap-2 text-left hover:text-white"
                >
                  <span className="rounded border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] uppercase text-sky-300">
                    {currentSession.datasetMeta.format}
                  </span>
                  <span className="truncate font-medium text-ink-primary">
                    {currentSession.datasetMeta.originalName}
                  </span>
                  <span className="tabular-nums font-mono text-[11px] text-ink-muted whitespace-nowrap">
                    {currentSession.datasetMeta.rowCount.toLocaleString()} × {currentSession.datasetMeta.columnCount} • {formatBytes(currentSession.datasetMeta.sizeBytes)}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setConfirmAction('remove_dataset')}
                  disabled={isUploading}
                  className="text-[11px] text-ink-muted hover:text-red-400 disabled:opacity-40"
                >
                  Remove
                </button>
              </div>
            )}

            {/* Composer Input Box */}
            <div className="rounded-lg border border-white/10 bg-surface transition-colors focus-within:border-accent">
              <textarea
                ref={textareaRef}
                rows={1}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={!canChat}
                placeholder={
                  canChat
                    ? 'Type a message... Ask a statistical question or request a Python chart'
                    : 'Configure a verified provider and model above to start chatting'
                }
                aria-label="Analysis prompt"
                className="block w-full resize-none bg-transparent px-3.5 pt-2.5 pb-1.5 text-sm text-ink-primary placeholder-ink-muted focus:outline-none disabled:cursor-not-allowed disabled:opacity-45"
              />

              <div className="flex items-center justify-between px-2.5 pb-2 pt-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={!currentSession || isUploading}
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-white/[0.06] hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-40"
                    title="Upload Data (.csv, .tsv, .json, .ndjson)"
                    aria-label="Upload Data"
                  >
                    <PaperclipIcon className="h-3.5 w-3.5" />
                    <span>{isUploading ? 'Uploading...' : 'Attach Dataset'}</span>
                  </button>
                  <span className="hidden sm:inline text-[11px] text-ink-muted">
                    Enter to send • Shift+Enter for newline
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => handleSend()}
                  disabled={!canChat || !inputText.trim() || isLoading}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-accent text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-35"
                  title="Send Message"
                  aria-label="Send Message"
                >
                  <ArrowUpIcon className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </footer>
      </div>

      {/* Desktop Right-Hand Inspector Drawer */}
      {inspectorOpen && (
        <div className="hidden xl:flex w-[360px] flex-shrink-0 border-l border-white/[0.07]">
          <DatasetInspector
            session={currentSession}
            messages={messages}
            activeTab={inspectorTab}
            onTabChange={setInspectorTab}
            sandboxCode={sandboxCode}
            onSandboxCodeChange={setSandboxCode}
            onInsertColumn={handleInsertColumn}
            onTriggerUpload={() => fileInputRef.current?.click()}
            onRequestRemoveDataset={() => setConfirmAction('remove_dataset')}
            onInspectImage={(url) => setLightboxUrl(url)}
            onClose={() => setInspectorOpen(false)}
            isUploading={isUploading}
          />
        </div>
      )}

      {/* Mobile / Tablet Slide-Over Inspector Sheet */}
      {mobileInspectorOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end xl:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Workspace Inspector"
        >
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={() => setMobileInspectorOpen(false)}
          />
          <div className="relative z-10 flex w-full max-w-md flex-col border-l border-white/10 bg-panel shadow-panel">
            <DatasetInspector
              session={currentSession}
              messages={messages}
              activeTab={inspectorTab}
              onTabChange={setInspectorTab}
              sandboxCode={sandboxCode}
              onSandboxCodeChange={setSandboxCode}
              onInsertColumn={(col) => {
                handleInsertColumn(col);
                setMobileInspectorOpen(false);
              }}
              onTriggerUpload={() => fileInputRef.current?.click()}
              onRequestRemoveDataset={() => setConfirmAction('remove_dataset')}
              onInspectImage={(url) => setLightboxUrl(url)}
              onClose={() => setMobileInspectorOpen(false)}
              isUploading={isUploading}
            />
          </div>
        </div>
      )}

      {/* Chart Lightbox Modal */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-xs p-4 sm:p-8"
          role="dialog"
          aria-modal="true"
          aria-label="Expanded chart preview"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxUrl(null);
          }}
        >
          <div className="max-h-full max-w-5xl overflow-hidden rounded-xl border border-white/15 bg-panel shadow-panel flex flex-col">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-2.5">
              <span className="font-mono text-xs text-ink-secondary">Generated Chart Artifact</span>
              <div className="flex items-center gap-2">
                <a
                  href={lightboxUrl}
                  download="analysis-chart.png"
                  className="btn-secondary py-1 px-2.5"
                >
                  <DownloadIcon className="h-3.5 w-3.5" />
                  <span>Download PNG</span>
                </a>
                <button
                  type="button"
                  onClick={() => setLightboxUrl(null)}
                  className="rounded-md p-1 text-ink-secondary hover:bg-white/5 hover:text-ink-primary"
                  aria-label="Close chart preview"
                >
                  <CloseIcon className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="overflow-auto bg-canvas p-4">
              <img
                src={lightboxUrl}
                alt="Expanded analysis chart"
                className="max-h-[78vh] w-auto mx-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Dialog for Clear History & Remove Dataset */}
      <ConfirmDialog
        isOpen={Boolean(confirmAction)}
        title={
          confirmAction === 'clear_history'
            ? 'Clear conversation history?'
            : 'Remove attached dataset?'
        }
        description={
          confirmAction === 'clear_history'
            ? 'All messages in this session will be permanently deleted. Your session configuration and attached dataset will remain intact.'
            : `Detach "${currentSession?.datasetMeta?.originalName || 'dataset'}" from this session? Existing conversation messages will be preserved.`
        }
        confirmLabel={confirmAction === 'clear_history' ? 'Clear History' : 'Remove Dataset'}
        variant="danger"
        onConfirm={handleConfirmDialogAction}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}

export default ChatPage;
