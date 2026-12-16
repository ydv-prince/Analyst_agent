import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import api from '../services/api.js';
import {
  isSessionConfigured,
  assertValidSessionPayload,
  resolveSessionMetadata,
  prepareChatPayload
} from './sessionState.js';

const AgentContext = createContext(null);

export const SCREENS = {
  HOME: 'home',
  CHAT: 'chat',
  SETTINGS: 'settings'
};

export const SYSTEM_PROMPT = `You are a data analyst AI assistant. Your role is to:
1. Load and explore datasets from files or URLs
2. Perform statistical analysis and data cleaning
3. Create visualizations using matplotlib/plotly
4. Answer questions about data with clear explanations
5. Provide actionable insights with proper caveats`;

/**
 * AgentProvider component providing application-wide state management.
 * Manages active session, conversation message history, loading state, error state,
 * and zero-dependency stack-based screen navigation.
 *
 * Enforces backend session data as the sole authority for provider and model configuration.
 */
export function AgentProvider({ children }) {
  const [currentSession, setCurrentSession] = useState(null);
  const [messages, setMessages] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [currentScreen, setCurrentScreen] = useState(SCREENS.HOME);
  const [keys, setKeys] = useState([]);

  // Fetch BYOK credentials for authenticated user
  const refreshKeys = useCallback(async () => {
    try {
      const res = await api.getKeys();
      if (res && Array.isArray(res.keys)) {
        setKeys(res.keys);
      }
    } catch (err) {
      console.error('[AgentContext] Failed to refresh keys:', err.message);
    }
  }, []);

  useEffect(() => {
    refreshKeys();
  }, [refreshKeys]);

  // Derive authoritative provider and model state strictly from the persisted backend session record
  const sessionMetadata = useMemo(() => {
    return resolveSessionMetadata(currentSession);
  }, [currentSession]);

  const activeProvider = sessionMetadata.provider;
  const activeModel = sessionMetadata.model;
  const isConfigured = sessionMetadata.isConfigured;
  const isUnconfigured = sessionMetadata.isUnconfigured;

  // Sync browser back/forward buttons with stack navigation
  useEffect(() => {
    const handlePopState = (event) => {
      if (event.state && event.state.screen) {
        setCurrentScreen(event.state.screen);
      } else {
        setCurrentScreen(SCREENS.HOME);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  /**
   * Navigate between Home, Chat, and Settings without third-party router dependencies.
   */
  const navigateTo = useCallback((screen) => {
    if (Object.values(SCREENS).includes(screen)) {
      setCurrentScreen(screen);
      window.history.pushState({ screen }, '', `#${screen}`);
    }
  }, []);

  const goBack = useCallback(() => {
    setCurrentScreen(SCREENS.HOME);
    window.history.pushState({ screen: SCREENS.HOME }, '', `#${SCREENS.HOME}`);
  }, []);

  /**
   * Initializes a new session on the Express backend and resets local conversation state.
   * State is updated ONLY after the backend successfully responds with a valid session.
   * Accepts either an options object { agentName, provider, model } or positional arguments (agentName, model, provider).
   *
   * @param {object|string} optionsOrAgentName - Creation options or agent name string
   * @param {string} [modelArg] - Optional model identifier
   * @param {string} [providerArg] - Optional provider identifier
   */
  const startNewSession = useCallback(async (optionsOrAgentName = {}, modelArg, providerArg) => {
    setIsLoading(true);
    setError(null);
    try {
      let payload = {};
      if (typeof optionsOrAgentName === 'string') {
        payload.agentName = optionsOrAgentName;
        if (typeof modelArg === 'string' && modelArg.trim()) {
          payload.model = modelArg.trim();
        }
        if (typeof providerArg === 'string' && providerArg.trim()) {
          payload.provider = providerArg.trim();
        }
      } else if (optionsOrAgentName && typeof optionsOrAgentName === 'object') {
        payload = { ...optionsOrAgentName };
      }

      const session = await api.createSession(payload);
      const validatedSession = assertValidSessionPayload(session);

      // State is updated strictly using the confirmed backend response
      setCurrentSession(validatedSession);
      setMessages([]);
      navigateTo(SCREENS.CHAT);
      return validatedSession;
    } catch (err) {
      console.error('[AgentContext] Failed to start new session:', err.message);
      setError({
        message: err.message,
        code: err.code || 'CREATE_SESSION_FAILED',
        status: err.status || 500
      });
      // Failed requests do NOT corrupt or partially overwrite the active session
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [navigateTo]);

  /**
   * Loads an existing session and its full chronological message history from the backend.
   * Provider and model values are sourced strictly from the backend session document.
   * Legacy sessions with null/missing provider/model are detected explicitly as unconfigured.
   *
   * @param {string} sessionId - MongoDB ObjectId of the target session
   */
  const loadSession = useCallback(async (sessionId) => {
    if (!sessionId) return;
    setIsLoading(true);
    setError(null);
    try {
      const data = await api.getSession(sessionId);
      const validatedSession = assertValidSessionPayload(data);

      // Sourced strictly from confirmed backend data
      setCurrentSession(validatedSession);
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      return data;
    } catch (err) {
      console.error(`[AgentContext] Failed to load session ${sessionId}:`, err.message);
      setError({
        message: err.message,
        code: err.code || 'LOAD_SESSION_FAILED',
        status: err.status || 500
      });
      // Failed load does NOT corrupt or replace the active session with incomplete data
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, []);

  /**
   * Dispatches a user prompt to the backend chat completions endpoint.
   * Enforces that the session is valid and configured; rejects unconfigured legacy sessions.
   * Does NOT supply client-side provider/model overrides; backend session remains authoritative.
   *
   * @param {string} text - User prompt content
   */
  const sendMessage = useCallback(async (text) => {
    if (!text || typeof text !== 'string' || !text.trim()) {
      return;
    }

    const trimmedText = text.trim();
    setError(null);

    // Validate chat invocation prerequisites and construct strict payload
    let chatPayload;
    try {
      chatPayload = prepareChatPayload(currentSession, trimmedText);
    } catch (validationErr) {
      setError({
        message: validationErr.message,
        code: validationErr.code || 'VALIDATION_ERROR',
        status: validationErr.status || 400
      });
      return;
    }

    // Optimistically append user message to UI state
    const optimisticUserMessage = {
      id: `temp-${Date.now()}`,
      sessionId: chatPayload.sessionId,
      content: chatPayload.content,
      role: 'user',
      timestamp: new Date().toISOString(),
      isError: false
    };

    setMessages((prev) => [...prev, optimisticUserMessage]);
    setIsLoading(true);

    try {
      // Dispatches strictly { sessionId, content } without provider/model overrides
      const assistantMessage = await api.sendChatMessage(chatPayload.sessionId, chatPayload.content);
      setMessages((prev) => [...prev, assistantMessage]);
      return assistantMessage;
    } catch (err) {
      console.error('[AgentContext] Message dispatch failed:', err.message);
      // Display error bubble in chat list
      const errorBubble = {
        id: `err-${Date.now()}`,
        sessionId: chatPayload.sessionId,
        content: `Error: ${err.message}`,
        role: 'assistant',
        timestamp: new Date().toISOString(),
        isError: true,
        code: err.code || 'CHAT_ERROR',
        status: err.status || 500
      };
      setMessages((prev) => [...prev, errorBubble]);
      setError({
        message: err.message,
        code: err.code || 'CHAT_ERROR',
        status: err.status || 500,
        data: err.data
      });
    } finally {
      setIsLoading(false);
    }
  }, [currentSession]);

  /**
   * Clears the active conversation history on the backend and in local state.
   */
  const clearHistory = useCallback(async () => {
    const sessionId = currentSession?.id || currentSession?._id;
    if (!sessionId) {
      setMessages([]);
      return;
    }

    setIsLoading(true);
    try {
      await api.clearSessionMessages(sessionId);
      setMessages([]);
    } catch (err) {
      console.error('[AgentContext] Failed to clear history:', err.message);
      setError({
        message: err.message,
        code: err.code || 'CLEAR_HISTORY_FAILED',
        status: err.status || 500
      });
    } finally {
      setIsLoading(false);
    }
  }, [currentSession]);

  /**
   * Updates session configuration (provider, model, agentName) backed by PATCH /api/sessions/:id.
   */
  const configureSession = useCallback(async (sessionId, { provider, model, agentName }) => {
    setIsLoading(true);
    setError(null);
    try {
      const targetId = sessionId || currentSession?.id || currentSession?._id;
      if (!targetId) {
        throw new Error('No active session to configure.');
      }
      const updated = await api.updateSession(targetId, { provider, model, agentName });
      const validated = assertValidSessionPayload(updated);
      setCurrentSession(validated);
      return validated;
    } catch (err) {
      console.error('[AgentContext] Failed to configure session:', err.message);
      setError({
        message: err.message,
        code: err.code || 'CONFIGURE_SESSION_FAILED',
        status: err.status || 500,
        data: err.data
      });
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [currentSession]);

  /**
   * Uploads and profiles a dataset file for the target session.
   */
  const uploadDataset = useCallback(async (sessionId, file) => {
    setError(null);
    const targetId = sessionId || currentSession?.id || currentSession?._id;
    if (!targetId) {
      throw new Error('No active session for dataset upload.');
    }
    const result = await api.uploadSessionDataset(targetId, file);
    const validated = assertValidSessionPayload(result);
    setCurrentSession(validated);
    return result;
  }, [currentSession]);

  /**
   * Removes the attached dataset from the target session.
   */
  const removeDataset = useCallback(async (sessionId) => {
    setError(null);
    const targetId = sessionId || currentSession?.id || currentSession?._id;
    if (!targetId) {
      throw new Error('No active session to remove dataset from.');
    }
    const result = await api.deleteSessionDataset(targetId);
    const validated = assertValidSessionPayload(result);
    setCurrentSession(validated);
    return result;
  }, [currentSession]);

  const value = {
    currentSession,
    activeProvider,
    activeModel,
    isConfigured,
    isUnconfigured,
    messages,
    isLoading,
    error,
    currentScreen,
    navigateTo,
    goBack,
    startNewSession,
    loadSession,
    sendMessage,
    clearHistory,
    keys,
    refreshKeys,
    configureSession,
    uploadDataset,
    removeDataset,
    systemPrompt: SYSTEM_PROMPT
  };

  return <AgentContext.Provider value={value}>{children}</AgentContext.Provider>;
}

export function useAgent() {
  const context = useContext(AgentContext);
  if (!context) {
    throw new Error('useAgent must be used within an AgentProvider');
  }
  return context;
}

export { isSessionConfigured };
export default AgentContext;
