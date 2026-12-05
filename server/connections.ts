import { stationClientMessageSchema, type ConnectionKind } from '../src/shared/stationConnection';
import type { ConnectionSnapshot } from '../src/shared/contracts';
import { MAX_LISTENER_NAMES } from '../src/server/presence';

export interface ConnectionMetadata {
  kind: ConnectionKind;
  /** The station this socket is watching. */
  stationId: string;
  userId: string | null;
  username: string | null;
  visitorId: string | null;
}

/**
 * The connections of people listening: the station page, and the listen embed
 * on another site. The OBS embeds are a streamer's scene, not an audience.
 */
const LISTENER_KINDS: readonly ConnectionKind[] = ['station', 'embed-listen'];

/** The most a socket may send in one message; presence is a few dozen bytes. */
const MAX_CLIENT_MESSAGE = 256;

/**
 * How long an app's "listening" lasts unless it says it again. The Glorp app
 * repeats it every 60 s while it plays.
 */
export const APP_PRESENCE_MS = 90_000;

/** Someone listening in an app, which has no socket (POST /api/stations/:slug/presence). */
interface AppListener {
  stationId: string;
  userId: string;
  username: string;
  /** Epoch ms after which they no longer count. */
  until: number;
}

export class ConnectionRegistry<Client> {
  private readonly connections = new Map<
    Client,
    ConnectionMetadata & {
      connectedAt: Date;
      /**
       * Playing (or snoozed) and willing to be shown as listening, as the
       * station page last said. Kept here, in memory, and nowhere else: it
       * goes with the socket.
       */
      listening: boolean;
      /** Answered the last heartbeat (or connected since). */
      alive: boolean;
    }
  >();

  /**
   * People listening in an app, by station and person. In memory only, like
   * the sockets' presence. They count exactly as a station page that is
   * playing and shows it: in the station's audience, by name, and in its
   * signed-in listeners; one person in a tab and the app counts once.
   */
  private readonly appListeners = new Map<string, AppListener>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  /**
   * An app says this person is listening to a station (for APP_PRESENCE_MS)
   * or has stopped. Says whether who is with the station changed.
   */
  setAppPresence(stationId: string, user: { id: string; username: string }, listening: boolean): boolean {
    const before = this.audienceKey(stationId);
    const key = `${stationId}/${user.id}`;
    if (listening) {
      this.appListeners.set(key, {
        stationId,
        userId: user.id,
        username: user.username,
        until: this.now().getTime() + APP_PRESENCE_MS,
      });
    } else {
      this.appListeners.delete(key);
    }
    return this.audienceKey(stationId) !== before;
  }

  /** Forgets apps that stopped saying so; the stations they were on. */
  expireAppPresence(): Set<string> {
    const now = this.now().getTime();
    const stations = new Set<string>();
    for (const [key, listener] of this.appListeners) {
      if (listener.until <= now) {
        this.appListeners.delete(key);
        stations.add(listener.stationId);
      }
    }
    return stations;
  }

  /** The app listeners still counting, on one station or every one. */
  private *activeAppListeners(stationId?: string): Generator<AppListener> {
    const now = this.now().getTime();
    for (const listener of this.appListeners.values()) {
      if (listener.until > now && (stationId === undefined || listener.stationId === stationId)) yield listener;
    }
  }

  /** Who is with a station, as text that changes whenever the count or the names do. */
  private audienceKey(stationId: string): string {
    return [this.listenerCount(stationId), ...this.listenerNames(stationId)].join('\n');
  }

  add(client: Client, metadata: ConnectionMetadata): void {
    this.connections.set(client, { ...metadata, connectedAt: this.now(), listening: false, alive: true });
  }

