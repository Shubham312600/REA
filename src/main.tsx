import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { AppStateProvider } from './state/AppStateContext';
import App from './App';
import { AccessibilityProvider } from './components/AccessibilityPreferences';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AccessibilityProvider>
      <AppStateProvider>
        <App />
      </AppStateProvider>
    </AccessibilityProvider>
  </StrictMode>,
);
