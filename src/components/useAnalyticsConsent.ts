import { useCallback, useEffect, useRef, useState } from 'react';
import {
  forgetPostHogStorage,
  readAnalyticsConsent,
  startClientAnalytics,
  stopClientAnalytics,
  writeAnalyticsConsent,
  type AnalyticsConsent,
} from '../client/analytics';

export interface AnalyticsConsentState {
  /** False when the build has no PostHog key: no question, no setting. */
  available: boolean;
  consent: AnalyticsConsent;
  /** Unknown until mounted, as the server render has no storage to ask. */
  read: boolean;
  choose: (consent: 'yes' | 'no') => void;
}

/**
 * The listener's answer to "share usage stats?", and the analytics that follow
 * from it: started on yes, stopped and wiped on no.
 */
export function useAnalyticsConsent(key: string | undefined, host: string | undefined): AnalyticsConsentState {
  const available = Boolean(key);
  const [consent, setConsent] = useState<AnalyticsConsent>(null);
  const [read, setRead] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    const stored = readAnalyticsConsent();
    setConsent(stored);
    setRead(true);
    // Left over from before the site asked, or from a key that is gone now.
    if (stored !== 'yes' || !key) forgetPostHogStorage();
  }, [key]);

  useEffect(() => {
    if (!key) return;
    if (consent === 'yes') {
      startClientAnalytics(key, host);
      started.current = true;
    } else if (started.current) {
      stopClientAnalytics();
      started.current = false;
    }
  }, [consent, host, key]);

  const choose = useCallback((next: 'yes' | 'no') => {
    writeAnalyticsConsent(next);
    if (next === 'no') forgetPostHogStorage();
    setConsent(next);
  }, []);

  return { available, consent, read, choose };
}
