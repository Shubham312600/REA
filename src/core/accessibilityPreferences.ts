export type AccessibilityPreferences = {
  highContrast: boolean;
  reduceMotion: boolean;
};

export function parseAccessibilityPreferences(raw: string | null): AccessibilityPreferences {
  try {
    const value = JSON.parse(raw ?? '{}');
    return { highContrast: value?.highContrast === true, reduceMotion: value?.reduceMotion === true };
  } catch {
    return { highContrast: false, reduceMotion: false };
  }
}
