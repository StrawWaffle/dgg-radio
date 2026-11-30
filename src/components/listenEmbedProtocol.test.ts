import { describe, expect, it } from 'vitest';
import type { QueueItem, StationSnapshot } from '../shared/contracts';
import {
  OPENER_ORIGINS,
  allowedParentOrigins,
  readCommand,
  checkWindowMessage,
  signedInActionsAllowed,
  windowStatus,
  type PlayerReport,
} from './listenEmbedProtocol';

const parent = {} as MessageEventSource;
const ORIGIN = 'https://play.dggtrivia.workers.dev';
const message = (data: unknown, origin = ORIGIN, source: MessageEventSource | null = parent) => ({ data, origin, source });

describe('listen embed commands', () => {
  it('accepts each command from the framing page on an allowed origin', () => {
    expect(readCommand(message({ type: 'dgg-radio:get-state', version: 1 }), parent, [ORIGIN])).toEqual({
      type: 'dgg-radio:get-state',
      version: 1,
    });
    expect(readCommand(message({ type: 'dgg-radio:set-volume', version: 1, volume: 0.3 }), parent, [ORIGIN])).toEqual({
      type: 'dgg-radio:set-volume',
      version: 1,
      volume: 0.3,
    });
    expect(readCommand(message({ type: 'dgg-radio:pause', version: 1 }), parent, [ORIGIN])?.type).toBe('dgg-radio:pause');
  });

  it('ignores other origins, other windows, other versions and bad payloads', () => {
    const pause = { type: 'dgg-radio:pause', version: 1 };
    expect(readCommand(message(pause, 'https://evil.example'), parent, [ORIGIN])).toBeNull();
    expect(readCommand(message(pause, ORIGIN, {} as MessageEventSource), parent, [ORIGIN])).toBeNull();
    expect(readCommand(message(pause), null, [ORIGIN])).toBeNull();
    expect(readCommand(message({ type: 'dgg-radio:pause', version: 2 }), parent, [ORIGIN])).toBeNull();
    expect(readCommand(message({ type: 'dgg-radio:set-volume', version: 1, volume: 3 }), parent, [ORIGIN])).toBeNull();
    expect(readCommand(message({ type: 'dgg-radio:set-volume', version: 1 }), parent, [ORIGIN])).toBeNull();
    expect(readCommand(message('dgg-radio:pause'), parent, [ORIGIN])).toBeNull();
  });

  it('trusts a local framing page only in development', () => {
    expect(allowedParentOrigins('http://localhost:5173/game', true)).toEqual([ORIGIN, 'http://localhost:5173']);
    expect(allowedParentOrigins('http://localhost:5173/game', false)).toEqual([ORIGIN]);
    expect(allowedParentOrigins('https://evil.example/', true)).toEqual([ORIGIN]);
    expect(allowedParentOrigins('', true)).toEqual([ORIGIN]);
  });

  it('allows signed-in actions only on its own or framed by allowed sites', () => {
    expect(signedInActionsAllowed(undefined, false, [ORIGIN])).toBe(true);
    expect(signedInActionsAllowed([ORIGIN], true, [ORIGIN])).toBe(true);
    expect(signedInActionsAllowed(['https://evil.example'], true, [ORIGIN])).toBe(false);
    // Allowed parent, framed in turn by another site.
    expect(signedInActionsAllowed([ORIGIN, 'https://evil.example'], true, [ORIGIN])).toBe(false);
    expect(signedInActionsAllowed(undefined, true, [ORIGIN])).toBe(false);
    expect(signedInActionsAllowed([], true, [ORIGIN])).toBe(false);
  });
});

