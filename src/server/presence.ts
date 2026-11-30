// Who is listening: signed-in people playing a station who let it show. The
// names live with their sockets in the API process (server/connections.ts),
// never in the database or the logs.

/** The most names the public listeners list carries. */
export const MAX_LISTENER_NAMES = 500;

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
