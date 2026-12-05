import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listenersTag, MAX_LISTENER_NAMES } from '../src/server/presence';
import { APP_PRESENCE_MS, ConnectionRegistry } from './connections';

describe('ConnectionRegistry', () => {
  it('counts duplicate station tabs for one signed-in user as one listener and one eligible voter', () => {
    const registry = new ConnectionRegistry<object>();
    const firstTab = {};
    const secondTab = {};

    registry.add(firstTab, { kind: 'station', stationId: 'station-a', userId: 'user-1', username: 'one', visitorId: 'visitor-1' });
    registry.add(secondTab, { kind: 'station', stationId: 'station-a', userId: 'user-1', username: 'one', visitorId: 'visitor-1' });

    expect(registry.listenerCount()).toBe(1);
    expect(registry.eligibleVoterCount()).toBe(1);
  });

  it('removes a listener only after their final station connection closes', () => {
    const registry = new ConnectionRegistry<object>();
    const firstTab = {};
    const secondTab = {};
    const metadata = { kind: 'station' as const, stationId: 'station-a', userId: 'user-1', username: 'one', visitorId: 'visitor-1' };

    registry.add(firstTab, metadata);
    registry.add(secondTab, metadata);
    registry.delete(firstTab);
    expect(registry.listenerCount()).toBe(1);

    registry.delete(secondTab);
    expect(registry.listenerCount()).toBe(0);
    expect(registry.eligibleVoterCount()).toBe(0);
  });

  it('counts anonymous tabs with the same browser ID once', () => {
    const registry = new ConnectionRegistry<object>();

    registry.add({}, { kind: 'station', stationId: 'station-a', userId: null, username: null, visitorId: 'visitor-1' });
    registry.add({}, { kind: 'station', stationId: 'station-a', userId: null, username: null, visitorId: 'visitor-1' });

    expect(registry.listenerCount()).toBe(1);
    expect(registry.eligibleVoterCount()).toBe(0);
  });

  it('counts different signed-in users separately', () => {
    const registry = new ConnectionRegistry<object>();

    registry.add({}, { kind: 'station', stationId: 'station-a', userId: 'user-1', username: 'one', visitorId: 'visitor-1' });
    registry.add({}, { kind: 'station', stationId: 'station-a', userId: 'user-2', username: 'two', visitorId: 'visitor-2' });

    expect(registry.listenerCount()).toBe(2);
    expect(registry.eligibleVoterCount()).toBe(2);
  });

  it('excludes embed connections from listener and voter counts', () => {
    const registry = new ConnectionRegistry<object>();

    registry.add({}, { kind: 'embed-player', stationId: 'station-a', userId: null, username: null, visitorId: null });
    registry.add({}, { kind: 'embed-playing', stationId: 'station-a', userId: null, username: null, visitorId: null });
    registry.add({}, { kind: 'embed-queue', stationId: 'station-a', userId: null, username: null, visitorId: null });

    expect(registry.listenerCount()).toBe(0);
    expect(registry.eligibleVoterCount()).toBe(0);
  });

  it('counts the listen embed as a listener, and its signed-in user once with their station tab', () => {
    const registry = new ConnectionRegistry<object>();

    registry.add({}, { kind: 'station', stationId: 'station-a', userId: 'user-1', username: 'one', visitorId: 'visitor-1' });
    registry.add({}, { kind: 'embed-listen', stationId: 'station-a', userId: 'user-1', username: 'one', visitorId: null });
    registry.add({}, { kind: 'embed-listen', stationId: 'station-a', userId: 'user-2', username: 'two', visitorId: null });
    registry.add({}, { kind: 'embed-listen', stationId: 'station-a', userId: null, username: null, visitorId: null });

    expect(registry.listenerCount()).toBe(3);
    expect(registry.eligibleVoterCount('station-a')).toBe(2);
  });

  it('keeps every socket available for station-change broadcasts', () => {
    const registry = new ConnectionRegistry<object>();
    const stationTab = {};
    const embed = {};

    registry.add(stationTab, { kind: 'station', stationId: 'station-a', userId: null, username: null, visitorId: 'visitor-1' });
    registry.add(embed, { kind: 'embed-player', stationId: 'station-a', userId: null, username: null, visitorId: null });

    expect([...registry.clients()]).toEqual([stationTab, embed]);
  });

  it('returns an admin-safe snapshot with source, username, and connection time', () => {
    const connectedAt = new Date('2026-08-30T03:00:00.000Z');
    const registry = new ConnectionRegistry<object>(() => connectedAt);

    registry.add({}, {
      kind: 'station',
      stationId: 'station-a',
      userId: 'user-1',
      username: 'StrawWaffle',
      visitorId: 'visitor-1',
    });
    registry.add({}, {
      kind: 'embed-player',
      stationId: 'station-a',
      userId: null,
      username: null,
      visitorId: null,
    });

    expect(registry.snapshot()).toEqual({
      socketCount: 2,
      listenerCount: 1,
      eligibleVoterCount: 1,
      connections: [
        {
          kind: 'station',
          username: 'StrawWaffle',
          listening: false,
          connectedAt: '2026-08-30T03:00:00.000Z',
        },
        {
          kind: 'embed-player',
          username: null,
          listening: false,
          connectedAt: '2026-08-30T03:00:00.000Z',
        },
      ],
    });
  });

  it('counts each station on its own, and every station together', () => {
    const registry = new ConnectionRegistry<object>();
    const inA = {};
    const inB = {};

    registry.add(inA, { kind: 'station', stationId: 'station-a', userId: 'user-1', username: 'one', visitorId: 'v-1' });
    registry.add(inB, { kind: 'station', stationId: 'station-b', userId: 'user-2', username: 'two', visitorId: 'v-2' });
    registry.add({}, { kind: 'station', stationId: 'station-b', userId: null, username: null, visitorId: 'v-3' });

    expect(registry.listenerCount('station-a')).toBe(1);
    expect(registry.listenerCount('station-b')).toBe(2);
    expect(registry.listenerCount()).toBe(3);
    expect(registry.eligibleVoterCount('station-b')).toBe(1);
    expect([...registry.clientsInStation('station-a')]).toEqual([inA]);
    expect(registry.stationIds()).toEqual(new Set(['station-a', 'station-b']));
  });
});