describe('window mode commands', () => {
  const opener = {} as Window;
  const readWindowCommand = (event: Parameters<typeof checkWindowMessage>[0], from: Window | null, origins: readonly string[]) => {
    const check = checkWindowMessage(event, from, origins);
    return check && 'command' in check ? check.command : null;
  };
  const DGG = 'https://www.destiny.gg';
  const from = (data: unknown, origin = DGG, source: unknown = opener) => ({
    data,
    origin,
    source: source as MessageEventSource | null,
  });

  it('takes commands from destiny.gg and its test site only', () => {
    expect(OPENER_ORIGINS).toEqual(['https://www.destiny.gg', 'https://www.omniliberal.dev']);
  });

  it('accepts every command from the opener on an allowed origin', () => {
    for (const type of ['get-state', 'play', 'pause', 'snooze', 'unsnooze', 'skip-mine']) {
      const data = { type: `dgg-radio:${type}`, version: 1 };
      expect(readWindowCommand(from(data), opener, OPENER_ORIGINS)).toEqual(data);
      expect(readWindowCommand(from(data, 'https://www.omniliberal.dev'), opener, OPENER_ORIGINS)).toEqual(data);
    }
    expect(readWindowCommand(from({ type: 'dgg-radio:set-volume', version: 1, volume: 0 }), opener, OPENER_ORIGINS)).toEqual({
      type: 'dgg-radio:set-volume',
      version: 1,
      volume: 0,
    });
    expect(readWindowCommand(from({ type: 'dgg-radio:set-station', version: 1, slug: 'lofi-den' }), opener, OPENER_ORIGINS)).toEqual({
      type: 'dgg-radio:set-station',
      version: 1,
      slug: 'lofi-den',
    });
  });

  it('takes set-station only with a station slug', () => {
    for (const slug of [undefined, '', 'Lofi Den', '../admin', 'x', 7, 'a'.repeat(40)]) {
      expect(readWindowCommand(from({ type: 'dgg-radio:set-station', version: 1, slug }), opener, OPENER_ORIGINS)).toBeNull();
    }
    expect(readWindowCommand(from({ type: 'dgg-radio:set-station', version: 1, slug: 'main' }, 'https://evil.example'), opener, OPENER_ORIGINS)).toBeNull();
  });

  it('ignores other origins, other windows, no opener, other versions and bad payloads', () => {
    const play = { type: 'dgg-radio:play', version: 1 };
    expect(readWindowCommand(from(play, 'https://evil.example'), opener, OPENER_ORIGINS)).toBeNull();
    expect(readWindowCommand(from(play, 'https://destiny.gg'), opener, OPENER_ORIGINS)).toBeNull();
    expect(readWindowCommand(from(play, DGG, {} as MessageEventSource), opener, OPENER_ORIGINS)).toBeNull();
    expect(readWindowCommand(from(play, DGG, null), opener, OPENER_ORIGINS)).toBeNull();
    expect(readWindowCommand(from(play), null, OPENER_ORIGINS)).toBeNull();
    expect(readWindowCommand(from({ ...play, version: 2 }), opener, OPENER_ORIGINS)).toBeNull();
    expect(readWindowCommand(from({ type: 'dgg-radio:set-volume', version: 1, volume: -0.1 }), opener, OPENER_ORIGINS)).toBeNull();
    expect(readWindowCommand(from({ type: 'dgg-radio:set-volume', version: 1, volume: '0.5' }), opener, OPENER_ORIGINS)).toBeNull();
    expect(readWindowCommand(from({ type: 'dgg-radio:dance', version: 1 }), opener, OPENER_ORIGINS)).toBeNull();
    expect(readWindowCommand(from(null), opener, OPENER_ORIGINS)).toBeNull();
  });

  it("accepts a frame inside the opener's tab, as bigscreen's chat frame is", () => {
    const chatFrame = { top: opener };
    expect(readWindowCommand(from({ type: 'dgg-radio:get-state', version: 1 }, DGG, chatFrame), opener, OPENER_ORIGINS)).toEqual({
      type: 'dgg-radio:get-state',
      version: 1,
    });
    // A frame in some other tab, and one whose top can't be read, are not.
    expect(readWindowCommand(from({ type: 'dgg-radio:play', version: 1 }, DGG, { top: {} }), opener, OPENER_ORIGINS)).toBeNull();
    const unreadable = {
      get top(): never {
        throw new Error('SecurityError');
      },
    };
    expect(readWindowCommand(from({ type: 'dgg-radio:play', version: 1 }, DGG, unreadable), opener, OPENER_ORIGINS)).toBeNull();
    // The origin still has to be allowed.
    expect(
      readWindowCommand(from({ type: 'dgg-radio:play', version: 1 }, 'https://evil.example', chatFrame), opener, OPENER_ORIGINS),
    ).toBeNull();
  });

  it('says why a DGG Radio message is turned away, and ignores everything else', () => {
    const play = { type: 'dgg-radio:play', version: 1 };
    expect(checkWindowMessage(from(play), null, OPENER_ORIGINS)).toEqual({ rejected: 'no opener' });
    expect(checkWindowMessage(from(play, 'https://evil.example'), opener, OPENER_ORIGINS)).toEqual({ rejected: 'origin not allowed' });
    expect(checkWindowMessage(from(play, DGG, {}), opener, OPENER_ORIGINS)).toEqual({ rejected: 'not from the opener tab' });
    expect(checkWindowMessage(from({ ...play, version: 2 }), opener, OPENER_ORIGINS)).toEqual({
      rejected: 'unknown or malformed command',
    });
    expect(checkWindowMessage(from({ event: 'infoDelivery' }), opener, OPENER_ORIGINS)).toBeNull();
    expect(checkWindowMessage(from('{"event":"command"}'), opener, OPENER_ORIGINS)).toBeNull();
    expect(checkWindowMessage(from({ type: 'ready' }), opener, OPENER_ORIGINS)).toBeNull();
  });

  it('keeps the window commands out of frame mode', () => {
    expect(readCommand(message({ type: 'dgg-radio:play', version: 1 }), parent, [ORIGIN])).toBeNull();
    expect(readCommand(message({ type: 'dgg-radio:skip-mine', version: 1 }), parent, [ORIGIN])).toBeNull();
  });
});

