/**
 * Chatting in destiny.gg as activity, for stations that count it
 * (`station_settings.count_chat_activity`, off by default).
 *
 * Only for people holding a seat in such a station: the stream watch hands
 * their lowercase usernames over on each refresh, and the chat follower tells
 * this module the nick of every public message. What is kept is one time per
 * seat holder, the last public message they sent, in this process's memory.
 * No message text, nobody else, nothing written to the database or the logs,
 * and it is gone on a restart or once they no longer hold such a seat.
 */
const lastMessageAt = new Map<string, number>();
let counted = new Set<string>();

/** Whose public messages count from now on (lowercase usernames). Forgets everyone else. */
export function setChatActivityNicks(nicks: Iterable<string>): void {
  counted = new Set(nicks);
  for (const nick of lastMessageAt.keys()) {
    if (!counted.has(nick)) lastMessageAt.delete(nick);
  }
}

/** A public chat message from this nick, now. Ignored unless they hold a seat where chat counts. */
export function noteChatMessage(nick: string, at: number = Date.now()): void {
  const key = nick.toLowerCase();
  if (counted.has(key)) lastMessageAt.set(key, at);
}

/** When this username last said something in public chat, as far as this process saw, or null. */
export function lastChatMessageAt(username: string): Date | null {
  const at = lastMessageAt.get(username.toLowerCase());
  return at === undefined ? null : new Date(at);
}

/** Whether anyone's chat counts right now, which is a reason to hold the chat socket. */
export function chatActivityWanted(): boolean {
  return counted.size > 0;
}