describe('presence', () => {
  const tab = (stationId: string, userId: string | null, username: string | null, kind: 'station' | 'embed-listen' = 'station') => ({
    kind,
    stationId,
    userId,
    username,
    visitorId: kind === 'station' ? `visitor-${userId ?? 'anon'}` : null,
  });
  const on = JSON.stringify({ type: 'presence', listening: true });
  const off = JSON.stringify({ type: 'presence', listening: false });

  afterEach(() => vi.restoreAllMocks());

  it('says who has a station open, signed in, on that station only, whether or not they play it', () => {
    const registry = new ConnectionRegistry<object>();
    const tab = {};
    registry.add(tab, { kind: 'station', stationId: 'station-a', userId: 'user-1', username: 'one', visitorId: 'visitor-1' });
    registry.add({}, { kind: 'embed-listen', stationId: 'station-a', userId: 'user-2', username: 'two', visitorId: null });
    registry.add({}, { kind: 'station', stationId: 'station-b', userId: 'user-3', username: 'three', visitorId: 'visitor-3' });
    registry.add({}, { kind: 'station', stationId: 'station-a', userId: null, username: null, visitorId: 'visitor-4' });
    registry.add({}, { kind: 'embed-queue', stationId: 'station-a', userId: 'user-5', username: 'five', visitorId: null });

    expect([...registry.signedInUserIds('station-a')].sort()).toEqual(['user-1', 'user-2']);
    expect([...registry.signedInUserIds('station-b')]).toEqual(['user-3']);

    registry.delete(tab);
    expect([...registry.signedInUserIds('station-a')]).toEqual(['user-2']);
  });

  it('lists a signed-in listener while they say they are playing, and drops them when they stop', () => {
    const registry = new ConnectionRegistry<object>();
    const client = {};
    registry.add(client, tab('station-a', 'user-1', 'MoonPie'));
    expect(registry.listenerNames('station-a')).toEqual([]);

    expect(registry.receive(client, on)).toBe(true);
    expect(registry.listenerNames('station-a')).toEqual(['MoonPie']);
    expect(registry.listenerNames('station-b')).toEqual([]);
    expect(registry.receive(client, on)).toBe(false);

    // Paused, stopped, or "Show me as listening" turned off: the page says false.
    expect(registry.receive(client, off)).toBe(true);
    expect(registry.listenerNames('station-a')).toEqual([]);
  });

  it('forgets a listener whose socket closes', () => {
    const registry = new ConnectionRegistry<object>();
    const client = {};
    registry.add(client, tab('station-a', 'user-1', 'MoonPie'));
    registry.receive(client, on);
    registry.delete(client);
    expect(registry.listenerNames('station-a')).toEqual([]);
  });

  it('expires a socket that stops answering heartbeats, and keeps one that answers', () => {
    const registry = new ConnectionRegistry<object>();
    const quiet = {};
    const answering = {};
    registry.add(quiet, tab('station-a', 'user-1', 'MoonPie'));
    registry.add(answering, tab('station-a', 'user-2', 'Pinecone42'));
    registry.receive(quiet, on);
    registry.receive(answering, on);

    expect(registry.sweep()).toEqual([]);
    registry.markAlive(answering);
    expect(registry.sweep()).toEqual([quiet]);
    // The server terminates it; its close takes it out.
    registry.delete(quiet);
    expect(registry.listenerNames('station-a')).toEqual(['Pinecone42']);
  });

  it('lists one person in two tabs once, sorted without regard to case', () => {
    const registry = new ConnectionRegistry<object>();
    const clients = [{}, {}, {}, {}];
    registry.add(clients[0]!, tab('station-a', 'user-1', 'pinecone42'));
    registry.add(clients[1]!, tab('station-a', 'user-2', 'MoonPie'));
    registry.add(clients[2]!, tab('station-a', 'user-2', 'MoonPie'));
    registry.add(clients[3]!, tab('station-a', 'user-3', 'Acorn'));
    for (const client of clients) registry.receive(client, on);
    expect(registry.listenerNames('station-a')).toEqual(['Acorn', 'MoonPie', 'pinecone42']);
  });

  it('caps the list', () => {
    const registry = new ConnectionRegistry<object>();
    for (let i = 0; i < MAX_LISTENER_NAMES + 20; i += 1) {
      const client = {};
      registry.add(client, tab('station-a', `user-${i}`, `listener${String(i).padStart(4, '0')}`));
      registry.receive(client, on);
    }
    expect(registry.listenerNames('station-a')).toHaveLength(MAX_LISTENER_NAMES);
  });

  it('ignores signed-out listeners, embeds, other messages and anything malformed', () => {
    const registry = new ConnectionRegistry<object>();
    const anonymous = {};
    const embed = {};
    const listener = {};
    registry.add(anonymous, tab('station-a', null, null));
    registry.add(embed, tab('station-a', 'user-1', 'MoonPie', 'embed-listen'));
    registry.add(listener, tab('station-a', 'user-2', 'Pinecone42'));

    expect(registry.receive(anonymous, on)).toBe(false);
    expect(registry.receive(embed, on)).toBe(false);
    for (const raw of ['nope', '{}', JSON.stringify({ type: 'presence', listening: 'yes' }), JSON.stringify({ type: 'hello' }),
      JSON.stringify({ type: 'presence', listening: true, pad: 'x'.repeat(300) })]) {
      expect(registry.receive(listener, raw)).toBe(false);
    }
    expect(registry.receive({}, on)).toBe(false);
    expect(registry.listenerNames('station-a')).toEqual([]);
  });

  it('logs nothing, and keeps the names only in memory', () => {
    const log = vi.spyOn(console, 'log');
    const info = vi.spyOn(console, 'info');
    const error = vi.spyOn(console, 'error');
    const registry = new ConnectionRegistry<object>();
    const client = {};
    registry.add(client, tab('station-a', 'user-1', 'MoonPie'));
    registry.receive(client, on);
    registry.receive(client, 'garbage');
    registry.sweep();
    registry.sweep();
    registry.delete(client);
    expect(log).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();

    // Neither the registry nor the presence helpers can reach the database.
    for (const file of ['server/connections.ts', 'src/server/presence.ts']) {
      const source = readFileSync(file, 'utf8');
      expect(source).not.toMatch(/db\/|drizzle|getDatabase|pg['"]/);
    }
  });

  it('tags a list so that any change moves the tag', () => {
    expect(listenersTag([])).toMatch(/^[0-9a-f]{8}$/);
    expect(listenersTag(['MoonPie'])).toBe(listenersTag(['MoonPie']));
    expect(listenersTag(['MoonPie'])).not.toBe(listenersTag(['Moonpie']));
    expect(listenersTag(['MoonPie', 'Acorn'])).not.toBe(listenersTag(['MoonPie']));
  });
});

describe('presence from an app', () => {
  const moonPie = { id: 'user-1', username: 'MoonPie' };
  function clocked() {
    let now = Date.parse('2026-12-05T12:00:00.000Z');
    const registry = new ConnectionRegistry<object>(() => new Date(now));
    return { registry, tick: (ms: number) => (now += ms) };
  }

  it('counts an app listener like a playing station page, on that station only', () => {
    const { registry } = clocked();
    expect(registry.setAppPresence('station-a', moonPie, true)).toBe(true);
    expect(registry.listenerNames('station-a')).toEqual(['MoonPie']);
    expect(registry.signedInNames('station-a')).toEqual(['MoonPie']);
    expect(registry.listenerCount('station-a')).toBe(1);
    expect(registry.listenerCount()).toBe(1);
    expect([...registry.signedInUserIds('station-a')]).toEqual(['user-1']);
    expect(registry.eligibleVoterCount('station-a')).toBe(1);
    expect(registry.listenerNames('station-b')).toEqual([]);
    expect(registry.listenerCount('station-b')).toBe(0);
  });

  it('says whether anything changed: a repeat changes nothing, false takes them off at once', () => {
    const { registry } = clocked();
    expect(registry.setAppPresence('station-a', moonPie, true)).toBe(true);
    expect(registry.setAppPresence('station-a', moonPie, true)).toBe(false);
    expect(registry.setAppPresence('station-a', moonPie, false)).toBe(true);
    expect(registry.listenerNames('station-a')).toEqual([]);
    expect(registry.setAppPresence('station-a', moonPie, false)).toBe(false);
  });

  it('counts someone in a tab and the app once', () => {
    const { registry } = clocked();
    const client = {};
    registry.add(client, { kind: 'station', stationId: 'station-a', userId: 'user-1', username: 'MoonPie', visitorId: 'visitor-1' });
    registry.receive(client, JSON.stringify({ type: 'presence', listening: true }));
    expect(registry.setAppPresence('station-a', moonPie, true)).toBe(false);
    expect(registry.listenerNames('station-a')).toEqual(['MoonPie']);
    expect(registry.listenerCount('station-a')).toBe(1);
  });

  it('lasts 90 s unless said again, and is then forgotten', () => {
    const { registry, tick } = clocked();
    registry.setAppPresence('station-a', moonPie, true);
    tick(60_000);
    registry.setAppPresence('station-a', moonPie, true);
    tick(APP_PRESENCE_MS - 1);
    expect(registry.listenerNames('station-a')).toEqual(['MoonPie']);
    expect(registry.expireAppPresence()).toEqual(new Set());
    tick(1);
    expect(registry.listenerNames('station-a')).toEqual([]);
    expect(registry.listenerCount('station-a')).toBe(0);
    expect(registry.expireAppPresence()).toEqual(new Set(['station-a']));
    expect(registry.expireAppPresence()).toEqual(new Set());
  });
});