  /**
   * A message the browser sent on its socket. Only presence is understood:
   * `{ "type": "presence", "listening": boolean }`, from a station page whose
   * listener is signed in. Anything else is ignored. Says whether the station's
   * listeners list changed. Nothing about it is logged.
   */
  receive(client: Client, raw: string): boolean {
    const connection = this.connections.get(client);
    if (!connection || raw.length > MAX_CLIENT_MESSAGE) return false;
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return false;
    }
    const message = stationClientMessageSchema.safeParse(data);
    if (!message.success) return false;
    if (connection.kind !== 'station' || !connection.username) return false;
    const before = this.listenerNames(connection.stationId);
    connection.listening = message.data.listening;
    return this.listenerNames(connection.stationId).join('\n') !== before.join('\n');
  }

  /**
   * The signed-in people playing a station who let it show, by name, sorted
   * without regard to case and capped at MAX_LISTENER_NAMES. One person in two
   * tabs is listed once.
   */
  listenerNames(stationId: string): string[] {
    const names = new Map<string, string>();
    for (const connection of this.connections.values()) {
      if (connection.stationId === stationId && connection.listening && connection.userId && connection.username) {
        names.set(connection.userId, connection.username);
      }
    }
    for (const listener of this.activeAppListeners(stationId)) names.set(listener.userId, listener.username);
    return [...new Set(names.values())]
      .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }) || a.localeCompare(b))
      .slice(0, MAX_LISTENER_NAMES);
  }

  /** The socket answered a heartbeat. */
  markAlive(client: Client): void {
    const connection = this.connections.get(client);
    if (connection) connection.alive = true;
  }

  /**
   * One heartbeat: the sockets that haven't answered since the last one, to be
   * closed, and every other socket marked as waiting for an answer to the ping
   * the caller now sends. A browser answers pings by itself, even in a hidden
   * tab, so a socket that stops answering is gone (a closed laptop, a dropped
   * network) and its presence goes with it.
   */
  sweep(): Client[] {
    const silent: Client[] = [];
    for (const [client, connection] of this.connections) {
      if (connection.alive) connection.alive = false;
      else silent.push(client);
    }
    return silent;
  }

  delete(client: Client): boolean {
    return this.connections.delete(client);
  }

  clients(): IterableIterator<Client> {
    return this.connections.keys();
  }

  /** The clients of one kind, for a broadcast only they should receive. */
  *clientsOfKind(kind: ConnectionKind): Generator<Client> {
    for (const [client, connection] of this.connections) {
      if (connection.kind === kind) yield client;
    }
  }

  stationOf(client: Client): string | undefined {
    return this.connections.get(client)?.stationId;
  }

  /** Every station somebody has a socket open on. */
  stationIds(): Set<string> {
    return new Set([...this.connections.values()].map((connection) => connection.stationId));
  }

  *clientsInStation(stationId: string): Generator<Client> {
    for (const [client, connection] of this.connections) {
      if (connection.stationId === stationId) yield client;
    }
  }

  countOfKind(kind: ConnectionKind): number {
    let count = 0;
    for (const connection of this.connections.values()) {
      if (connection.kind === kind) count += 1;
    }
    return count;
  }

  /** People in one station, or across every station when none is named. */
  listenerCount(stationId?: string): number {
    const listeners = new Set<Client | string>();

    for (const [client, connection] of this.connections) {
      if (!LISTENER_KINDS.includes(connection.kind)) continue;
      if (stationId !== undefined && connection.stationId !== stationId) continue;
      if (connection.userId) {
        listeners.add(`user:${connection.userId}`);
      } else if (connection.visitorId) {
        listeners.add(`visitor:${connection.visitorId}`);
      } else {
        listeners.add(client);
      }
    }
    for (const listener of this.activeAppListeners(stationId)) listeners.add(`user:${listener.userId}`);

    return listeners.size;
  }

  /**
   * The signed-in people with this station open on a listening socket, as
   * user ids. A socket on another station doesn't count here: the DJ rotation
   * asks this about the station a seat is in.
   */
  signedInUserIds(stationId: string): Set<string> {
    const ids = new Set<string>();
    for (const connection of this.connections.values()) {
      if (connection.stationId === stationId && connection.userId && LISTENER_KINDS.includes(connection.kind)) {
        ids.add(connection.userId);
      }
    }
    for (const listener of this.activeAppListeners(stationId)) ids.add(listener.userId);
    return ids;
  }

  /** The signed-in people with this station open on a listening socket, by name. */
  signedInNames(stationId: string): string[] {
    const names = new Map<string, string>();
    for (const connection of this.connections.values()) {
      if (connection.stationId === stationId && connection.userId && connection.username && LISTENER_KINDS.includes(connection.kind)) {
        names.set(connection.userId, connection.username);
      }
    }
    for (const listener of this.activeAppListeners(stationId)) names.set(listener.userId, listener.username);
    return [...names.values()];
  }

  /** Signed-in people in one station, who are the ones a skip ratio counts, or across every station. */
  eligibleVoterCount(stationId?: string): number {
    const users = new Set<string>();

    for (const connection of this.connections.values()) {
      if (LISTENER_KINDS.includes(connection.kind) &&
        (stationId === undefined || connection.stationId === stationId) &&
        connection.userId) {
        users.add(connection.userId);
      }
    }
    for (const listener of this.activeAppListeners(stationId)) users.add(listener.userId);

    return users.size;
  }

  snapshot(): ConnectionSnapshot {
    return {
      socketCount: this.connections.size,
      listenerCount: this.listenerCount(),
      eligibleVoterCount: this.eligibleVoterCount(),
      connections: [...this.connections.values()].map((connection) => ({
        kind: connection.kind,
        username: connection.username,
        listening: connection.listening,
        connectedAt: connection.connectedAt.toISOString(),
      })),
    };
  }
}
