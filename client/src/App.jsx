import React from 'react';
import { AgentProvider, useAgent, SCREENS } from './context/AgentContext.jsx';
import { AuthPage } from './components/AuthPage.jsx';
import { AppShell } from './components/AppShell.jsx';
import HomePage from './pages/HomePage.jsx';
import ChatPage from './pages/ChatPage.jsx';
import SettingsPage from './pages/SettingsPage.jsx';
import { BrandLogoIcon } from './components/Icons.jsx';

/**
 * Root Router / Switcher managing authentication gate and screen transitions.
 * Selects active screen based on AgentContext's currentScreen inside AppShell.
 */
function AppRouter() {
  const { currentScreen, authStatus } = useAgent();

  if (authStatus === 'checking') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-canvas text-ink-secondary">
        <div className="flex items-center gap-2.5 rounded-lg border border-white/[0.07] bg-panel px-4 py-3">
          <BrandLogoIcon className="h-5 w-5 animate-pulse text-accent" />
          <span className="text-xs font-medium text-ink-secondary">
            Initializing workspace...
          </span>
        </div>
      </div>
    );
  }

  if (authStatus === 'unauthenticated') {
    return <AuthPage />;
  }

  let activeView;
  switch (currentScreen) {
    case SCREENS.CHAT:
      activeView = <ChatPage />;
      break;
    case SCREENS.SETTINGS:
      activeView = <SettingsPage />;
      break;
    case SCREENS.HOME:
    default:
      activeView = <HomePage />;
      break;
  }

  return <AppShell>{activeView}</AppShell>;
}

/**
 * Main Application Component wrapping the application tree in AgentProvider.
 */
export default function App() {
  return (
    <AgentProvider>
      <AppRouter />
    </AgentProvider>
  );
}
