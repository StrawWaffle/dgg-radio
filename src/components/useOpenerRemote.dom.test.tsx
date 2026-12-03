// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPENER_CONTACT_MS, type WindowStatus } from './listenEmbedProtocol';
import { HELLO_AGAIN_MS, useOpenerRemote } from './useOpenerRemote';

const DGG = 'https://www.destiny.gg';
const TEST_SITE = 'https://www.omniliberal.dev';

const opener = { postMessage: vi.fn(), closed: false };
const status = (change: Partial<WindowStatus> = {}): WindowStatus => ({
  state: 'playing',
  station: { slug: 'main', name: 'DGG Radio' },
  track: { title: 'Song', artist: 'Band', provider: 'youtube', mine: false },
  volume: 0.5,
  muted: false,
  snoozed: false,
  canSkip: false,
  error: null,
  ...change,
});
const send = (data: unknown, origin = DGG, source: unknown = opener) =>
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, origin, source: source as Window }));
  });
const posted = (type: string) => opener.postMessage.mock.calls.filter(([message]) => message.type === type);

type Options = Parameters<typeof useOpenerRemote>[0];
let onCommand: ReturnType<typeof vi.fn<Options['onCommand']>>;
let onSkipMine: ReturnType<typeof vi.fn<Options['onSkipMine']>>;
function mount(initial = status(), trackId: string | null = 'q1') {
  return renderHook(
    ({ current, track }: { current: WindowStatus; track: string | null }) =>
      useOpenerRemote({ status: current, trackId: track, onCommand, onSkipMine }),
    { initialProps: { current: initial, track: trackId } },
  );
}

