import type { PostHog } from 'posthog-js';

type AnalyticsProperties = Record<string, boolean | number | string | null | undefined>;

/**
 * PostHog loads after the page has: it is most of the app's script, and none of
 * it is needed to draw the page or start the music. Until it is there, calls
 * wait in `pending` and are made in order once it is.
 */
let started = false;
let client: PostHog | null = null;
let pending: Array<(posthog: PostHog) => void> = [];

function withClient(call: (posthog: PostHog) => void): void {
  if (!started) return;
  if (client) call(client);
  else pending.push(call);
}

export function initClientAnalytics(key: string | undefined, host: string | undefined): boolean {
  if (started || !key) return started;
  started = true;
  const load = () => {
    void import('posthog-js').then(({ default: posthog }) => {
      posthog.init(key, {
        ...(host ? { api_host: host } : {}),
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
      const calls = pending;
      pending = [];
      for (const call of calls) call(posthog);
    });
  };
  if (document.readyState === 'complete') load();
  else window.addEventListener('load', load, { once: true });
  return true;
}

export function identifyClientUser(
  id: string,
  properties: { role: string; team: string | null },
): void {
  withClient((posthog) => posthog.identify(id, properties));
}

export function resetClientUser(): void {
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
