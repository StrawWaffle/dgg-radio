// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANALYTICS_CONSENT_KEY,
  browserRefusesTracking,
  captureClientEvent,
  forgetPostHogStorage,
  identifyClientUser,
  readAnalyticsConsent,
} from '../client/analytics';
import { AnalyticsPrompt, AnalyticsSetting } from './AnalyticsConsent';
import { useAnalyticsConsent } from './useAnalyticsConsent';

const posthog = vi.hoisted(() => ({
  init: vi.fn(),
  identify: vi.fn(),
  capture: vi.fn(),
  captureException: vi.fn(),
  reset: vi.fn(),
  opt_out_capturing: vi.fn(),
  opt_in_capturing: vi.fn(),
  stopSessionRecording: vi.fn(),
  set_config: vi.fn(),
}));
const imported = vi.hoisted(() => ({ count: 0 }));
vi.mock('posthog-js', () => {
  imported.count += 1;
  return { default: posthog };
});

function Harness({ apiKey }: { apiKey?: string }) {
  const state = useAnalyticsConsent(apiKey, undefined);
  return (
    <>
      <AnalyticsSetting state={state} />
      <AnalyticsPrompt state={state} />
    </>
  );
}

function setSignals(signals: { doNotTrack?: string | null; globalPrivacyControl?: boolean }) {
  Object.defineProperty(navigator, 'doNotTrack', { value: signals.doNotTrack ?? null, configurable: true });
  Object.defineProperty(navigator, 'globalPrivacyControl', {
    value: signals.globalPrivacyControl ?? false,
    configurable: true,
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setSignals({});
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('the usage-stats choice', () => {
  it('reads yes, no, unasked, and refused when the browser says not to track', () => {
    expect(readAnalyticsConsent(localStorage, false)).toBeNull();
    localStorage.setItem(ANALYTICS_CONSENT_KEY, 'yes');
    expect(readAnalyticsConsent(localStorage, false)).toBe('yes');
    localStorage.setItem(ANALYTICS_CONSENT_KEY, 'no');
    expect(readAnalyticsConsent(localStorage, false)).toBe('no');
    localStorage.setItem(ANALYTICS_CONSENT_KEY, 'yes');
    expect(readAnalyticsConsent(localStorage, true)).toBe('refused');
  });

  it('counts Do Not Track and Global Privacy Control as no', () => {
    expect(browserRefusesTracking({}, {})).toBe(false);
    expect(browserRefusesTracking({ doNotTrack: '1' }, {})).toBe(true);
    expect(browserRefusesTracking({ doNotTrack: '0' }, {})).toBe(false);
    expect(browserRefusesTracking({ globalPrivacyControl: true }, {})).toBe(true);
    expect(browserRefusesTracking({}, { doNotTrack: '1' })).toBe(true);
  });

  it("removes PostHog's keys and cookies and leaves the site's own", () => {
    localStorage.setItem('ph_phc_x_posthog', '{}');
    localStorage.setItem('__ph_opt_in_out_phc_x', '1');
    localStorage.setItem('dgg-radio:show-listening', 'on');
    sessionStorage.setItem('ph_phc_x_window_id', 'w');
    document.cookie = 'ph_phc_x_posthog=abc; path=/';
    forgetPostHogStorage();
    expect(Object.keys(localStorage)).toEqual(['dgg-radio:show-listening']);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).not.toContain('ph_');
  });

  it('asks nothing when the build has no PostHog key', async () => {
    render(<Harness />);
    await act(async () => undefined);
    expect(screen.queryByText('Share usage stats to help fix bugs?')).toBeNull();
    expect(screen.queryByLabelText(/Share usage stats/)).toBeNull();
  });

  it('asks nothing and loads nothing when the browser sends Global Privacy Control', async () => {
    setSignals({ globalPrivacyControl: true });
    render(<Harness apiKey="phc_test" />);
    await waitFor(() => expect((screen.getByLabelText(/Share usage stats/) as HTMLInputElement).disabled).toBe(true));
    expect(screen.queryByText('Share usage stats to help fix bugs?')).toBeNull();
    expect(posthog.init).not.toHaveBeenCalled();
  });

  it('loads nothing until yes, then starts, and on no stops and forgets', async () => {
    const before = imported.count;
    render(<Harness apiKey="phc_test" />);
    await screen.findByText('Share usage stats to help fix bugs?');
    identifyClientUser('33333333-3333-4333-8333-333333333333', { role: 'listener', team: null });
    captureClientEvent('dropped');
    expect(imported.count).toBe(before);
    expect(posthog.init).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    expect(localStorage.getItem(ANALYTICS_CONSENT_KEY)).toBe('yes');
    await waitFor(() => expect(posthog.init).toHaveBeenCalledWith('phc_test', expect.objectContaining({ persistence: 'localStorage' })));
    // Signed in before saying yes: still identified once it loads.
    expect(posthog.identify).toHaveBeenCalledWith('33333333-3333-4333-8333-333333333333', { role: 'listener', team: null });
    expect(posthog.capture).not.toHaveBeenCalledWith('dropped', expect.anything());
    expect(screen.queryByText('Share usage stats to help fix bugs?')).toBeNull();
    expect((screen.getByLabelText(/Share usage stats/) as HTMLInputElement).checked).toBe(true);

    localStorage.setItem('ph_phc_test_posthog', '{}');
    fireEvent.click(screen.getByLabelText(/Share usage stats/));
    expect(localStorage.getItem(ANALYTICS_CONSENT_KEY)).toBe('no');
    expect(posthog.opt_out_capturing).toHaveBeenCalled();
    expect(posthog.reset).toHaveBeenCalled();
    expect(localStorage.getItem('ph_phc_test_posthog')).toBeNull();

    captureClientEvent('after-no');
    expect(posthog.capture).not.toHaveBeenCalledWith('after-no', expect.anything());

    // And yes again on the same page resumes the loaded client.
    fireEvent.click(screen.getByLabelText(/Share usage stats/));
    expect(posthog.opt_in_capturing).toHaveBeenCalledWith({ captureEventName: false });
    expect(posthog.init).toHaveBeenCalledTimes(1);
  });

  it('remembers no and does not ask again', async () => {
    const { unmount } = render(<Harness apiKey="phc_test" />);
    fireEvent.click(await screen.findByRole('button', { name: 'No' }));
    expect(localStorage.getItem(ANALYTICS_CONSENT_KEY)).toBe('no');
    unmount();
    render(<Harness apiKey="phc_test" />);
    await waitFor(() => expect((screen.getByLabelText(/Share usage stats/) as HTMLInputElement).checked).toBe(false));
    expect(screen.queryByText('Share usage stats to help fix bugs?')).toBeNull();
  });
});
