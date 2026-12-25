import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { GlobalErrorBoundary } from './components/GlobalErrorBoundary';
import { AppStateProvider } from './state/AppStateContext';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <GlobalErrorBoundary>
      <AppStateProvider>
        <App />
      </AppStateProvider>
    </GlobalErrorBoundary>
  </StrictMode>,
);
