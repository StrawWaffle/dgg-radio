// Who is listening: signed-in people playing a station who let it show. The
// names live with their sockets in the API process (server/connections.ts),
// never in the database or the logs.

/** The most names the public listeners list carries. */
export const MAX_LISTENER_NAMES = 500;

/**
 * Who is with a station, each person once:
 * - `site`: everyone with the station page or a listen embed open (one each,
 *   however many tabs), signed in or not, playing or not;
 * - `nicks`: those of them signed in, playing and shown as listening, by name;
 * - `watching`: chatters watching the stream the station follows on
 *   destiny.gg, by name, without anyone in `nicks` (they are marked once);
 * - `stream`: how many of `watching` aren't on the site at all (`onSite`, the
 *   signed-in names with a page open), so nobody counts twice.
 * `count` is `site` and `stream` together. A signed-out visitor who also
 * watches the stream can't be matched, and counts twice.
 */
export function listenersView(audience: {
  site: number;
  onSite: readonly string[];
  nicks: readonly string[];
  watchers: readonly string[];
}) {
  const { site, nicks } = audience;
  const listening = new Set(nicks.map((nick) => nick.toLowerCase()));
  const signedIn = new Set(audience.onSite.map((nick) => nick.toLowerCase()));
  const watching = [...new Set(audience.watchers)]
    .filter((nick) => !listening.has(nick.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }) || a.localeCompare(b))
    .slice(0, MAX_LISTENER_NAMES);
  const stream = watching.filter((nick) => !signedIn.has(nick.toLowerCase())).length;
  return {
    count: site + stream,
    site,
    stream,
    nicks: [...nicks],
    watching,
    // Lines between the parts, so moving from one to another moves the tag.
    tag: listenersTag([String(site), '', ...nicks, '', ...watching]),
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
