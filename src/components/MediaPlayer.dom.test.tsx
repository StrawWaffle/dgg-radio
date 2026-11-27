// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { QueueItem } from '../shared/contracts';
import { endScreensHidden } from './EmbedView';
import MediaPlayer, { END_SCREEN_SECONDS } from './MediaPlayer';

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
  const track = (secondsIn: number) =>
    ({
      id: '11111111-1111-4111-8111-111111111111',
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