let notes: string[];
beforeEach(() => {
  notes = [];
  vi.spyOn(console, 'info').mockImplementation((text: string) => void notes.push(text));
  vi.useFakeTimers();
  opener.postMessage.mockClear();
  opener.closed = false;
  onCommand = vi.fn<Options['onCommand']>();
  onSkipMine = vi.fn<Options['onSkipMine']>(async () => null);
  Object.defineProperty(window, 'opener', { value: opener, configurable: true, writable: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(window, 'opener', { value: null, configurable: true, writable: true });
});

describe('the station page controlled by the window that opened it', () => {
  it("says hello and its state to destiny.gg, the test site and the site's own player card when it loads, and hello on each new track", () => {
    const { rerender } = mount();
    expect(opener.postMessage).toHaveBeenCalledWith({ type: 'dgg-radio:hello', version: 1 }, DGG);
    expect(opener.postMessage).toHaveBeenCalledWith({ type: 'dgg-radio:hello', version: 1 }, TEST_SITE);
    expect(opener.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'dgg-radio:state', version: 1, state: 'playing', volume: 0.5 }),
      DGG,
    );
    const targets = new Set(opener.postMessage.mock.calls.map(([, origin]) => origin));
    expect(targets).toEqual(new Set([DGG, TEST_SITE, window.location.origin]));

    opener.postMessage.mockClear();
    rerender({ current: status(), track: 'q1' });
    expect(opener.postMessage).not.toHaveBeenCalled();

    rerender({ current: status({ track: { title: 'Next', artist: 'B', provider: 'soundcloud', mine: true } }), track: 'q2' });
    expect(posted('dgg-radio:hello')).toHaveLength(3); // one to each origin it may be on
    expect(posted('dgg-radio:state').at(-1)![0]).toMatchObject({ track: { title: 'Next', mine: true } });
  });

  it('posts its state on every change, and only then', () => {
    const { rerender } = mount();
    opener.postMessage.mockClear();
    rerender({ current: status(), track: 'q1' });
    expect(posted('dgg-radio:state')).toHaveLength(0);
    rerender({ current: status({ volume: 0.2 }), track: 'q1' });
    rerender({ current: status({ volume: 0.2, snoozed: true }), track: 'q1' });
    rerender({ current: status({ volume: 0.2, snoozed: true, state: 'paused' }), track: 'q1' });
    const toDgg = posted('dgg-radio:state').filter(([, origin]) => origin === DGG);
    expect(toDgg.map(([message]) => [message.volume, message.snoozed, message.state])).toEqual([
      [0.2, false, 'playing'],
      [0.2, true, 'playing'],
      [0.2, true, 'paused'],
    ]);
  });

  it('hands every command but get-state and skip-mine to the page', () => {
    mount();
    send({ type: 'dgg-radio:play', version: 1 });
    send({ type: 'dgg-radio:pause', version: 1 });
    send({ type: 'dgg-radio:set-volume', version: 1, volume: 0.25 });
    send({ type: 'dgg-radio:snooze', version: 1 });
    send({ type: 'dgg-radio:unsnooze', version: 1 }, TEST_SITE);
    expect(onCommand.mock.calls.map(([command]) => command)).toEqual([
      { type: 'dgg-radio:play', version: 1 },
      { type: 'dgg-radio:pause', version: 1 },
      { type: 'dgg-radio:set-volume', version: 1, volume: 0.25 },
      { type: 'dgg-radio:snooze', version: 1 },
      { type: 'dgg-radio:unsnooze', version: 1 },
    ]);
  });

  it('answers get-state at once, to the origin that asked', () => {
    mount();
    opener.postMessage.mockClear();
    send({ type: 'dgg-radio:get-state', version: 1 }, TEST_SITE);
    expect(opener.postMessage).toHaveBeenCalledTimes(1);
    expect(opener.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'dgg-radio:state', state: 'playing' }), TEST_SITE);
  });

  it('skips the listener’s own song and says how it went', async () => {
    mount();
    send({ type: 'dgg-radio:skip-mine', version: 1 });
    await act(async () => {});
    expect(onSkipMine).toHaveBeenCalledTimes(1);
    expect(posted('dgg-radio:skip-result').at(-1)).toEqual([
      { type: 'dgg-radio:skip-result', version: 1, ok: true, error: null },
      DGG,
    ]);

    onSkipMine.mockResolvedValueOnce('Only your own request can be skipped.');
    send({ type: 'dgg-radio:skip-mine', version: 1 });
    await act(async () => {});
    expect(posted('dgg-radio:skip-result').at(-1)![0]).toMatchObject({ ok: false, error: 'Only your own request can be skipped.' });
  });

  it('ignores other sites, other windows, other versions, and everything without an opener', () => {
    const { result } = mount();
    opener.postMessage.mockClear();
    send({ type: 'dgg-radio:pause', version: 1 }, 'https://evil.example');
    send({ type: 'dgg-radio:pause', version: 1 }, 'https://strawwaffle.dev');
    send({ type: 'dgg-radio:pause', version: 1 }, DGG, { postMessage: vi.fn() });
    send({ type: 'dgg-radio:pause', version: 2 });
    send({ type: 'dgg-radio:get-state', version: 1 }, DGG, window);
    expect(onCommand).not.toHaveBeenCalled();
    expect(opener.postMessage).not.toHaveBeenCalled();
    expect(result.current.connected).toBe(false);

    Object.defineProperty(window, 'opener', { value: null, configurable: true, writable: true });
    send({ type: 'dgg-radio:pause', version: 1 });
    expect(onCommand).not.toHaveBeenCalled();
    expect(result.current.connected).toBe(false);
  });

  it('counts as connected for a minute after the last word from the opener', () => {
    const { result } = mount();
    expect(result.current.connected).toBe(false);

    send({ type: 'dgg-radio:get-state', version: 1 });
    expect(result.current.connected).toBe(true);

    act(() => vi.advanceTimersByTime(OPENER_CONTACT_MS - 10_000));
    expect(result.current.connected).toBe(true);
    // Any command keeps it alive.
    send({ type: 'dgg-radio:set-volume', version: 1, volume: 0.4 });
    act(() => vi.advanceTimersByTime(OPENER_CONTACT_MS - 10_000));
    expect(result.current.connected).toBe(true);
    act(() => vi.advanceTimersByTime(15_000));
    expect(result.current.connected).toBe(false);

    // A rejected message does not bring it back.
    send({ type: 'dgg-radio:get-state', version: 1 }, 'https://evil.example');
    expect(result.current.connected).toBe(false);
  });

  it('stops counting as connected when the opener closes', () => {
    const { result } = mount();
    send({ type: 'dgg-radio:get-state', version: 1 });
    expect(result.current.connected).toBe(true);
    opener.closed = true;
    act(() => vi.advanceTimersByTime(5_000));
    expect(result.current.connected).toBe(false);

    // A closed opener gets no more messages, and its commands no longer count.
    opener.postMessage.mockClear();
    send({ type: 'dgg-radio:play', version: 1 });
    expect(onCommand).not.toHaveBeenCalled();
    expect(opener.postMessage).not.toHaveBeenCalled();
  });

  it('greets the opener again every 30 seconds while it is there', () => {
    mount();
    const hellos = () => posted('dgg-radio:hello').filter(([, origin]) => origin === DGG).length;
    expect(hellos()).toBe(1);
    act(() => vi.advanceTimersByTime(HELLO_AGAIN_MS - 5_000));
    expect(hellos()).toBe(1);
    act(() => vi.advanceTimersByTime(5_000));
    expect(hellos()).toBe(2);
    act(() => vi.advanceTimersByTime(HELLO_AGAIN_MS));
    expect(hellos()).toBe(3);

    // An opener that answers is greeted all the same: it may be a new page.
    send({ type: 'dgg-radio:get-state', version: 1 });
    act(() => vi.advanceTimersByTime(HELLO_AGAIN_MS));
    expect(hellos()).toBe(4);

    opener.closed = true;
    act(() => vi.advanceTimersByTime(HELLO_AGAIN_MS * 3));
    expect(hellos()).toBe(4);
  });

  it("takes commands from a frame in the opener's tab and answers the opener, as on bigscreen", async () => {
    const { result } = mount();
    const chatFrame = { top: opener, postMessage: vi.fn() };
    opener.postMessage.mockClear();
    send({ type: 'dgg-radio:get-state', version: 1 }, DGG, chatFrame);
    expect(opener.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'dgg-radio:state' }), DGG);
    expect(chatFrame.postMessage).not.toHaveBeenCalled();
    expect(result.current.connected).toBe(true);

    send({ type: 'dgg-radio:pause', version: 1 }, DGG, chatFrame);
    expect(onCommand).toHaveBeenCalledWith({ type: 'dgg-radio:pause', version: 1 });

    send({ type: 'dgg-radio:skip-mine', version: 1 }, DGG, chatFrame);
    await act(async () => {});
    expect(posted('dgg-radio:skip-result').at(-1)).toEqual([
      { type: 'dgg-radio:skip-result', version: 1, ok: true, error: null },
      DGG,
    ]);
  });

  it('writes what it does to the console: start, hellos, accepted and rejected commands, types and origins only', () => {
    mount();
    expect(notes).toEqual(['[dgg-radio remote] window mode started; opener present: yes', '[dgg-radio remote] hello sent (load)']);
    notes.length = 0;
    send({ type: 'dgg-radio:get-state', version: 1 });
    send({ type: 'dgg-radio:pause', version: 1 }, 'https://evil.example');
    send({ type: 'dgg-radio:pause', version: 1 }, DGG, {});
    send({ type: 'dgg-radio:dance', version: 1, secret: 'x' });
    send({ event: 'infoDelivery', info: {} }, 'https://www.youtube.com');
    expect(notes).toEqual([
      '[dgg-radio remote] accepted dgg-radio:get-state from https://www.destiny.gg',
      '[dgg-radio remote] connected',
      '[dgg-radio remote] rejected dgg-radio:pause from https://evil.example: origin not allowed',
      '[dgg-radio remote] rejected dgg-radio:pause from https://www.destiny.gg: not from the opener tab',
      '[dgg-radio remote] rejected dgg-radio:dance from https://www.destiny.gg: unknown or malformed command',
    ]);
    notes.length = 0;
    // A dragged slider: one line a second, not ten.
    for (let step = 0; step < 10; step++) {
      send({ type: 'dgg-radio:set-volume', version: 1, volume: step / 10 });
      act(() => vi.advanceTimersByTime(80));
    }
    expect(notes.filter((line) => line.includes('set-volume'))).toHaveLength(1);
    notes.length = 0;
    act(() => vi.advanceTimersByTime(HELLO_AGAIN_MS));
    expect(notes).toContain('[dgg-radio remote] hello sent (repeat)');
  });

  it('says so when there is no opener, and sends no hellos', () => {
    Object.defineProperty(window, 'opener', { value: null, configurable: true, writable: true });
    mount();
    expect(notes).toEqual(['[dgg-radio remote] window mode started; opener present: no']);
    send({ type: 'dgg-radio:play', version: 1 });
    expect(notes.at(-1)).toBe('[dgg-radio remote] rejected dgg-radio:play from https://www.destiny.gg: no opener');
  });

  it('looks again when the tab comes back into sight', () => {
    const { result } = mount();
    send({ type: 'dgg-radio:get-state', version: 1 });
    opener.closed = true;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.connected).toBe(false);
  });
});
