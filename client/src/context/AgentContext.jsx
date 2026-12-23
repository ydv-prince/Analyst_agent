import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef
} from 'react';
import api from '../services/api.js';
import {
  MODEL_CATALOGUE,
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
 * Resolves the first certified enabled model for a verified provider key, if available.
 */
function findDefaultVerifiedConfig(keysList) {
  if (!Array.isArray(keysList)) return null;
  const preferredOrder = ['mistral', 'openai', 'gemini', 'anthropic'];
  for (const prov of preferredOrder) {
    const hasVerified = keysList.some(
      (k) => k.provider === prov && k.validationStatus === 'verified'
    );
    if (hasVerified) {
      const match = Object.entries(MODEL_CATALOGUE).find(
        ([, meta]) => meta.provider === prov && meta.enabled === true
      );
      if (match) {
        return { provider: prov, model: match[0] };
      }
    }
  }
  return null;
}

/**
 * AgentProvider component providing application-wide state management.
 * Coordinates HttpOnly cookie authentication, live session catalog, active session & messages,
 * BYOK vault key metadata, and zero-dependency stack-based screen navigation.
 *
 * Enforces backend session data as the sole authority for provider and model configuration.
 */
export function AgentProvider({ children }) {
  // Authentication & system health state
  const [user, setUser] = useState(null);
  const [authStatus, setAuthStatus] = useState('checking'); // 'checking' | 'authenticated' | 'unauthenticated'
  const [systemHealth, setSystemHealth] = useState(null);

  // Workspace session catalog & active session state
  const [sessions, setSessions] = useState([]);
  const [sessionsPagination, setSessionsPagination] = useState({
    page: 1,
    limit: 50,
    total: 0,
    totalPages: 0,
    hasMore: false
  });
  const [isSessionsLoading, setIsSessionsLoading] = useState(false);

  const [currentSession, setCurrentSession] = useState(null);
  const [messages, setMessages] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [pendingPromptDraft, setPendingPromptDraft] = useState('');
  const [currentScreen, setCurrentScreen] = useState(SCREENS.HOME);
  const [keys, setKeys] = useState([]);

  // Monotonic generation token guarding against stale async responses across session switches / clearHistory
  const requestGenerationRef = useRef(0);
  const activeSessionIdRef = useRef(null);

  useEffect(() => {
    activeSessionIdRef.current = currentSession?.id || currentSession?._id || null;
  }, [currentSession]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const handleUnauthorized = useCallback((err) => {
    if (err && err.status === 401) {
      setUser(null);
      setAuthStatus('unauthenticated');
      setCurrentSession(null);
      setMessages([]);
      setSessions([]);
      setKeys([]);
      return true;
    }
    return false;
  }, []);

  // Probe backend health status
  const refreshHealth = useCallback(async () => {
    try {
      const raw = await api.getHealth();
      // Backend reports database as { status, connected }; normalize to a plain string for the UI.
      const dbRaw = raw?.database;
      const database =
        typeof dbRaw === 'string'
          ? dbRaw
          : dbRaw && typeof dbRaw === 'object'
            ? String(dbRaw.status || (dbRaw.connected ? 'connected' : 'disconnected'))
            : 'unknown';
      const health = { ...raw, database };
      setSystemHealth(health);
      return health;
    } catch {
      setSystemHealth({ status: 'unreachable', database: 'disconnected' });
      return null;
    }
  }, []);

  // Fetch BYOK credentials for authenticated user
  const refreshKeys = useCallback(async () => {
    try {
      const res = await api.getKeys();
      if (res && Array.isArray(res.keys)) {
        setKeys(res.keys);
      }
      return res?.keys || [];
    } catch (err) {
      handleUnauthorized(err);
      return [];
    }
  }, [handleUnauthorized]);

  // Fetch paginated sessions owned by authenticated user
  const refreshSessions = useCallback(async (params = { page: 1, limit: 50 }) => {
    setIsSessionsLoading(true);
    try {
      const res = await api.listSessions(params);
      if (res && Array.isArray(res.sessions)) {
        setSessions(res.sessions);
        if (res.pagination) {
          setSessionsPagination(res.pagination);
        }
      }
      return res;
    } catch (err) {
      handleUnauthorized(err);
      return null;
    } finally {
      setIsSessionsLoading(false);
    }
  }, [handleUnauthorized]);

  // Bootstrap authentication state and workspace data on mount
  const checkAuth = useCallback(async () => {
    setAuthStatus('checking');
    refreshHealth();
    try {
      const res = await api.getCurrentUser();
      if (res && res.user) {
        setUser(res.user);
        setAuthStatus('authenticated');
        await Promise.all([refreshKeys(), refreshSessions()]);
        return res.user;
      }
      setUser(null);
      setAuthStatus('unauthenticated');
      return null;
    } catch {
      setUser(null);
      setAuthStatus('unauthenticated');
      return null;
    }
  }, [refreshHealth, refreshKeys, refreshSessions]);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  const login = useCallback(async ({ email, password }) => {
    setError(null);
    const res = await api.login({ email, password });
    if (res && res.user) {
      setUser(res.user);
      setAuthStatus('authenticated');
      setCurrentScreen(SCREENS.HOME);
      await Promise.all([refreshKeys(), refreshSessions(), refreshHealth()]);
    }
    return res;
  }, [refreshKeys, refreshSessions, refreshHealth]);

  const register = useCallback(async ({ email, password, displayName }) => {
    setError(null);
    const res = await api.register({ email, password, displayName });
    if (res && res.user) {
      setUser(res.user);
      setAuthStatus('authenticated');
      setCurrentScreen(SCREENS.HOME);
      await Promise.all([refreshKeys(), refreshSessions(), refreshHealth()]);
    }
    return res;
  }, [refreshKeys, refreshSessions, refreshHealth]);

  const logout = useCallback(async () => {
    requestGenerationRef.current += 1;
    try {
      await api.logout();
    } catch {
      // Proceed with local state teardown even if network/cookie already expired
    }
    setUser(null);
    setAuthStatus('unauthenticated');
    setCurrentSession(null);
    setMessages([]);
    setSessions([]);
    setKeys([]);
    setError(null);
    setCurrentScreen(SCREENS.HOME);
  }, []);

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
      if (event.state && event.state.screen && Object.values(SCREENS).includes(event.state.screen)) {
        setCurrentScreen(event.state.screen);
      } else {
        setCurrentScreen(SCREENS.HOME);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  /**
   * Navigate between Home, Chat, and Settings using zero-dependency stack navigation.
   */
  const navigateTo = useCallback((screen) => {
    if (Object.values(SCREENS).includes(screen)) {
      setError(null);
      setCurrentScreen(screen);
      window.history.pushState({ screen }, '', `#${screen}`);
    }
  }, []);

  const goBack = useCallback(() => {
    setError(null);
    setCurrentScreen(SCREENS.HOME);
    window.history.pushState({ screen: SCREENS.HOME }, '', `#${SCREENS.HOME}`);
  }, []);

  // Keep session catalog entry synchronized when active session mutates
  const syncSessionInCatalog = useCallback((updatedSession) => {
    if (!updatedSession) return;
    const targetId = updatedSession.id || updatedSession._id;
    if (!targetId) return;
    setSessions((prev) => {
      const exists = prev.some((s) => (s.id || s._id) === targetId);
      if (!exists) {
        return [updatedSession, ...prev];
      }
      return prev.map((s) => ((s.id || s._id) === targetId ? { ...s, ...updatedSession } : s));
    });
  }, []);

  /**
   * Initializes a new session on the Express backend and resets local conversation state.
   * Auto-binds the user's verified provider/model when omitted so ready workspaces start configured.
   */
  const startNewSession = useCallback(async (optionsOrAgentName = {}, modelArg, providerArg) => {
    const generation = ++requestGenerationRef.current;
    setIsLoading(true);
    setError(null);
    try {
      let payload = {};
      let initialDraft = '';

      if (typeof optionsOrAgentName === 'string') {
        payload.agentName = optionsOrAgentName;
        if (typeof modelArg === 'string' && modelArg.trim()) {
          payload.model = modelArg.trim();
        }
        if (typeof providerArg === 'string' && providerArg.trim()) {
          payload.provider = providerArg.trim();
        }
      } else if (optionsOrAgentName && typeof optionsOrAgentName === 'object') {
        const { initialPrompt, autoConfigure = true, ...rest } = optionsOrAgentName;
        payload = { ...rest };
        if (typeof initialPrompt === 'string') {
          initialDraft = initialPrompt;
        }
        if (autoConfigure && !payload.provider && !payload.model) {
          const defaultVerified = findDefaultVerifiedConfig(keys);
          if (defaultVerified) {
            payload.provider = defaultVerified.provider;
            payload.model = defaultVerified.model;
          }
        }
      }

      const session = await api.createSession(payload);
      const validatedSession = assertValidSessionPayload(session);

      if (generation !== requestGenerationRef.current) {
        return validatedSession;
      }

      setCurrentSession(validatedSession);
      activeSessionIdRef.current = validatedSession.id || validatedSession._id;
      setMessages([]);
      setPendingPromptDraft(initialDraft);
      setSessions((prev) => [validatedSession, ...prev]);
      setSessionsPagination((prev) => ({ ...prev, total: (prev.total || 0) + 1 }));
      navigateTo(SCREENS.CHAT);
      return validatedSession;
    } catch (err) {
      if (!handleUnauthorized(err)) {
        setError({
          message: err.message,
          code: err.code || 'CREATE_SESSION_FAILED',
          status: err.status || 500
        });
      }
      throw err;
    } finally {
      if (generation === requestGenerationRef.current) {
        setIsLoading(false);
      }
    }
  }, [keys, navigateTo, handleUnauthorized]);

  /**
   * Loads an existing session and its full chronological message history from the backend.
   */
  const loadSession = useCallback(async (sessionId, { navigate = true } = {}) => {
    if (!sessionId) return null;
    const generation = ++requestGenerationRef.current;
    setIsLoading(true);
    setError(null);
    try {
      const data = await api.getSession(sessionId);
      const validatedSession = assertValidSessionPayload(data);

      if (generation !== requestGenerationRef.current) {
        return data;
      }

      setCurrentSession(validatedSession);
      activeSessionIdRef.current = validatedSession.id || validatedSession._id;
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      setPendingPromptDraft('');
      syncSessionInCatalog(validatedSession);
      if (navigate) {
        navigateTo(SCREENS.CHAT);
      }
      return data;
    } catch (err) {
      if (!handleUnauthorized(err) && generation === requestGenerationRef.current) {
        setError({
          message: err.message,
          code: err.code || 'LOAD_SESSION_FAILED',
          status: err.status || 500
        });
      }
      throw err;
    } finally {
      if (generation === requestGenerationRef.current) {
        setIsLoading(false);
      }
    }
  }, [navigateTo, syncSessionInCatalog, handleUnauthorized]);

  /**
   * Deletes a session on the backend and reconciles workspace state if it was active.
   */
  const deleteSessionById = useCallback(async (sessionId) => {
    if (!sessionId) return;
    setError(null);
    try {
      await api.deleteSession(sessionId);
      setSessions((prev) => prev.filter((s) => (s.id || s._id) !== sessionId));
      setSessionsPagination((prev) => ({
        ...prev,
        total: Math.max(0, (prev.total || 1) - 1)
      }));

      const currentId = currentSession?.id || currentSession?._id;
      if (currentId === sessionId) {
        requestGenerationRef.current += 1;
        setCurrentSession(null);
        activeSessionIdRef.current = null;
        setMessages([]);
        setIsLoading(false);
        if (currentScreen === SCREENS.CHAT) {
          setCurrentScreen(SCREENS.HOME);
        }
      }
    } catch (err) {
      if (!handleUnauthorized(err)) {
        setError({
          message: err.message,
          code: err.code || 'DELETE_SESSION_FAILED',
          status: err.status || 500
        });
      }
      throw err;
    }
  }, [currentSession, currentScreen, handleUnauthorized]);

  /**
   * Dispatches a user prompt to the backend chat completions endpoint.
   * Guarded by requestGenerationRef + sessionId matching so stale completions never leak into switched/cleared sessions.
   */
  const sendMessage = useCallback(async (text) => {
    if (!text || typeof text !== 'string' || !text.trim()) {
      return null;
    }

    const trimmedText = text.trim();
    setError(null);

    let chatPayload;
    try {
      chatPayload = prepareChatPayload(currentSession, trimmedText);
    } catch (validationErr) {
      setError({
        message: validationErr.message,
        code: validationErr.code || 'VALIDATION_ERROR',
        status: validationErr.status || 400
      });
      return null;
    }

    const generation = ++requestGenerationRef.current;
    const dispatchedSessionId = chatPayload.sessionId;

    const optimisticUserMessage = {
      id: `temp-${Date.now()}`,
      sessionId: dispatchedSessionId,
      content: chatPayload.content,
      role: 'user',
      timestamp: new Date().toISOString(),
      isError: false
    };

    setMessages((prev) => [...prev, optimisticUserMessage]);
    setIsLoading(true);

    try {
      const assistantMessage = await api.sendChatMessage(dispatchedSessionId, chatPayload.content);
      if (
        generation === requestGenerationRef.current &&
        activeSessionIdRef.current === dispatchedSessionId
      ) {
        setMessages((prev) => [...prev, assistantMessage]);
      }
      return assistantMessage;
    } catch (err) {
      if (handleUnauthorized(err)) {
        return null;
      }
      if (
        generation === requestGenerationRef.current &&
        activeSessionIdRef.current === dispatchedSessionId
      ) {
        const errorBubble = {
          id: `err-${Date.now()}`,
          sessionId: dispatchedSessionId,
          content: err.message || 'Failed to generate analysis response.',
          failedPrompt: chatPayload.content,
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
      }
      return null;
    } finally {
      if (generation === requestGenerationRef.current) {
        setIsLoading(false);
      }
    }
  }, [currentSession, handleUnauthorized]);

  /**
   * Clears the active conversation history on the backend and in local state.
   */
  const clearHistory = useCallback(async () => {
    const sessionId = currentSession?.id || currentSession?._id;
    requestGenerationRef.current += 1;
    if (!sessionId) {
      setMessages([]);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      await api.clearSessionMessages(sessionId);
      if (activeSessionIdRef.current === sessionId) {
        setMessages([]);
      }
    } catch (err) {
      if (!handleUnauthorized(err)) {
        setError({
          message: err.message,
          code: err.code || 'CLEAR_HISTORY_FAILED',
          status: err.status || 500
        });
      }
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [currentSession, handleUnauthorized]);

  /**
   * Updates session configuration (provider, model, agentName) backed by PATCH /api/sessions/:id.
   */
  const configureSession = useCallback(async (sessionId, { provider, model, agentName }) => {
    setError(null);
    try {
      const targetId = sessionId || currentSession?.id || currentSession?._id;
      if (!targetId) {
        throw new Error('No active session to configure.');
      }
      const payload = {};
      if (provider !== undefined) payload.provider = provider;
      if (model !== undefined) payload.model = model;
      if (agentName !== undefined) payload.agentName = agentName;

      const updated = await api.updateSession(targetId, payload);
      const validated = assertValidSessionPayload(updated);
      if (activeSessionIdRef.current === targetId) {
        setCurrentSession(validated);
      }
      syncSessionInCatalog(validated);
      return validated;
    } catch (err) {
      if (!handleUnauthorized(err)) {
        setError({
          message: err.message,
          code: err.code || 'CONFIGURE_SESSION_FAILED',
          status: err.status || 500,
          data: err.data
        });
      }
      throw err;
    }
  }, [currentSession, syncSessionInCatalog, handleUnauthorized]);

  /**
   * Uploads and profiles a dataset file for the target session.
   */
  const uploadDataset = useCallback(async (sessionId, file) => {
    setError(null);
    const targetId = sessionId || currentSession?.id || currentSession?._id;
    if (!targetId) {
      throw new Error('No active session for dataset upload.');
    }
    try {
      const result = await api.uploadSessionDataset(targetId, file);
      const validated = assertValidSessionPayload(result);
      if (activeSessionIdRef.current === targetId) {
        setCurrentSession(validated);
      }
      syncSessionInCatalog(validated);
      return result;
    } catch (err) {
      handleUnauthorized(err);
      throw err;
    }
  }, [currentSession, syncSessionInCatalog, handleUnauthorized]);

  /**
   * Removes the attached dataset from the target session.
   */
  const removeDataset = useCallback(async (sessionId) => {
    setError(null);
    const targetId = sessionId || currentSession?.id || currentSession?._id;
    if (!targetId) {
      throw new Error('No active session to remove dataset from.');
    }
    try {
      const result = await api.deleteSessionDataset(targetId);
      const validated = assertValidSessionPayload(result);
      if (activeSessionIdRef.current === targetId) {
        setCurrentSession(validated);
      }
      syncSessionInCatalog(validated);
      return result;
    } catch (err) {
      handleUnauthorized(err);
      throw err;
    }
  }, [currentSession, syncSessionInCatalog, handleUnauthorized]);

  const value = {
    // Auth & system
    user,
    authStatus,
    systemHealth,
    login,
    register,
    logout,
    checkAuth,
    refreshHealth,
    // Session catalog
    sessions,
    sessionsPagination,
    isSessionsLoading,
    refreshSessions,
    deleteSessionById,
    // Active session & conversation
    currentSession,
    activeProvider,
    activeModel,
    isConfigured,
    isUnconfigured,
    messages,
    isLoading,
    error,
    clearError,
    pendingPromptDraft,
    setPendingPromptDraft,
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
