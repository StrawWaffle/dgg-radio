// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem, StationSnapshot } from '../shared/contracts';
import EmbedView, { playingOptions } from './EmbedView';

const state = vi.hoisted(() => ({ station: null as StationSnapshot | null }));
vi.mock('./useStationSnapshot', () => ({
  useStationSnapshot: () => ({ station: state.station, error: null }),
}));

const NOW = new Date('2026-11-27T12:00:00.000Z');

function snapshot(upvotes: number, downvotes: number): StationSnapshot {
  const current = {
    id: '11111111-1111-4111-8111-111111111111',
    media: {
      id: '22222222-2222-4222-8222-222222222222',
      provider: 'youtube',
      providerMediaId: 'abc',
      providerArtistId: 'ch',
      canonicalUrl: 'https://www.youtube.com/watch?v=abc',
      title: 'Card Track',
      artist: 'Card Artist',
      durationSeconds: 120,
      thumbnailUrl: null,
    },
    requestedBy: null,
    status: 'playing',
    requestedAt: NOW.toISOString(),
    // Thirty seconds in.
    startedAt: new Date(NOW.getTime() - 30_000).toISOString(),
    upvotes,
    downvotes,
    myVote: 0,
  } as unknown as QueueItem;
  return { current, serverTime: NOW.toISOString() } as unknown as StationSnapshot;
}

const fill = () => document.querySelector<HTMLElement>('.embed-progress-fill');
const scale = () => Number(/scaleX\(([\d.]+)\)/.exec(fill()?.style.transform ?? '')?.[1]);

beforeEach(() => {
  // The scrolling title measures itself; jsdom has nothing to measure with.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  window.history.replaceState(null, '', '/embed/playing');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the now-playing card', () => {
  it('fills the progress bar from the same elapsed time the clock shows', () => {
    state.station = snapshot(0, 0);
    render(<EmbedView apiUrl="https://api.test" mode="playing" />);
    expect(screen.getByText('0:30 / 2:00')).toBeDefined();
    expect(scale()).toBeCloseTo(30 / 120, 3);

    act(() => vi.advanceTimersByTime(6_000));
    expect(screen.getByText('0:36 / 2:00')).toBeDefined();
    expect(scale()).toBeCloseTo(36 / 120, 2);
  });

  it('colours the votes and flashes a count that goes up', () => {
    state.station = snapshot(4, 2);
    const { rerender } = render(<EmbedView apiUrl="https://api.test" mode="playing" />);
    const up = () => document.querySelector('.embed-vote-up')!;
    expect(up().textContent).toBe('▲ 4');
    expect(up().classList.contains('embed-vote-pulse')).toBe(false);

    state.station = snapshot(5, 2);
    rerender(<EmbedView apiUrl="https://api.test" mode="playing" />);
    expect(up().textContent).toBe('▲ 5');
    expect(up().classList.contains('embed-vote-pulse')).toBe(true);
    expect(document.querySelector('.embed-vote-down')!.classList.contains('embed-vote-pulse')).toBe(false);
  });

  it('hides the progress bar for ?progress=0', () => {
    window.history.replaceState(null, '', '/embed/playing?progress=0');
    state.station = snapshot(0, 0);
    render(<EmbedView apiUrl="https://api.test" mode="playing" />);
    expect(fill()).toBeNull();
  });

  it('reads the text size from ?meta', () => {
    expect(playingOptions('').metaScale).toBe(1);
    expect(playingOptions('?meta=large').metaScale).toBe(1.25);
    expect(playingOptions('?meta=small').metaScale).toBe(0.8);
    expect(playingOptions('?meta=1.6').metaScale).toBe(1.6);
    expect(playingOptions('?meta=9').metaScale).toBe(2);
    expect(playingOptions('?meta=huge').metaScale).toBe(1);
    expect(playingOptions('?progress=0').progress).toBe(false);
  });
});
