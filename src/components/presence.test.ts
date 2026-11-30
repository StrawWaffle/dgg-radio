import { describe, expect, it, vi } from 'vitest';
import { readShowListening, SHOW_LISTENING_KEY, writeShowListening } from './useShowListening';
import { sendPresence } from './useStationConnection';

function memory() {
  const items = new Map<string, string>();
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
}

describe('Show me as listening', () => {
  it('is on until turned off, and remembered', () => {
    const storage = memory();
    expect(readShowListening(storage)).toBe(true);
    writeShowListening(false, storage);
    expect(storage.getItem(SHOW_LISTENING_KEY)).toBe('off');
    expect(readShowListening(storage)).toBe(false);
    writeShowListening(true, storage);
    expect(readShowListening(storage)).toBe(true);
  });

  it('stays on in a browser that will not store it', () => {
    const broken = { getItem: () => { throw new Error('blocked'); } };
    expect(readShowListening(broken)).toBe(true);
  });
});

describe('presence on the socket', () => {
  const OPEN = 1;
  vi.stubGlobal('WebSocket', { OPEN });

  it('says whether this listener is listening, only on an open socket', () => {
    const open = { readyState: OPEN, send: vi.fn() };
    sendPresence(open, true);
    sendPresence(open, false);
    expect(open.send.mock.calls).toEqual([
      [JSON.stringify({ type: 'presence', listening: true })],
      [JSON.stringify({ type: 'presence', listening: false })],
    ]);

    const connecting = { readyState: 0, send: vi.fn() };
    sendPresence(connecting, true);
    sendPresence(undefined, true);
    expect(connecting.send).not.toHaveBeenCalled();
  });
});
