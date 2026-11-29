import { useCallback, useEffect, useState } from 'react';
import { searchProviders, type SearchProvider } from '../shared/contracts';

export const REQUEST_MODES = ['link', 'search'] as const;
export type RequestMode = (typeof REQUEST_MODES)[number];

/**
 * One key for the whole site rather than one per station: how somebody likes
 * to request a track is theirs, not the station's.
 */
export const REQUEST_PREFERENCES_KEY = 'dgg-radio:request-form';

export interface RequestPreferences {
  mode: RequestMode;
  provider: SearchProvider;
}

export const REQUEST_PREFERENCE_DEFAULTS: RequestPreferences = { mode: 'link', provider: 'all' };

/** What this browser last chose, each value on its own: one no longer offered falls back to its default. */
export function readRequestPreferences(): RequestPreferences {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(REQUEST_PREFERENCES_KEY) ?? 'null');
    if (typeof parsed !== 'object' || parsed === null) return REQUEST_PREFERENCE_DEFAULTS;
    const { mode, provider } = parsed as Partial<Record<keyof RequestPreferences, unknown>>;
    return {
      mode: REQUEST_MODES.includes(mode as RequestMode) ? (mode as RequestMode) : REQUEST_PREFERENCE_DEFAULTS.mode,
      provider: searchProviders.includes(provider as SearchProvider)
        ? (provider as SearchProvider)
        : REQUEST_PREFERENCE_DEFAULTS.provider,
    };
  } catch {
    return REQUEST_PREFERENCE_DEFAULTS;
  }
}

function write(preferences: RequestPreferences): void {
  try {
    window.localStorage.setItem(REQUEST_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // A browser that will not store it starts from the defaults next time.
  }
}

/**
 * The request form's two choices, Paste a link or Search, and which provider
 * a search asks, kept across a reload. Read after mount, so the prerendered
 * page and the first render agree.
 */
export function useRequestPreferences() {
  const [preferences, setPreferences] = useState<RequestPreferences>(REQUEST_PREFERENCE_DEFAULTS);
  useEffect(() => setPreferences(readRequestPreferences()), []);

  const update = useCallback((change: Partial<RequestPreferences>) => {
    setPreferences((current) => {
      const next = { ...current, ...change };
      write(next);
      return next;
    });
  }, []);

  return {
    mode: preferences.mode,
    setMode: useCallback((mode: RequestMode) => update({ mode }), [update]),
    provider: preferences.provider,
    setProvider: useCallback((provider: SearchProvider) => update({ provider }), [update]),
  };
}
