import { useId } from 'react';
import type { AnalyticsConsentState } from './useAnalyticsConsent';
import './AnalyticsConsent.css';

const PRIVACY_HREF = '/privacy/#dgg-radio';

/**
 * Asked once, in a corner over the page so nothing moves: yes and no look the
 * same, and not answering means no.
 */
export function AnalyticsPrompt({ state }: { state: AnalyticsConsentState }) {
  const titleId = useId();
  if (!state.available || !state.read || state.consent !== null) return null;
  return (
    <section className="analytics-prompt" aria-labelledby={titleId}>
      <p id={titleId} className="analytics-prompt-question">Share usage stats to help fix bugs?</p>
      <p>
        They record which features you use and any errors, with a replay of the page when something breaks, tied to
        a random ID, not your name. You can change this at the bottom of the Listen page.{' '}
        <a href={PRIVACY_HREF}>Privacy</a>
      </p>
      <div className="analytics-prompt-answers">
        <button type="button" onClick={() => state.choose('yes')}>Yes</button>
        <button type="button" onClick={() => state.choose('no')}>No</button>
      </div>
    </section>
  );
}

/** The same choice later, beside the station page's other settings. */
export function AnalyticsSetting({ state }: { state: AnalyticsConsentState }) {
  if (!state.available || !state.read) return null;
  const refused = state.consent === 'refused';
  return (
    <label className="station-show-listening">
      <input
        type="checkbox"
        checked={state.consent === 'yes'}
        disabled={refused}
        onChange={(event) => state.choose(event.target.checked ? 'yes' : 'no')}
      />
      Share usage stats
      <span>
        {refused
          ? 'Off: your browser asks sites not to track you (Do Not Track or Global Privacy Control).'
          : 'Which features you use and any errors, with a replay of the page when something breaks, tied to a random ID and sent to PostHog in the EU. Turning it off deletes what PostHog stored in this browser.'}{' '}
        <a href={PRIVACY_HREF}>Privacy</a>
      </span>
    </label>
  );
}
