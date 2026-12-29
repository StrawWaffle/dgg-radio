// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { curvedVolume } from '../client/volumeCurve';
import type { QueueItem } from '../shared/contracts';
import { endScreensHidden } from './EmbedView';
import type { PlayerReport } from './listenEmbedProtocol';
import MediaPlayer, { END_SCREEN_SECONDS, type PlayerControl } from './MediaPlayer';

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

describe('the playing track', () => {
  it.each([false, true])('links to where it lives (compact: %s)', (compact) => {
    render(<MediaPlayer current={track(10)} serverTime={null} compact={compact} />);
    const link = screen.getByRole('link', { name: 'Never Gonna Give You Up' });
    expect(link.getAttribute('href')).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.title).toBe('Open on YouTube');
  });

  it('has no link when nothing is playing', () => {
    render(<MediaPlayer current={null} serverTime={null} />);
    expect(screen.getByText('Nothing playing')).toBeDefined();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('muting the player', () => {
  it('shows the slider as a percentage while it moves', () => {
    render(<MediaPlayer current={null} serverTime={null} />);
    const bubble = () => screen.getByText(/%$/, { selector: '.volume-bubble' });
    expect(bubble().hidden).toBe(true);
    fireEvent.input(slider(), { target: { value: '42' } });
    expect(bubble().hidden).toBe(false);
    expect(bubble().textContent).toBe('42%');
  });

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
  /** The videos handed to this player, in order. */
  loaded: string[] = [];
  playing = false;
  /** Whether it was ever heard: playing while not muted. */
  heard = false;
  events: Record<string, ((event: { target: FakeYouTubePlayer; data?: number }) => void) | undefined>;
  constructor(
    _element: HTMLElement,
    options: { events: Record<string, ((event: { target: FakeYouTubePlayer; data?: number }) => void) | undefined> },
  ) {
    FakeYouTubePlayer.created.push(this);
    this.events = options.events;
    window.setTimeout(() => options.events.onReady?.({ target: this }), 0);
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
  loadVideoById({ videoId }: { videoId: string }) {
    this.loaded.push(videoId);
    this.playing = true;
    if (this.audible > 0) this.heard = true;
    // The video starts a moment later, as a real one does.
    window.setTimeout(() => this.events.onStateChange?.({ target: this, data: 1 }), 0);
  }
  playVideo() {
    this.playing = true;
  }
  pauseVideo() {
    this.playing = false;
  }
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
    await waitFor(() => expect(latest().loaded).toHaveLength(2));
    expect(latest().audible).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Unmute' }));
    expect(latest().audible).toBe(curvedVolume(60));
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(latest().audible).toBe(0);
  });

  it('hands YouTube the slider on the loudness curve, and shows and keeps the slider as it is', async () => {
    window.localStorage.setItem('dgg-radio.player', JSON.stringify({ listening: false, volume: 50, muted: false }));
    render(<MediaPlayer current={track(10)} serverTime={null} />);
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(latest().loaded).toHaveLength(1));
    // Half way on the slider is 12 dB down.
    expect(latest().audible).toBe(25);
    expect(slider().value).toBe('50');
    fireEvent.change(slider(), { target: { value: '100' } });
    expect(latest().audible).toBe(100);
    expect(stored().volume).toBe(100);
  });

  it('switches to a straight volume from the button beside the slider, and remembers it', async () => {
    window.localStorage.setItem('dgg-radio.player', JSON.stringify({ listening: false, volume: 50, muted: false }));
    render(<MediaPlayer current={track(10)} serverTime={null} />);
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(latest().loaded).toHaveLength(1));
    const curve = () => screen.getByRole('button', { name: 'Volume follows loudness' });
    expect(curve().getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(curve());
    expect(curve().getAttribute('aria-pressed')).toBe('false');
    expect(latest().audible).toBe(50);
    expect(window.localStorage.getItem('dgg-radio:volume-curve')).toBe('off');
    cleanup();

    window.localStorage.setItem('dgg-radio.player', JSON.stringify({ listening: false, volume: 50, muted: false }));
    render(<MediaPlayer current={track(10)} serverTime={null} />);
    expect(curve().getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(latest().loaded).toHaveLength(1));
    expect(latest().audible).toBe(50);
    fireEvent.click(curve());
    expect(latest().audible).toBe(25);
  });

  it('is silent in an embed told to play at volume 0', async () => {
    const { rerender } = render(<MediaPlayer current={track(10)} serverTime={null} embedded volume={0} />);
    await waitFor(() => expect(FakeYouTubePlayer.created).toHaveLength(1));
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 10)));
    expect(latest().audible).toBe(0);
    rerender(<MediaPlayer current={track(10)} serverTime={null} embedded volume={45} />);
    expect(latest().audible).toBe(curvedVolume(45));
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

  it('pauses the player until the next item, even when that item is the same song', async () => {
    const { rerender } = render(<MediaPlayer current={track(10)} serverTime={null} />);
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[0]?.loaded).toHaveLength(1));
    const player = FakeYouTubePlayer.created[0]!;
    const holder = document.querySelector<HTMLElement>('.player-embed > div')!;

    fireEvent.click(screen.getByRole('button', { name: 'Snooze this track' }));
    expect(player.playing).toBe(false);
    expect(holder.hidden).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('Snoozed');
    expect(screen.getByRole('button', { name: 'Play this track after all' }).getAttribute('aria-pressed')).toBe('true');
    // Listening is still the listener's choice, so it stays remembered.
    expect(stored()).toMatchObject({ listening: true });

    // The same video queued again is a new queue item, and plays, in the
    // same player: a new one would not start in a tab out of sight.
    rerender(<MediaPlayer current={track(0, sameSongNextPlay)} serverTime={null} />);
    await waitFor(() => expect(player.loaded).toHaveLength(2));
    expect(player.playing).toBe(true);
    expect(holder.hidden).toBe(false);
    expect(FakeYouTubePlayer.created).toHaveLength(1);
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

/** Stands in for the SoundCloud widget: ready once it is made, and loads that call back. */
function fakeSoundCloud() {
  const widgets: { loaded: string[]; playing: boolean }[] = [];
  const Events = { READY: 'ready', ERROR: 'error' };
  const Widget = Object.assign(
    (iframe: HTMLIFrameElement) => {
      const state = { loaded: [new URL(iframe.src).searchParams.get('url')!], playing: false };
      widgets.push(state);
      return {
        bind: (event: string, callback: () => void) => {
          if (event === Events.READY) window.setTimeout(callback, 0);
        },
        unbind: () => undefined,
        load: (url: string, options: { callback?: () => void }) => {
          state.loaded.push(url);
          window.setTimeout(() => options.callback?.(), 0);
        },
        play: () => {
          state.playing = true;
        },
        pause: () => {
          state.playing = false;
        },
        seekTo: () => undefined,
        setVolume: () => undefined,
        getPosition: (callback: (milliseconds: number) => void) => callback(0),
      };
    },
    { Events },
  );
  return { widgets, SC: { Widget } };
}

describe('moving from track to track', () => {
  const soundCloudTrack = (id: string, url: string) => {
    const item = track(0, id);
    return {
      ...item,
      media: { ...item.media, provider: 'soundcloud', providerMediaId: url, canonicalUrl: url, title: url },
    } as QueueItem;
  };
  let soundCloud: ReturnType<typeof fakeSoundCloud>;

  beforeEach(() => {
    FakeYouTubePlayer.created = [];
    window.YT = { Player: FakeYouTubePlayer as never };
    soundCloud = fakeSoundCloud();
    window.SC = soundCloud.SC as never;
  });
  afterEach(() => {
    delete window.YT;
    delete window.SC;
  });

  it('keeps one player per provider while listening, so a tab out of sight still moves on', async () => {
    const one = soundCloudTrack('55555555-5555-4555-8555-555555555555', 'https://soundcloud.com/a/one');
    const two = soundCloudTrack('66666666-6666-4666-8666-666666666666', 'https://soundcloud.com/a/two');
    const { rerender } = render(<MediaPlayer current={track(10)} serverTime={null} />);
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[0]?.loaded).toHaveLength(1));
    const youtube = FakeYouTubePlayer.created[0]!;

    rerender(<MediaPlayer current={one} serverTime={null} />);
    await waitFor(() => expect(soundCloud.widgets[0]?.playing).toBe(true));
    expect(youtube.playing).toBe(false);

    rerender(<MediaPlayer current={two} serverTime={null} />);
    await waitFor(() => expect(soundCloud.widgets[0]?.loaded).toEqual([one.media.canonicalUrl, two.media.canonicalUrl]));

    rerender(<MediaPlayer current={track(0, '77777777-7777-4777-8777-777777777777')} serverTime={null} />);
    await waitFor(() => expect(youtube.loaded).toHaveLength(2));
    expect(soundCloud.widgets[0]?.playing).toBe(false);
    expect(youtube.playing).toBe(true);

    expect(FakeYouTubePlayer.created).toHaveLength(1);
    expect(soundCloud.widgets).toHaveLength(1);
    // Only the provider playing shows.
    const holders = [...document.querySelectorAll<HTMLElement>('.player-embed > div')];
    expect(holders.map((holder) => holder.hidden)).toEqual([false, true]);
  });

  it('makes them again after the listener stops and starts', async () => {
    render(<MediaPlayer current={track(10)} serverTime={null} />);
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[0]?.loaded).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Stop listening' }));
    expect(document.querySelector('.player-embed')!.childElementCount).toBe(0);
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[1]?.loaded).toHaveLength(1));
  });
});

