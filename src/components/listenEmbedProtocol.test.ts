import { describe, expect, it } from 'vitest';
import { allowedParentOrigins, readCommand, signedInActionsAllowed } from './listenEmbedProtocol';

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
