// Who is listening: signed-in people playing a station who let it show. The
// names live with their sockets in the API process (server/connections.ts),
// never in the database or the logs.

/** The most names the public listeners list carries. */
export const MAX_LISTENER_NAMES = 500;

/**
 * Who a station's listeners list names: `nicks` listen on the site; `watching`
 * are chatters watching the stream the station follows on destiny.gg (its
 * stream-watch channel), without anyone already in `nicks`. `count` is both.
 */
export function listenersView(nicks: readonly string[], watchers: readonly string[]) {
  const listening = new Set(nicks.map((nick) => nick.toLowerCase()));
  const watching = [...new Set(watchers)]
    .filter((nick) => !listening.has(nick.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }) || a.localeCompare(b))
    .slice(0, MAX_LISTENER_NAMES);
  return {
    count: nicks.length + watching.length,
    nicks: [...nicks],
    watching,
    // A line between the lists, so moving from one to the other moves the tag.
    tag: listenersTag([...nicks, '', ...watching]),
  };
}

/**
 * A short fingerprint of a listeners list (FNV-1a over the sorted names), so a
 * client polling the revision learns that the list changed without fetching it.
 */
export function listenersTag(nicks: readonly string[]): string {
  let hash = 0x811c9dc5;
  for (const char of nicks.join('\n')) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Who has a station open right now: the signed-in people with a listening
 * socket on it. The sockets live in the API process (server/connections.ts),
 * which installs this at start; until then, and in tests that don't set it,
 * nobody has one and only `users.last_seen_at` counts.
 */
type SocketPresence = (stationId: string) => ReadonlySet<string>;

let socketPresence: SocketPresence = () => new Set();

export function setSocketPresence(presence: SocketPresence): void {
  socketPresence = presence;
}

/** The ids of the signed-in people with this station open on a socket. */
export function usersWithSocket(stationId: string): ReadonlySet<string> {
  return socketPresence(stationId);
}
