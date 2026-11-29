import { DEFAULT_PRESET, PRESETS } from './presets';

export type ThemePreference = 'system' | 'light' | 'dark';
type Preferences = { theme: ThemePreference; presetId: string };
export const settingsKey = 'ba-schale-im-bmf-pve-settings';
const defaults = { version: 1, theme: 'system', presetId: DEFAULT_PRESET.id } as const;

export function parseTheme(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function parseSettings(raw: string | null) {
  try {
    const saved = JSON.parse(raw ?? 'null');
    if (saved?.version === defaults.version) {
      return {
        version: defaults.version,
        theme: parseTheme(saved.theme),
        presetId: PRESETS.find((preset) => preset.id === saved.presetId)?.id ?? defaults.presetId,
      };
    }
  } catch {
    // Malformed settings use the initial preferences.
  }
  return defaults;
}

export function updateSettings(changes: Partial<Preferences> = {}) {
  let settings = { ...defaults, ...changes };
  try {
    const raw = localStorage.getItem(settingsKey);
    settings = { ...parseSettings(raw), ...changes };
    const serialized = JSON.stringify(settings);
    if (raw !== serialized) localStorage.setItem(settingsKey, serialized);
  } catch {
    // Storage can be blocked or full; the current page can still use the selection.
  }
  return settings;
}
