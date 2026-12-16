import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useAgent, SCREENS } from '../context/AgentContext.jsx';
import { MODEL_CATALOGUE } from '../context/sessionState.js';
import { MarkdownRenderer } from '../components/MarkdownRenderer.jsx';

const SAFE_ARTIFACT_URL_RE = /^\/api\/sessions\/[0-9a-fA-F]{24}\/artifacts\/[0-9a-fA-F-]+\.png$/i;

function isSafeArtifactUrl(url) {
  return typeof url === 'string' && SAFE_ARTIFACT_URL_RE.test(url);
}
import {
  ArrowBackIcon,
  TrashIcon,
  AnalyticsIcon,
  PersonIcon,
  SparklesIcon,
  PlusIcon,
  ArrowUpIcon,
  SettingsIcon,
  ExclamationIcon
} from '../components/Icons.jsx';

/**
 * ChatPage component providing the interactive data analysis conversation interface.
 * Enforces session configuration and verified BYOK credential readiness before enabling chat.
 */
export function ChatPage() {
  const {
    currentSession,
    activeProvider,
    activeModel,
    isConfigured,
    messages,
    isLoading,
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
  const [configError, setConfigError] = useState(null);
  const [isConfiguring, setIsConfiguring] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState(null);

  const messagesEndRef = useRef(null);
  const fileInputRef = useRef(null);

  // Sync local selector if activeProvider/activeModel changes
  useEffect(() => {
    if (activeProvider) setSelectedProvider(activeProvider);
    if (activeModel) setSelectedModel(activeModel);
  }, [activeProvider, activeModel]);

  // Models filtered strictly by enabled === true for selected provider
  const eligibleModels = useMemo(() => {
    return Object.entries(MODEL_CATALOGUE)
      .filter(([id, meta]) => meta.provider === selectedProvider && meta.enabled === true)
      .map(([id]) => id);
  }, [selectedProvider]);

  // Adjust selected model when provider changes
  useEffect(() => {
    if (eligibleModels.length > 0 && !eligibleModels.includes(selectedModel)) {
      setSelectedModel(eligibleModels[0]);
    }
  }, [eligibleModels, selectedModel]);

  // Credential readiness check
  const activeKeyRecord = useMemo(() => {
    if (!activeProvider || !Array.isArray(keys)) return null;
    return keys.find((k) => k.provider === activeProvider);
  }, [activeProvider, keys]);

  const hasVerifiedKey = activeKeyRecord && activeKeyRecord.validationStatus === 'verified';
  const canChat = isConfigured && hasVerifiedKey;

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isLoading]);

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    setUploadError(null);
    setIsUploading(true);
    try {
      const sessionId = currentSession?.id || currentSession?._id;
      await uploadDataset(sessionId, file);
      setInputText(`I've uploaded ${file.name}. Please analyze it.`);
    } catch (err) {
      setUploadError(err.message || 'Failed to upload dataset.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleRemoveDataset = async () => {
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
  };

  const handleSend = async () => {
    if (!canChat || !inputText.trim() || isLoading) return;
    const textToSend = inputText;
    setInputText('');
    await sendMessage(textToSend);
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
    } catch (err) {
      setConfigError(err.message || 'Failed to update session configuration.');
    } finally {
      setIsConfiguring(false);
    }
  };

  const isCertificationPending = selectedProvider === 'gemini' || selectedProvider === 'anthropic';

  return (
    <div className="flex flex-col h-screen bg-scaffold text-white font-sans selection:bg-brand-primary/30">
      {/* Top App Bar */}
      <header className="sticky top-0 z-20 bg-scaffold/90 backdrop-blur-md border-b border-white/5 px-4 sm:px-6 py-3 flex items-center justify-between">
        <div className="flex items-center space-x-3">
          <button
            onClick={goBack}
            className="p-2 rounded-xl text-white/70 hover:text-white hover:bg-white/5 transition-colors"
            title="Back to Home"
            aria-label="Back"
          >
            <ArrowBackIcon className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-base sm:text-lg font-bold font-display text-white">
              Analysis Session
            </h1>
            {isConfigured ? (
              <div className="text-xs font-mono text-white/40 flex items-center gap-1.5">
                <span>{activeProvider} • {currentSession?.model}</span>
                {hasVerifiedKey ? (
                  <span className="text-[10px] text-green-400 bg-green-500/10 px-1.5 py-0.5 rounded border border-green-500/20">
                    Verified Key
                  </span>
                ) : (
                  <span className="text-[10px] text-red-400 bg-red-500/10 px-1.5 py-0.5 rounded border border-red-500/20">
                    No Verified Key
                  </span>
                )}
              </div>
            ) : (
              <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-mono font-medium bg-amber-500/10 text-amber-400 border border-amber-500/20">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                Unconfigured
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center space-x-2">
          <button
            onClick={() => navigateTo(SCREENS.SETTINGS)}
            className="p-2 rounded-xl text-white/60 hover:text-white hover:bg-white/5 transition-colors"
            title="Open BYOK Settings"
            aria-label="Open Settings"
          >
            <SettingsIcon className="w-5 h-5" />
          </button>
          <button
            onClick={clearHistory}
            className="p-2 rounded-xl text-white/60 hover:text-red-400 hover:bg-white/5 transition-colors"
            title="Clear History"
            aria-label="Clear History"
          >
            <TrashIcon className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Contextual Configuration Banner if Unconfigured or Missing Key */}
      {(!isConfigured || !hasVerifiedKey) && (
        <div className="bg-amber-500/10 border-b border-amber-500/20 p-4 sm:px-6">
          <div className="max-w-4xl mx-auto space-y-3">
            <div className="flex items-start justify-between">
              <div className="flex items-center space-x-2 text-amber-400 text-xs font-bold uppercase tracking-wider">
                <ExclamationIcon className="w-4 h-4 flex-shrink-0" />
                <span>
                  {!isConfigured
                    ? 'Session Configuration Required'
                    : `Verified API Key Required for ${activeProvider}`}
                </span>
              </div>
              <button
                onClick={() => navigateTo(SCREENS.SETTINGS)}
                className="text-xs text-brand-primary underline hover:text-brand-primary/80 font-medium"
              >
                Manage Keys in Settings →
              </button>
            </div>

            {/* Provider and Model Selector */}
            <div className="bg-black/30 rounded-xl p-3 border border-white/5 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-white/60 uppercase font-bold mb-1">
                    Inference Provider
                  </label>
                  <select
                    value={selectedProvider}
                    onChange={(e) => setSelectedProvider(e.target.value)}
                    className="w-full bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-brand-primary"
                  >
                    <option value="mistral">Mistral AI</option>
                    <option value="openai">OpenAI</option>
                    <option value="gemini">Google Gemini (Certification Pending)</option>
                    <option value="anthropic">Anthropic (Certification Pending)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-white/60 uppercase font-bold mb-1">
                    Model
                  </label>
                  {isCertificationPending ? (
                    <div className="text-xs text-amber-400 bg-amber-500/5 border border-amber-500/20 rounded-lg px-3 py-2">
                      Certification in progress
                    </div>
                  ) : (
                    <select
                      value={selectedModel}
                      onChange={(e) => setSelectedModel(e.target.value)}
                      className="w-full bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-brand-primary"
                    >
                      {eligibleModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              {isCertificationPending && (
                <p className="text-[11px] text-amber-400/90 leading-relaxed">
                  Notice: Upstream snapshot retirement requires live adapter re-certification.
                  Chat inference is temporarily restricted to active providers (Mistral, OpenAI).
                </p>
              )}

              {configError && (
                <div className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg p-2">
                  {configError}
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleSaveConfig}
                  disabled={isConfiguring || isCertificationPending}
                  className="px-4 py-2 rounded-lg bg-brand-primary text-white text-xs font-bold hover:bg-brand-primary/90 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                >
                  {isConfiguring ? 'Persisting Configuration...' : 'Save Session Configuration'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Messages Scroll Area */}
      <main className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-6 my-auto">
            <div className="p-6 rounded-full bg-white/[0.03] text-brand-primary/50 mb-6">
              <AnalyticsIcon className="w-16 h-16" />
            </div>
            <h2 className="text-xl sm:text-2xl font-bold font-display text-white/70 mb-2">
              Ready to analyze
            </h2>
            <p className="text-white/40 text-sm max-w-sm">
              Upload a dataset or ask a question to begin.
            </p>
          </div>
        ) : (
          messages.map((msg, index) => {
            const isUser = msg.sender === 'user' || msg.role === 'user';
            return (
              <div
                key={msg.id || index}
                className={`flex items-start space-x-3 ${isUser ? 'flex-row-reverse space-x-reverse' : 'flex-row'}`}
              >
                <div
                  className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 text-white ${
                    isUser ? 'bg-white/10' : 'bg-brand-primary text-white shadow-md shadow-brand-primary/20'
                  }`}
                >
                  {isUser ? <PersonIcon className="w-4 h-4" /> : <SparklesIcon className="w-4 h-4" />}
                </div>

                <div
                  className={`max-w-[85%] sm:max-w-[75%] rounded-[24px] px-5 py-4 ${
                    isUser
                      ? 'bg-gradient-to-br from-brand-primary to-brand-secondary text-white rounded-tr-sm shadow-lg shadow-brand-primary/10'
                      : 'bg-card border border-white/5 text-white/90 rounded-tl-sm'
                  }`}
                >
                  <div className="text-[11px] font-bold text-white/60 mb-1">
                    {isUser ? 'You' : 'Mistral Analyst'}
                  </div>
                  {isUser ? (
                    <p className="text-sm leading-relaxed whitespace-pre-wrap">{msg.content || msg.text}</p>
                  ) : (
                    <>
                      <MarkdownRenderer content={msg.content || msg.text} />
                      {Array.isArray(msg.attachments) && msg.attachments.some(isSafeArtifactUrl) && (
                        <div className="mt-3 space-y-2">
                          {msg.attachments.filter(isSafeArtifactUrl).map((url) => (
                            <img
                              key={url}
                              src={url}
                              alt="Generated analysis chart"
                              loading="lazy"
                              className="max-w-full rounded-xl border border-white/10 bg-black/30"
                            />
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}

        {isLoading && (
          <div className="flex items-start space-x-3">
            <div className="w-8 h-8 rounded-full bg-brand-primary flex items-center justify-center flex-shrink-0 text-white shadow-md shadow-brand-primary/20">
              <SparklesIcon className="w-4 h-4" />
            </div>
            <div className="bg-card border border-white/5 rounded-[24px] rounded-tl-sm px-5 py-4 flex items-center space-x-2">
              <span className="text-xs text-white/50">Thinking...</span>
              <div className="w-2 h-2 rounded-full bg-brand-primary animate-pulse" />
              <div className="w-2 h-2 rounded-full bg-brand-primary animate-pulse delay-75" />
              <div className="w-2 h-2 rounded-full bg-brand-primary animate-pulse delay-150" />
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </main>

      {/* Input Area */}
      <footer className="bg-surface border-t border-white/5 p-4 sm:p-5">
        <div className="max-w-4xl mx-auto space-y-2">
          {uploadError && (
            <div className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
              {uploadError}
            </div>
          )}

          {currentSession?.datasetMeta && (
            <div className="flex items-center justify-between text-xs bg-white/[0.04] border border-white/10 rounded-xl px-3 py-2 text-white/80">
              <div className="flex items-center space-x-2 truncate">
                <span className="px-1.5 py-0.5 rounded bg-brand-primary/20 text-brand-primary font-mono text-[10px] uppercase">
                  {currentSession.datasetMeta.format}
                </span>
                <span className="font-medium truncate">{currentSession.datasetMeta.originalName}</span>
                <span className="text-white/40 font-mono">
                  {currentSession.datasetMeta.rowCount} rows × {currentSession.datasetMeta.columnCount} cols
                </span>
              </div>
              <button
                type="button"
                onClick={handleRemoveDataset}
                disabled={isUploading}
                className="ml-3 text-[11px] text-white/50 hover:text-red-400 transition-colors disabled:opacity-40"
              >
                Remove
              </button>
            </div>
          )}

          <div className="flex items-center space-x-3">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileChange}
              accept=".csv,.json,.xlsx,.parquet"
              className="hidden"
              disabled={!canChat || isUploading}
            />

            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={!canChat || isUploading}
              className="w-10 h-10 rounded-full bg-white/5 hover:bg-white/10 text-white/70 hover:text-white flex items-center justify-center transition-colors flex-shrink-0 disabled:opacity-30 disabled:cursor-not-allowed"
              title="Upload Data"
              aria-label="Upload Data"
            >
              <PlusIcon className="w-5 h-5" />
            </button>

            <div className="flex-1 relative">
              <textarea
                rows={1}
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={!canChat}
                placeholder="Type a message..."
                className="w-full bg-white/[0.03] border border-white/10 focus:border-brand-primary/50 text-white placeholder-white/25 rounded-[28px] px-6 py-3.5 text-sm resize-none focus:outline-none transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              />
            </div>

            <button
              onClick={handleSend}
              disabled={!canChat || !inputText.trim() || isLoading}
              className="w-11 h-11 rounded-full bg-gradient-to-r from-brand-primary to-brand-secondary text-white flex items-center justify-center shadow-lg hover:opacity-95 active:scale-95 transition-all disabled:opacity-40 disabled:cursor-not-allowed flex-shrink-0"
              title="Send Message"
              aria-label="Send Message"
            >
              <ArrowUpIcon className="w-5 h-5" />
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default ChatPage;
