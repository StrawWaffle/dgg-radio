import type { PostHog } from 'posthog-js';

type AnalyticsProperties = Record<string, boolean | number | string | null | undefined>;

/**
 * Browser analytics run only for a listener who said yes. Until then nothing
 * of PostHog is loaded and nothing is stored; the answer itself is kept in this
 * browser under ANALYTICS_CONSENT_KEY. A browser that sends Do Not Track or
 * Global Privacy Control has already said no, and is not asked.
 */
export const ANALYTICS_CONSENT_KEY = 'dgg-radio:analytics';

/**
 * What this browser said: `yes`, `no`, `null` while it hasn't been asked, or
 * `refused` when the browser itself asks sites not to track.
 */
export type AnalyticsConsent = 'yes' | 'no' | null | 'refused';

interface PrivacySignals {
  doNotTrack?: string | null;
  globalPrivacyControl?: boolean;
}

/** Do Not Track or Global Privacy Control is on. */
export function browserRefusesTracking(
  nav: PrivacySignals | undefined = typeof navigator === 'undefined' ? undefined : (navigator as PrivacySignals),
  win: { doNotTrack?: string | null } | undefined = typeof window === 'undefined' ? undefined : (window as { doNotTrack?: string | null }),
): boolean {
  return nav?.globalPrivacyControl === true || nav?.doNotTrack === '1' || win?.doNotTrack === '1';
}

export function readAnalyticsConsent(
  storage: Pick<Storage, 'getItem'> = window.localStorage,
  refuses: boolean = browserRefusesTracking(),
): AnalyticsConsent {
  if (refuses) return 'refused';
  try {
    const value = storage.getItem(ANALYTICS_CONSENT_KEY);
    return value === 'yes' || value === 'no' ? value : null;
  } catch {
    return null;
  }
}

export function writeAnalyticsConsent(
  consent: 'yes' | 'no',
  storage: Pick<Storage, 'setItem'> = window.localStorage,
): void {
  try {
    storage.setItem(ANALYTICS_CONSENT_KEY, consent);
  } catch {
    // A browser that will not store it is asked again next visit.
  }
}

/** PostHog's own keys: its state (`ph_<token>_posthog`), its opt-in record and debug flag. */
const isPostHogKey = (key: string) => key.startsWith('ph_') || key.startsWith('__ph_');

/**
 * Removes whatever PostHog has stored in this browser: local and session
 * storage, and cookies, including ones an earlier version of the site set on
 * the parent domain before it asked first.
 */
export function forgetPostHogStorage(): void {
  for (const storage of [safeStorage('localStorage'), safeStorage('sessionStorage')]) {
    if (!storage) continue;
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key !== null && isPostHogKey(key)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  }
  if (typeof document === 'undefined') return;
  const host = location.hostname;
  const parts = host.split('.');
  // The host itself and each parent domain, as PostHog sets its cookie on the
  // widest one it may (cross_subdomain_cookie).
  const domains = [''];
  for (let index = 0; index < parts.length - 1; index += 1) domains.push(`; domain=.${parts.slice(index).join('.')}`);
  for (const cookie of document.cookie.split(';')) {
    const name = cookie.split('=')[0]!.trim();
    if (!isPostHogKey(name)) continue;
    for (const domain of domains) {
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${domain}`;
    }
  }
}

function safeStorage(name: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window[name];
  } catch {
    return null;
  }
}

/**
 * PostHog loads after the page has: it is most of the app's script, and none of
 * it is needed to draw the page or start the music. Until it is there, calls
 * wait in `pending` and are made in order once it is. While analytics are not
 * running, calls are dropped.
 */
let running = false;
let client: PostHog | null = null;
let pending: Array<(posthog: PostHog) => void> = [];
/** The signed-in listener, so a yes given after sign-in still knows who it is. */
let person: { id: string; properties: { role: string; team: string | null } } | null = null;

function withClient(call: (posthog: PostHog) => void): void {
  if (!running) return;
  if (client) call(client);
  else pending.push(call);
}

/** Starts browser analytics. Call only after the listener said yes. */
export function startClientAnalytics(key: string, host: string | undefined): void {
  if (running) return;
  running = true;
  if (client) {
    // Said no and then yes again on the same page: the loaded client resumes.
    client.set_config({ disable_persistence: false, opt_out_capturing_by_default: false, advanced_disable_flags: false });
    client.opt_in_capturing({ captureEventName: false });
    if (person) client.identify(person.id, person.properties);
    return;
  }
  const load = () => {
    void import('posthog-js').then(({ default: posthog }) => {
      if (!running) return; // withdrawn before it arrived
      posthog.init(key, {
        ...(host ? { api_host: host } : {}),
        // Local storage only: no cookie, so nothing goes with requests to the
        // site or to other strawwaffle.dev pages.
        persistence: 'localStorage',
        autocapture: false,
        // The listener pages are one app that moves between them with pushState,
        // so a page view is a change of path rather than a page load.
        capture_pageview: 'history_change',
        capture_pageleave: true,
        capture_exceptions: true,
        // No surveys are run; without this PostHog fetches their code anyway.
        disable_surveys: true,
        // Recording is on, but PostHog only keeps a session where an `$exception`
        // was captured: the recorder holds the session in memory and uploads it
        // when the trigger fires, so a visit where nothing broke is never sent and
        // the lead-up to one that did is not lost. The trigger lives in the
        // project's replay settings, not here, so this reads as "record everything"
        // on its own.
        //
        // Input values are masked by default and stay that way. Anything worth
        // knowing that a person typed is attached to the error instead, which is
        // exact rather than pixels and costs nobody else their privacy.
        person_profiles: 'identified_only',
        respect_dnt: true,
      });
      client = posthog;
      if (person) posthog.identify(person.id, person.properties);
      const calls = pending;
      pending = [];
      for (const call of calls) call(posthog);
    });
  };
  if (document.readyState === 'complete') load();
  else window.addEventListener('load', load, { once: true });
}

/**
 * Stops browser analytics and removes what PostHog stored. The loaded client
 * stays opted out with its storage off, so nothing it does later on this page
 * is sent or written back.
 */
export function stopClientAnalytics(): void {
  running = false;
  pending = [];
  if (client) {
    client.opt_out_capturing();
    client.stopSessionRecording();
    // Flags off first, or reset() asks PostHog for the new ID's flags.
    client.set_config({ disable_persistence: true, opt_out_capturing_by_default: true, advanced_disable_flags: true });
    client.reset();
  }
  forgetPostHogStorage();
}

export function identifyClientUser(
  id: string,
  properties: { role: string; team: string | null },
): void {
  person = { id, properties };
  withClient((posthog) => posthog.identify(id, properties));
}

export function resetClientUser(): void {
  person = null;
  withClient((posthog) => posthog.reset());
}

export function captureClientEvent(event: string, properties: AnalyticsProperties = {}): void {
  withClient((posthog) => posthog.capture(event, properties));
}

export function captureClientException(
  error: unknown,
  properties: AnalyticsProperties = {},
): void {
  withClient((posthog) => posthog.captureException(error, properties));
}
