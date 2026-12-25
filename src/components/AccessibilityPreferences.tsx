import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { parseAccessibilityPreferences, type AccessibilityPreferences } from '../core/accessibilityPreferences';

type AccessibilityContextValue = AccessibilityPreferences & {
  setHighContrast: (enabled: boolean) => void;
  setReduceMotion: (enabled: boolean) => void;
  resetPreferences: () => void;
};

const STORAGE_KEY = 'rea.accessibility.v1';
const AccessibilityContext = createContext<AccessibilityContextValue | undefined>(undefined);

function readPreferences(): AccessibilityPreferences {
  try {
    return parseAccessibilityPreferences(localStorage.getItem(STORAGE_KEY));
  } catch {
    return parseAccessibilityPreferences(null);
  }
}

export function AccessibilityProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<AccessibilityPreferences>(readPreferences);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('high-contrast', preferences.highContrast);
    root.classList.toggle('reduce-motion', preferences.reduceMotion);
    try {
      if (preferences.highContrast || preferences.reduceMotion) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Preferences still apply for this session if storage is unavailable.
    }
    return () => {
      root.classList.remove('high-contrast', 'reduce-motion');
    };
  }, [preferences]);

  return (
    <AccessibilityContext.Provider value={{
      ...preferences,
      resetPreferences: () => setPreferences(parseAccessibilityPreferences(null)),
      setHighContrast: (highContrast) => setPreferences((current) => ({ ...current, highContrast })),
      setReduceMotion: (reduceMotion) => setPreferences((current) => ({ ...current, reduceMotion })),
    }}>
      {children}
    </AccessibilityContext.Provider>
  );
}

export function useAccessibility() {
  const context = useContext(AccessibilityContext);
  if (!context) throw new Error('useAccessibility requires AccessibilityProvider');
  return context;
}
