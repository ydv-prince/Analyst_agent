import React, { useState, useMemo, useEffect } from 'react';
import { useAgent, SCREENS } from '../context/AgentContext.jsx';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { formatTimestamp } from '../utils/datasetParser.js';
import {
  BrandLogoIcon,
  HomeIcon,
  ChatBubbleIcon,
  KeyIcon,
  PlusIcon,
  SearchIcon,
  SidebarIcon,
  MenuIcon,
  CloseIcon,
  TrashIcon,
  LogoutIcon,
  ProviderMark,
  DatabaseIcon
} from './Icons.jsx';

/**
 * Persistent application shell providing Linear/Supabase-grade desktop rail navigation,
 * live session history switching, verified BYOK counters, user profile controls,
 * and a responsive slide-over drawer on mobile & tablet viewports.
 */
export function AppShell({ children }) {
  const {
    user,
    logout,
    systemHealth,
    sessions,
    isSessionsLoading,
    currentSession,
    currentScreen,
    navigateTo,
    startNewSession,
    loadSession,
    deleteSessionById,
    keys,
    isLoading
  } = useAgent();

  const [isCollapsed, setIsCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sessionFilter, setSessionFilter] = useState('');
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const verifiedKeyCount = useMemo(() => {
    if (!Array.isArray(keys)) return 0;
    return keys.filter((k) => k.validationStatus === 'verified').length;
  }, [keys]);

  const activeSessionId = currentSession?.id || currentSession?._id || null;

  const filteredSessions = useMemo(() => {
    if (!Array.isArray(sessions)) return [];
    const q = sessionFilter.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter((s) => {
      const name = String(s.agentName || 'Analysis Session').toLowerCase();
      const prov = String(s.provider || '').toLowerCase();
      const ds = String(s.datasetMeta?.originalName || '').toLowerCase();
      return name.includes(q) || prov.includes(q) || ds.includes(q);
    });
  }, [sessions, sessionFilter]);

  useEffect(() => {
    if (!mobileMenuOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen]);

  const handleNewAnalysis = async () => {
    setMobileMenuOpen(false);
    try {
      await startNewSession({ agentName: 'Analysis Session' });
    } catch {
      // Error surfaced via AgentContext.error
    }
  };

  const handleSelectSession = async (sessionId) => {
    setMobileMenuOpen(false);
    if (sessionId === activeSessionId && currentScreen === SCREENS.CHAT) {
      return;
    }
    try {
      await loadSession(sessionId);
    } catch {
      // Error surfaced via AgentContext.error
    }
  };

  const handleNav = (screen) => {
    setMobileMenuOpen(false);
    navigateTo(screen);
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

  const userInitials = useMemo(() => {
    const label = user?.displayName || user?.email || 'AA';
    const parts = label.trim().split(/\s+/);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return label.slice(0, 2).toUpperCase();
  }, [user]);

  const isHealthy =
    !systemHealth || (systemHealth.status === 'ok' && systemHealth.database !== 'disconnected');

  const renderSidebarBody = (inMobileSheet = false) => {
    const compact = !inMobileSheet && isCollapsed;

    return (
      <div className="flex h-full flex-col bg-panel text-ink-primary select-none">
        {/* Top Brand Row */}
        <div
          className={`flex h-13 items-center border-b border-white/[0.07] ${
            compact ? 'justify-center px-2' : 'justify-between px-3.5'
          } py-3`}
        >
          {!compact && (
            <button
              type="button"
              onClick={() => handleNav(SCREENS.HOME)}
              className="flex items-center gap-2 rounded-md py-0.5 text-left focus-visible:outline-none"
            >
              <BrandLogoIcon className="h-5 w-5 flex-shrink-0 text-ink-primary" />
              <span className="text-[13px] font-semibold tracking-tight text-ink-primary">
                Analyst Agent
              </span>
            </button>
          )}

          {inMobileSheet ? (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-md p-1.5 text-ink-secondary hover:bg-white/5 hover:text-ink-primary"
              aria-label="Close navigation menu"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setIsCollapsed((c) => !c)}
              className="rounded-md p-1.5 text-ink-muted hover:bg-white/5 hover:text-ink-primary"
              title={compact ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={compact ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              <SidebarIcon className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* New Analysis CTA */}
        <div className={`p-2.5 ${compact ? 'flex justify-center' : ''}`}>
          <button
            type="button"
            onClick={handleNewAnalysis}
            disabled={isLoading}
            title="New Analysis"
            aria-label="New Analysis"
            className={`inline-flex items-center justify-center gap-2 rounded-md bg-accent font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45 ${
              compact ? 'h-9 w-9 p-0' : 'w-full px-3 py-2 text-xs'
            }`}
          >
            <PlusIcon className="h-4 w-4 flex-shrink-0" />
            {!compact && <span>New Analysis</span>}
          </button>
        </div>

        {/* Primary Workspace Navigation */}
        <nav aria-label="Primary" className="space-y-0.5 px-2.5">
          <button
            type="button"
            onClick={() => handleNav(SCREENS.HOME)}
            title="Overview"
            className={`flex w-full items-center rounded-md text-xs font-medium transition-colors ${
              compact ? 'justify-center p-2' : 'justify-between px-2.5 py-1.5'
            } ${
              currentScreen === SCREENS.HOME
                ? 'bg-elevated text-ink-primary shadow-hairline'
                : 'text-ink-secondary hover:bg-white/[0.04] hover:text-ink-primary'
            }`}
          >
            <span className="flex items-center gap-2.5">
              <HomeIcon className="h-4 w-4 flex-shrink-0" />
              {!compact && <span>Overview</span>}
            </span>
          </button>

          {currentSession && (
            <button
              type="button"
              onClick={() => handleNav(SCREENS.CHAT)}
              title="Active Session"
              className={`flex w-full items-center rounded-md text-xs font-medium transition-colors ${
                compact ? 'justify-center p-2' : 'justify-between px-2.5 py-1.5'
              } ${
                currentScreen === SCREENS.CHAT
                  ? 'bg-elevated text-ink-primary shadow-hairline'
                  : 'text-ink-secondary hover:bg-white/[0.04] hover:text-ink-primary'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <ChatBubbleIcon className="h-4 w-4 flex-shrink-0 text-accent" />
                {!compact && (
                  <span className="truncate">
                    {currentSession.agentName || 'Active Session'}
                  </span>
                )}
              </span>
              {!compact && (
                <span className="ml-2 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-accent" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => handleNav(SCREENS.SETTINGS)}
            title="API Vault & Settings"
            className={`flex w-full items-center rounded-md text-xs font-medium transition-colors ${
              compact ? 'justify-center p-2' : 'justify-between px-2.5 py-1.5'
            } ${
              currentScreen === SCREENS.SETTINGS
                ? 'bg-elevated text-ink-primary shadow-hairline'
                : 'text-ink-secondary hover:bg-white/[0.04] hover:text-ink-primary'
            }`}
          >
            <span className="flex items-center gap-2.5">
              <KeyIcon className="h-4 w-4 flex-shrink-0" />
              {!compact && <span>Vault & Settings</span>}
            </span>
            {!compact && (
              <span
                className={`tabular-nums rounded px-1.5 py-0.5 font-mono text-[10px] ${
                  verifiedKeyCount > 0
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                    : 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                }`}
              >
                {verifiedKeyCount}/4
              </span>
            )}
          </button>
        </nav>

        {/* Live Analysis Sessions Explorer */}
        {!compact ? (
          <div className="mt-4 flex min-h-0 flex-1 flex-col border-t border-white/[0.06] pt-3">
            <div className="flex items-center justify-between px-3.5 mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Sessions
              </span>
              <span className="tabular-nums font-mono text-[10px] text-ink-muted">
                {sessions.length}
              </span>
            </div>

            {sessions.length > 3 && (
              <div className="px-2.5 mb-2">
                <div className="relative">
                  <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
                  <input
                    type="search"
                    value={sessionFilter}
                    onChange={(e) => setSessionFilter(e.target.value)}
                    placeholder="Filter sessions..."
                    aria-label="Filter sessions"
                    className="w-full rounded-md border border-white/[0.08] bg-canvas py-1 pl-7 pr-2.5 text-xs text-ink-primary placeholder-ink-muted focus:border-accent"
                  />
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto px-2.5 pb-2 space-y-0.5">
              {isSessionsLoading && sessions.length === 0 ? (
                <div className="space-y-1.5 py-2 px-1">
                  <div className="h-7 rounded bg-white/[0.03] animate-pulse" />
                  <div className="h-7 rounded bg-white/[0.03] animate-pulse" />
                  <div className="h-7 rounded bg-white/[0.03] animate-pulse" />
                </div>
              ) : filteredSessions.length === 0 ? (
                <div className="px-2 py-6 text-center text-xs text-ink-muted">
                  {sessionFilter ? 'No matching sessions' : 'No sessions yet'}
                </div>
              ) : (
                filteredSessions.map((sess) => {
                  const id = sess.id || sess._id;
                  const isActive = id === activeSessionId && currentScreen === SCREENS.CHAT;
                  return (
                    <div
                      key={id}
                      className={`group flex items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors ${
                        isActive
                          ? 'bg-elevated text-ink-primary shadow-hairline'
                          : 'text-ink-secondary hover:bg-white/[0.04] hover:text-ink-primary'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectSession(id)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none"
                      >
                        {sess.provider ? (
                          <ProviderMark provider={sess.provider} className="h-3.5 w-3.5 flex-shrink-0" />
                        ) : (
                          <span className="h-2 w-2 flex-shrink-0 rounded-full bg-white/20" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium">
                            {sess.agentName || 'Analysis Session'}
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] text-ink-muted">
                            <span className="tabular-nums">{formatTimestamp(sess.createdAt)}</span>
                            {sess.datasetMeta && (
                              <span className="inline-flex items-center gap-0.5 text-sky-400/90">
                                <DatabaseIcon className="h-2.5 w-2.5" />
                                <span className="uppercase font-mono">
                                  {sess.datasetMeta.format}
                                </span>
                              </span>
                            )}
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteTarget({
                            id,
                            name: sess.agentName || 'Analysis Session'
                          });
                        }}
                        title="Delete session"
                        aria-label={`Delete ${sess.agentName || 'session'}`}
                        className="ml-1 rounded p-1 text-ink-muted opacity-0 transition-opacity hover:bg-red-500/10 hover:text-red-400 focus:opacity-100 group-hover:opacity-100"
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1" />
        )}

        {/* User Account & Runtime Footer */}
        <div className="border-t border-white/[0.07] p-2.5">
          {!compact && (
            <div className="mb-2 flex items-center justify-between px-1.5 text-[11px] text-ink-muted">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isHealthy ? 'bg-emerald-400' : 'bg-amber-400'
                  }`}
                />
                <span>{isHealthy ? 'System Online' : 'DB Degraded'}</span>
              </span>
              <span className="font-mono text-[10px]">BYOK v2</span>
            </div>
          )}

          <div
            className={`flex items-center rounded-md border border-white/[0.06] bg-surface/60 ${
              compact ? 'flex-col gap-2 p-1.5' : 'justify-between px-2.5 py-2'
            }`}
          >
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md bg-accent/20 border border-accent/30 font-mono text-[11px] font-semibold text-ink-primary">
                {userInitials}
              </div>
              {!compact && (
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-ink-primary">
                    {user?.displayName || 'Analyst'}
                  </div>
                  <div className="truncate text-[11px] text-ink-muted">
                    {user?.email || ''}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={logout}
              title="Sign out"
              aria-label="Sign out"
              className="rounded-md p-1.5 text-ink-muted transition-colors hover:bg-white/5 hover:text-red-400"
            >
              <LogoutIcon className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-screen w-full overflow-hidden bg-canvas text-ink-primary">
      {/* Desktop Persistent Sidebar */}
      <aside
        aria-label="Workspace navigation"
        className={`hidden lg:block flex-shrink-0 border-r border-white/[0.07] transition-[width] duration-150 ${
          isCollapsed ? 'w-[60px]' : 'w-[252px]'
        }`}
      >
        {renderSidebarBody(false)}
      </aside>

      {/* Mobile / Tablet Slide-Over Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation drawer"
        >
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 flex w-72 max-w-[85vw] flex-col border-r border-white/10 bg-panel shadow-panel">
            {renderSidebarBody(true)}
          </div>
        </div>
      )}

      {/* Main Application Viewport */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Compact Mobile Top Navigation Bar */}
        <div className="flex h-12 flex-shrink-0 items-center justify-between border-b border-white/[0.07] bg-panel px-3.5 lg:hidden">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-md p-1.5 text-ink-secondary hover:bg-white/5 hover:text-ink-primary"
              aria-label="Open navigation menu"
            >
              <MenuIcon className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 truncate">
              <BrandLogoIcon className="h-4 w-4 flex-shrink-0 text-ink-primary" />
              <span className="truncate text-xs font-semibold text-ink-primary">
                {currentScreen === SCREENS.CHAT
                  ? currentSession?.agentName || 'Analysis Session'
                  : currentScreen === SCREENS.SETTINGS
                    ? 'Vault & Settings'
                    : 'Analyst Agent'}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleNewAnalysis}
            disabled={isLoading}
            className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-45"
          >
            <PlusIcon className="h-3.5 w-3.5" />
            <span>New</span>
          </button>
        </div>

        {/* Active Page Canvas */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </div>

      {/* Delete Session Confirmation Modal */}
      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="Delete analysis session?"
        description={`This permanently removes "${deleteTarget?.name || ''}", its conversation history, and any attached dataset or chart artifacts.`}
        confirmLabel="Delete Session"
        variant="danger"
        isProcessing={isDeleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

export default AppShell;