describe('the state window mode reports', () => {
  const me = { id: 'me' };
  const item = (requester: string | null) =>
    ({
      id: 'q1',
      media: { title: 'Song', artist: 'Band', provider: 'soundcloud' },
      requestedBy: requester ? { id: requester } : null,
    }) as unknown as QueueItem;
  const station = (current: QueueItem | null, signedIn = true) =>
    ({ station: { slug: 'main', name: 'DGG Radio' }, current, me: signedIn ? me : null }) as unknown as StationSnapshot;
  const player = (change: Partial<PlayerReport> = {}): PlayerReport => ({
    listening: true,
    snoozed: false,
    volume: 40,
    muted: false,
    error: null,
    blocked: false,
    ...change,
  });

  it('says what plays, how loud, and whether it is yours to skip', () => {
    expect(windowStatus(station(item('me')), player())).toEqual({
      state: 'playing',
      station: { slug: 'main', name: 'DGG Radio' },
      track: { title: 'Song', artist: 'Band', provider: 'soundcloud', mine: true },
      volume: 0.4,
      muted: false,
      snoozed: false,
      canSkip: true,
      error: null,
    });
    expect(windowStatus(station(item('other')), player())).toMatchObject({ canSkip: false, track: { mine: false } });
    expect(windowStatus(station(item(null)), player())).toMatchObject({ canSkip: false });
    expect(windowStatus(station(item('me'), false), player())).toMatchObject({ canSkip: false });
  });

  it('is idle with nothing on air, paused when not listening, and playing while snoozed', () => {
    expect(windowStatus(null, player())).toMatchObject({ state: 'idle', station: null, track: null });
    expect(windowStatus(station(null), player())).toMatchObject({ state: 'idle', track: null });
    expect(windowStatus(station(item('x')), player({ listening: false }))).toMatchObject({ state: 'paused' });
    expect(windowStatus(station(item('x')), player({ snoozed: true }))).toMatchObject({ state: 'playing', snoozed: true });
  });

  it('reports a player error while listening, and a refusal to start at any time', () => {
    expect(windowStatus(station(item('x')), player({ error: 'YouTube playback failed.' }))).toMatchObject({
      state: 'error',
      error: 'YouTube playback failed.',
    });
    // An old error from before pausing is not news.
    expect(windowStatus(station(item('x')), player({ listening: false, error: 'old' }))).toMatchObject({
      state: 'paused',
      error: null,
    });
    expect(windowStatus(station(null), player({ listening: false, error: 'Refused.', blocked: true }))).toMatchObject({
      state: 'error',
      error: 'Refused.',
    });
  });
});
