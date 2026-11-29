// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { QueueItem } from '../shared/contracts';
import { endScreensHidden } from './EmbedView';
import MediaPlayer, { END_SCREEN_SECONDS } from './MediaPlayer';

const track = (secondsIn: number, id = '11111111-1111-4111-8111-111111111111') =>
  ({
    id,
    media: {
      id: '22222222-2222-4222-8222-222222222222',
      provider: 'youtube',
      providerMediaId: 'dQw4w9WgXcQ',
      providerArtistId: 'ch',
      canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      title: 'Never Gonna Give You Up',
      artist: 'Rick Astley',
      durationSeconds: 213,
      thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    },
    requestedBy: null,
    status: 'playing',
    requestedAt: new Date().toISOString(),
    startedAt: new Date(Date.now() - secondsIn * 1_000).toISOString(),
    upvotes: 0,
    downvotes: 0,
    myVote: 0,
  }) as unknown as QueueItem;

const stored = () => JSON.parse(window.localStorage.getItem('dgg-radio.player') ?? 'null');
const slider = () => screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement;

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('muting the player', () => {
  it('mutes and comes back to the volume it had, and remembers it', () => {
    render(<MediaPlayer current={null} serverTime={null} />);
    fireEvent.change(slider(), { target: { value: '35' } });

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(slider().value).toBe('0');
    expect(stored()).toMatchObject({ volume: 35, muted: true });

    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(slider().value).toBe('35');
    expect(stored()).toMatchObject({ volume: 35, muted: false });
  });

  it('counts a slider at zero as muted, and unmutes it to something audible', () => {
    render(<MediaPlayer current={null} serverTime={null} />);
    fireEvent.change(slider(), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(Number(slider().value)).toBeGreaterThan(0);
  });

  it('starts muted when it was left muted', () => {
    window.localStorage.setItem('dgg-radio.player', JSON.stringify({ listening: false, volume: 60, muted: true }));
    render(<MediaPlayer current={null} serverTime={null} />);
    expect(slider().value).toBe('0');
    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(slider().value).toBe('60');
  });

  it('works in the compact bar too', () => {
    render(<MediaPlayer current={null} serverTime={null} compact />);
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(slider().value).toBe('0');
  });

  it('leaves the volume and mute alone while a preview silences it', () => {
    const { rerender } = render(<MediaPlayer current={null} serverTime={null} />);
    fireEvent.change(slider(), { target: { value: '40' } });
    rerender(<MediaPlayer current={null} serverTime={null} silenced />);
    expect(slider().value).toBe('40');
    expect(screen.getByRole('button', { name: 'Mute' })).toBeDefined();
    expect(stored()).toMatchObject({ volume: 40, muted: false });
  });
});

describe('the overlay player near the end of a YouTube track', () => {
  const stage = () => document.querySelector('.embed-media-stage')!;

  it(`covers the video with its artwork for the last ${END_SCREEN_SECONDS} seconds, where end screens show`, () => {
    render(<MediaPlayer current={track(213 - END_SCREEN_SECONDS + 2)} serverTime={null} embedded captions={false} hideEndScreens />);
    expect(stage().classList.contains('embed-media-ending')).toBe(true);
  });

  it('leaves the video alone before then, or when the URL asks to see end screens', () => {
    render(<MediaPlayer current={track(120)} serverTime={null} embedded captions={false} hideEndScreens />);
    expect(stage().classList.contains('embed-media-ending')).toBe(false);
    cleanup();
    render(<MediaPlayer current={track(210)} serverTime={null} embedded captions={false} hideEndScreens={false} />);
    expect(stage().classList.contains('embed-media-ending')).toBe(false);
  });

  it('covers end screens only when the URL opts in with ?endcover=on', () => {
    expect(endScreensHidden('')).toBe(false);
    expect(endScreensHidden('?captions=on')).toBe(false);
    expect(endScreensHidden('?endcover=on')).toBe(true);
  });
});

/**
 * Stands in for the IFrame API's player, down to the quirk that matters here:
 * unMute() at volume 0 brings the volume back up to 5, so only mute() is silent.
 */
class FakeYouTubePlayer {
  static created: FakeYouTubePlayer[] = [];
  volume = 100;
  muted = false;
  constructor(
    _element: HTMLElement,
    options: { events: { onReady: (event: { target: FakeYouTubePlayer }) => void } },
  ) {
    FakeYouTubePlayer.created.push(this);
    window.setTimeout(() => options.events.onReady({ target: this }), 0);
  }
  /** What the listener hears, 0 to 100. */
  get audible() {
    return this.muted ? 0 : this.volume;
  }
  setVolume(volume: number) {
    this.volume = volume;
  }
  mute() {
    this.muted = true;
  }
  unMute() {
    this.muted = false;
    if (this.volume === 0) this.volume = 5;
  }
  getIframe() {
    return document.createElement('iframe');
  }
  seekTo() {}
  playVideo() {}
  pauseVideo() {}
  getCurrentTime() {
    return 0;
  }
  destroy() {}
}

describe('listening while muted', () => {
  const latest = () => FakeYouTubePlayer.created.at(-1)!;

  beforeEach(() => {
    FakeYouTubePlayer.created = [];
    window.YT = { Player: FakeYouTubePlayer as never };
  });
  afterEach(() => {
    delete window.YT;
  });

  it('stays silent from the first track to the next, and unmutes to the chosen volume', async () => {
    window.localStorage.setItem('dgg-radio.player', JSON.stringify({ listening: false, volume: 60, muted: true }));
    const { rerender } = render(<MediaPlayer current={track(10)} serverTime={null} />);
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created).toHaveLength(1));
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 10)));
    expect(latest().muted).toBe(true);
    expect(latest().audible).toBe(0);

    rerender(<MediaPlayer current={track(0, '33333333-3333-4333-8333-333333333333')} serverTime={null} />);
    await waitFor(() => expect(FakeYouTubePlayer.created).toHaveLength(2));
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 10)));
    expect(latest().audible).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(latest().audible).toBe(60);
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(latest().audible).toBe(0);
  });

  it('is silent in an embed told to play at volume 0', async () => {
    const { rerender } = render(<MediaPlayer current={track(10)} serverTime={null} embedded volume={0} />);
    await waitFor(() => expect(FakeYouTubePlayer.created).toHaveLength(1));
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 10)));
    expect(latest().audible).toBe(0);
    rerender(<MediaPlayer current={track(10)} serverTime={null} embedded volume={45} />);
    expect(latest().audible).toBe(45);
  });
});

