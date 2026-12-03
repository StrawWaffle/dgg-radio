// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem, StationSnapshot } from '../shared/contracts';
import ListenEmbed from './ListenEmbed';

const state = vi.hoisted(() => ({ station: null as StationSnapshot | null, error: null as string | null }));
vi.mock('./useStationSnapshot', () => ({
  useStationSnapshot: () => ({ station: state.station, error: state.error, refresh: async () => {} }),
}));
// The provider players are MediaPlayer's own business; here only what it is given matters.
vi.mock('./MediaPlayer', () => ({
  default: ({ volume, current }: { volume?: number; current: QueueItem }) => (
    <div data-testid="player" data-volume={volume} data-track={current.media.title} />
  ),
  nextYouTubeVideoId: () => null,
}));

// The card strip is DGG Radio's player card, tested in src/card/; here only that it is given the station.
const cardProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
vi.mock('./ListenCard', () => ({
  default: (props: Record<string, unknown>) => {
    cardProps.last = props;
    return <div data-testid="card" />;
  },
}));

const ORIGIN = 'https://play.dggtrivia.workers.dev';

function snapshot(title = 'Live Track'): StationSnapshot {
  const current = {
    id: title,
    media: { provider: 'youtube', title, artist: 'Live Artist', durationSeconds: 120, thumbnailUrl: null },
    startedAt: new Date().toISOString(),
  } as unknown as QueueItem;
  return { current, serverTime: new Date().toISOString(), queue: [] } as unknown as StationSnapshot;
}

const parent = { postMessage: vi.fn() };
const player = () => screen.queryByTestId('player');
const send = (data: unknown, origin = ORIGIN) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, origin, source: parent as unknown as Window }));
  });
const lastState = () =>
  parent.postMessage.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === 'dgg-radio:state')
    .at(-1);

beforeEach(() => {
  state.station = snapshot();
  state.error = null;
  parent.postMessage.mockClear();
  Object.defineProperty(window, 'parent', { value: parent, configurable: true });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'parent', { value: window, configurable: true });
});

describe('the listen embed', () => {
  it('starts silent and joins the station on Listen live', () => {
    render(<ListenEmbed base="/dgg-radio" apiUrl="https://api.test" />);
    expect(player()).toBeNull();
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'dgg-radio:ready', version: 1 }, ORIGIN);
    expect(lastState()).toMatchObject({
      state: 'paused',
      listening: false,
      track: { title: 'Live Track', provider: 'youtube' },
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Listen live' })[0]);
    expect(player()?.dataset.volume).toBe('80');
    expect(lastState()).toMatchObject({ state: 'playing', listening: true });
  });

  it("follows the parent page's volume and pause, and answers a request for its state", () => {
    render(<ListenEmbed base="/dgg-radio" apiUrl="https://api.test" />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Listen live' })[0]);

    send({ type: 'dgg-radio:set-volume', version: 1, volume: 0.3 });
    expect(player()?.dataset.volume).toBe('30');
    expect(lastState()).toMatchObject({ volume: 0.3 });

    send({ type: 'dgg-radio:pause', version: 1 });
    expect(player()).toBeNull();

    parent.postMessage.mockClear();
    send({ type: 'dgg-radio:get-state', version: 1 });
    expect(parent.postMessage).toHaveBeenCalledTimes(1);
    expect(parent.postMessage.mock.calls[0]).toEqual([
      expect.objectContaining({ type: 'dgg-radio:state', version: 1, state: 'paused', volume: 0.3 }),
      ORIGIN,
    ]);
  });

  it('turns the volume with the wheel over its slider and tells the parent page', () => {
    render(<ListenEmbed base="/dgg-radio" apiUrl="https://api.test" />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Listen live' })[0]);
    send({ type: 'dgg-radio:set-volume', version: 1, volume: 0.3 });
    const slider = screen.getByRole('slider', { name: 'Volume' });

    expect(fireEvent.wheel(slider, { deltaY: -100 })).toBe(false);
    expect(player()?.dataset.volume).toBe('40');
    expect(lastState()).toMatchObject({ volume: 0.4 });
    fireEvent.wheel(slider, { deltaY: 100 });
    fireEvent.wheel(slider, { deltaY: 100 });
    expect(lastState()).toMatchObject({ volume: 0.2 });
  });

  it('ignores commands from other sites', () => {
    render(<ListenEmbed base="/dgg-radio" apiUrl="https://api.test" />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Listen live' })[0]);
    send({ type: 'dgg-radio:pause', version: 1 }, 'https://evil.example');
    expect(player()).not.toBeNull();
  });

  it('stays paused through a track change and plays the new one on Listen live', () => {
    const { rerender } = render(<ListenEmbed base="/dgg-radio" apiUrl="https://api.test" />);
    state.station = snapshot('Next Track');
    rerender(<ListenEmbed base="/dgg-radio" apiUrl="https://api.test" />);
    expect(player()).toBeNull();
    expect(lastState()).toMatchObject({ state: 'paused', track: { title: 'Next Track' } });

    fireEvent.click(screen.getAllByRole('button', { name: 'Listen live' })[0]);
    expect(player()?.dataset.track).toBe('Next Track');
  });

  it('says when the station cannot be reached', () => {
    state.station = null;
    state.error = 'The station API returned 503.';
    render(<ListenEmbed base="/dgg-radio" apiUrl="https://api.test" />);
    expect(screen.getByText(/reach DGG Radio/)).toBeDefined();
    expect(lastState()).toMatchObject({ state: 'offline', track: null, error: 'The station API returned 503.' });
  });

  it('puts the player card under the player, on the station and the track on air', () => {
    render(<ListenEmbed base="/dgg-radio" apiUrl="https://api.test" />);
    expect(screen.getByTestId('card')).toBeDefined();
    expect(cardProps.last).toMatchObject({ apiUrl: 'https://api.test', base: '/dgg-radio', stationSlug: 'main', trackId: 'Live Track' });
  });

  it('opens the Queue in the frame until the framing page says it shows it, then asks the page', () => {
    render(<ListenEmbed base="/dgg-radio" apiUrl="https://api.test" />);
    const openQueue = cardProps.last!.openQueue as () => boolean;
    expect(openQueue()).toBe(false);
    send({ type: 'dgg-radio:host', version: 1, queue: true }, 'https://evil.example');
    expect(openQueue()).toBe(false);

    send({ type: 'dgg-radio:host', version: 1, queue: true });
    parent.postMessage.mockClear();
    expect(openQueue()).toBe(true);
    expect(parent.postMessage).toHaveBeenCalledWith({ type: 'dgg-radio:open-queue', version: 1, station: 'main' }, ORIGIN);
  });
});