describe('starting to listen on SoundCloud', () => {
  const soundCloudFirst = () => {
    const item = track(10);
    return {
      ...item,
      media: { ...item.media, provider: 'soundcloud', canonicalUrl: 'https://soundcloud.com/a/one', title: 'one' },
    } as QueueItem;
  };

  beforeEach(() => {
    FakeYouTubePlayer.created = [];
    window.YT = { Player: FakeYouTubePlayer as never };
    window.SC = fakeSoundCloud().SC as never;
  });
  afterEach(() => {
    delete window.YT;
    delete window.SC;
  });

  it('warms the YouTube player up, silent and unseen, with the next YouTube track queued', async () => {
    window.localStorage.setItem('dgg-radio.player', JSON.stringify({ listening: false, volume: 60, muted: false }));
    const { rerender } = render(<MediaPlayer current={soundCloudFirst()} serverTime={null} warmUpVideoId="next-up" />);
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[0]?.loaded).toEqual(['next-up']));
    const youtube = FakeYouTubePlayer.created[0]!;
    // It played muted, then paused the moment it started.
    await waitFor(() => expect(youtube.playing).toBe(false));
    expect(youtube.heard).toBe(false);
    const holders = [...document.querySelectorAll<HTMLElement>('.player-embed > div')];
    expect(holders.map((holder) => holder.hidden)).toEqual([true, false]);
    // The listener's own volume is untouched.
    expect(slider().value).toBe('60');

    // The first YouTube track goes to that same player, at the listener's volume.
    rerender(<MediaPlayer current={track(0, '88888888-8888-4888-8888-888888888888')} serverTime={null} />);
    await waitFor(() => expect(youtube.loaded).toEqual(['next-up', 'dQw4w9WgXcQ']));
    expect(youtube.audible).toBe(curvedVolume(60));
    expect(youtube.playing).toBe(true);
    expect(holders[0]!.hidden).toBe(false);
    expect(FakeYouTubePlayer.created).toHaveLength(1);
  });

  it('falls back to a fixed video, and keeps a warm-up that fails to itself', async () => {
    // A warm-up video that will not play here, as YouTube's error 150 says.
    class Unplayable extends FakeYouTubePlayer {
      override loadVideoById({ videoId }: { videoId: string }) {
        this.loaded.push(videoId);
        window.setTimeout(() => this.events.onError?.({ target: this, data: 150 }), 0);
      }
    }
    window.YT = { Player: Unplayable as never };
    const errors: string[] = [];
    render(<MediaPlayer current={soundCloudFirst()} serverTime={null} onPlayerError={(message) => errors.push(message)} />);
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[0]?.loaded).toHaveLength(1));
    const youtube = FakeYouTubePlayer.created[0]!;
    expect(youtube.loaded[0]).toMatch(/^[\w-]{11}$/);
    await act(() => new Promise((resolve) => window.setTimeout(resolve, 10)));
    expect(errors).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('controlled from the page that opened it', () => {
  let reports: PlayerReport[];
  const control = createRef<PlayerControl>();
  const lastReport = () => reports.at(-1)!;
  const show = (visibility: 'visible' | 'hidden') =>
    Object.defineProperty(document, 'visibilityState', { value: visibility, configurable: true });
  const renderPlayer = (item = track(10)) =>
    render(<MediaPlayer current={item} serverTime={null} control={control} onReport={(report) => reports.push(report)} />);

  beforeEach(() => {
    reports = [];
    FakeYouTubePlayer.created = [];
    window.YT = { Player: FakeYouTubePlayer as never };
    window.sessionStorage.clear();
    show('visible');
  });
  afterEach(() => {
    delete window.YT;
    show('visible');
  });

  it('reports what it is doing from the start', () => {
    window.localStorage.setItem('dgg-radio.player', JSON.stringify({ listening: false, volume: 60, muted: false }));
    renderPlayer();
    expect(lastReport()).toEqual({ listening: false, snoozed: false, volume: 60, muted: false, error: null, blocked: false });
  });

  it('pauses without closing the players, and plays on in the same one, even out of sight', async () => {
    renderPlayer();
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[0]?.loaded).toHaveLength(1));
    const youtube = FakeYouTubePlayer.created[0]!;

    act(() => control.current!.pause());
    expect(youtube.playing).toBe(false);
    expect(lastReport().listening).toBe(false);
    expect(screen.getByText('Start listening')).toBeDefined();
    // A pause from the opener is a stop for the next visit.
    expect(stored()).toMatchObject({ listening: false });

    show('hidden');
    act(() => control.current!.play());
    await waitFor(() => expect(youtube.loaded).toHaveLength(2));
    expect(youtube.playing).toBe(true);
    expect(FakeYouTubePlayer.created).toHaveLength(1);
    expect(lastReport()).toMatchObject({ listening: true, error: null });
    expect(stored()).toMatchObject({ listening: true });
  });

  it('will not start a new player in a tab out of sight, and says so', () => {
    renderPlayer();
    show('hidden');
    act(() => control.current!.play());
    expect(FakeYouTubePlayer.created).toHaveLength(0);
    expect(lastReport()).toMatchObject({ listening: false, blocked: true, error: expect.stringContaining('radio tab') });

    // Pressing play on the page itself clears it.
    show('visible');
    fireEvent.click(screen.getByText('Start listening'));
    expect(lastReport()).toMatchObject({ listening: true, blocked: false, error: null });
  });

  it('starts listening in a tab in sight, and reports the browser refusing it', async () => {
    class Refused extends FakeYouTubePlayer {
      override loadVideoById({ videoId }: { videoId: string }) {
        this.loaded.push(videoId);
        window.setTimeout(() => this.events.onAutoplayBlocked?.({ target: this }), 0);
      }
    }
    window.YT = { Player: Refused as never };
    renderPlayer();
    act(() => control.current!.play());
    await waitFor(() => expect(FakeYouTubePlayer.created[0]?.loaded).toHaveLength(1));
    await waitFor(() => expect(lastReport()).toMatchObject({ listening: false, blocked: true }));
    expect(lastReport().error).toContain('didn’t let the radio start');
    expect(screen.getByText('Start listening')).toBeDefined();
  });

  it('sets the volume from 0 to 1 and unmutes', async () => {
    renderPlayer();
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[0]?.loaded).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(lastReport()).toMatchObject({ muted: true, volume: 0 });

    act(() => control.current!.setVolume(0.37));
    expect(slider().value).toBe('37');
    expect(FakeYouTubePlayer.created[0]!.audible).toBe(curvedVolume(37));
    expect(lastReport()).toMatchObject({ muted: false, volume: 37 });
  });

  it('snoozes the track and takes the snooze back', async () => {
    renderPlayer();
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[0]?.loaded).toHaveLength(1));
    const youtube = FakeYouTubePlayer.created[0]!;

    act(() => control.current!.snooze());
    expect(youtube.playing).toBe(false);
    expect(screen.getByText(/Snoozed/)).toBeDefined();
    expect(lastReport()).toMatchObject({ listening: true, snoozed: true });

    act(() => control.current!.unsnooze());
    await waitFor(() => expect(youtube.loaded).toHaveLength(2));
    expect(youtube.playing).toBe(true);
    expect(lastReport()).toMatchObject({ snoozed: false });
  });

  it('stops for real from its own button after a pause from the opener', async () => {
    renderPlayer();
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[0]?.loaded).toHaveLength(1));
    act(() => control.current!.pause());
    fireEvent.click(screen.getByText('Start listening'));
    await waitFor(() => expect(FakeYouTubePlayer.created[0]!.loaded).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Stop listening' }));
    expect(document.querySelector('.player-embed')!.childElementCount).toBe(0);
  });
});