describe('the wheel over the volume slider', () => {
  it('moves the volume ten at a time and keeps the page from scrolling', () => {
    render(<MediaPlayer current={null} serverTime={null} />);
    fireEvent.change(slider(), { target: { value: '35' } });

    // fireEvent answers false when the listener cancelled the event.
    expect(fireEvent.wheel(slider(), { deltaY: -100 })).toBe(false);
    expect(slider().value).toBe('45');
    fireEvent.wheel(slider(), { deltaY: 100 });
    fireEvent.wheel(slider(), { deltaY: 100 });
    expect(slider().value).toBe('25');
    expect(stored()).toMatchObject({ volume: 25, muted: false });
  });

  it('stops at either end, and turning it up unmutes from silence', () => {
    render(<MediaPlayer current={null} serverTime={null} />);
    fireEvent.change(slider(), { target: { value: '95' } });
    fireEvent.wheel(slider(), { deltaY: -100 });
    fireEvent.wheel(slider(), { deltaY: -100 });
    expect(slider().value).toBe('100');

    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    fireEvent.wheel(slider(), { deltaY: -100 });
    expect(slider().value).toBe('10');
    expect(screen.getByRole('button', { name: 'Mute' })).toBeDefined();
  });

  it('adds a trackpad’s small movements up to one step', () => {
    render(<MediaPlayer current={null} serverTime={null} />);
    fireEvent.change(slider(), { target: { value: '50' } });
    for (let event = 0; event < 3; event += 1) fireEvent.wheel(slider(), { deltaY: -10 });
    expect(slider().value).toBe('50');
    fireEvent.wheel(slider(), { deltaY: -10 });
    expect(slider().value).toBe('60');
  });
});

describe('snoozing the track playing', () => {
  const sameSongNextPlay = '44444444-4444-4444-8444-444444444444';

  beforeEach(() => {
    FakeYouTubePlayer.created = [];
    window.YT = { Player: FakeYouTubePlayer as never };
    window.sessionStorage.clear();
  });
  afterEach(() => {
    delete window.YT;
  });

  it('closes the player until the next item, even when that item is the same song', async () => {
    const { rerender } = render(<MediaPlayer current={track(10)} serverTime={null} />);
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created).toHaveLength(1));
    const embed = document.querySelector('.player-embed')!;

    fireEvent.click(screen.getByRole('button', { name: 'Snooze this track' }));
    expect(embed.childElementCount).toBe(0);
    expect(screen.getByRole('status').textContent).toContain('Snoozed');
    expect(screen.getByRole('button', { name: 'Play this track after all' }).getAttribute('aria-pressed')).toBe('true');
    // Listening is still the listener's choice, so it stays remembered.
    expect(stored()).toMatchObject({ listening: true });

    // The same video queued again is a new queue item, and plays.
    rerender(<MediaPlayer current={track(0, sameSongNextPlay)} serverTime={null} />);
    await waitFor(() => expect(FakeYouTubePlayer.created).toHaveLength(2));
    expect(screen.queryByText(/Snoozed/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Snooze this track' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('can be undone, and outlives a reload of the same track', async () => {
    window.localStorage.setItem('dgg-radio.player', JSON.stringify({ listening: false, volume: 60, muted: false }));
    render(<MediaPlayer current={track(10)} serverTime={null} />);
    fireEvent.click(screen.getByText('Start listening'));
    fireEvent.click(screen.getByRole('button', { name: 'Snooze this track' }));
    expect(window.sessionStorage.getItem('dgg-radio.snoozed')).toBe('11111111-1111-4111-8111-111111111111');

    cleanup();
    FakeYouTubePlayer.created = [];
    render(<MediaPlayer current={track(12)} serverTime={null} />);
    expect(await screen.findByText(/Snoozed/)).toBeDefined();
    expect(FakeYouTubePlayer.created).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Play this one after all' }));
    expect(window.sessionStorage.getItem('dgg-radio.snoozed')).toBeNull();
    expect(screen.queryByText(/Snoozed/)).toBeNull();
    await waitFor(() => expect(FakeYouTubePlayer.created).toHaveLength(1));
  });

  it('ends when the listener stops and starts listening again', async () => {
    render(<MediaPlayer current={track(10)} serverTime={null} />);
    fireEvent.click(screen.getByText('Start listening'));
    fireEvent.click(screen.getByRole('button', { name: 'Snooze this track' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stop listening' }));
    fireEvent.click(screen.getByText('Start listening'));
    expect(screen.queryByText(/Snoozed/)).toBeNull();
    await waitFor(() => expect(FakeYouTubePlayer.created).toHaveLength(1));
  });
});
