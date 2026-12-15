import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase, type Database } from './db/client';
import { userChatCounts, users } from './db/schema';
import { getEnv } from './env';
import type { Team } from '../shared/contracts';

/**
 * What someone is like in Destiny chat lately, counted by the StrawWaffle chat
 * archive (dgg-archive). A word counts once per message, as a whole word in any
 * case: YEE is yee, pepeJAM is not pepe. A failure here is soft: the stored
 * counts are left alone rather than cleared.
 */

/**
 * The archive answers all time and the last 24 and 12 months. Teams follow the
 * last 12 months, so years-old habits don't outweigh how someone chats now.
 * That is also the span polecat.me counted, so teams match what people saw there.
 */
const WINDOW = '12m';
/** A clear majority, rather than a bare one, decides a side. */
const MAJORITY = 0.75;

/** Counted for the team split. */
const TEAM_TERMS = ['yee', 'pepe'] as const;

/**
 * The dancing and music emotes in public/emotes, which is where their images
 * live. The server image does not carry public/, and the emote manifest beside
 * them is the whole destiny.gg catalogue rather than this subset, so the list
 * has to be written out here. Adding an emote to the interface means adding it
 * to this list as well.
 *
 * NODDERS, NOPERS, Skip, SURPRISE, YEE and TeddYEE are deliberately absent:
 * they are reactions rather than dancing, and YEE would double-count the team
 * term above.
 */
export const DANCING_EMOTES = [
  'AlienPls',
  'CamOnIngerland',
  'Dancer',
  'GatoPls',
  'Listening',
  'RainbowPls',
  'RaveDoge',
  'YAM',
  'catJAM',
  'pepeJAM',
] as const;

const COUNTED_TERMS = [...TEAM_TERMS, ...DANCING_EMOTES];

const countsSchema = z.object({
  windows: z.object({ [WINDOW]: z.record(z.string(), z.number().int().nonnegative()) }),
});

export class ChatLookupError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 502,
  ) {
    super(message);
    this.name = 'ChatLookupError';
  }
}

/**
 * Someone who has said neither word has no side. Everyone else is placed by
 * whichever word they use at least three times out of four.
 */
export function teamFromCounts(yee: number, pepe: number): Team {
  const total = yee + pepe;
  if (total === 0) return null;
  if (yee / total >= MAJORITY) return 'yee';
  if (pepe / total >= MAJORITY) return 'pepe';
  return null;
}

/** Ties break on the listed order, so the same counts always give the same emote. */
export function topEmoteFromCounts(counts: Record<string, number>): string | null {
  let best: string | null = null;
  for (const emote of DANCING_EMOTES) {
    if ((counts[emote] ?? 0) > (best === null ? 0 : counts[best] ?? 0)) best = emote;
  }
  return best;
}

/**
 * One request for every term. An unknown username answers zero, so a typo
 * reads as "says nothing" instead of an error. A term the archive doesn't
 * count is an error rather than a zero, since a zero would quietly move
 * someone to the other side.
 */
export async function countChatTerms(
  username: string,
  fetcher: typeof fetch = fetch,
  archiveUrl: string = getEnv().CHAT_ARCHIVE_URL,
): Promise<Record<string, number>> {
  const endpoint = `${archiveUrl.replace(/\/+$/, '')}/counts/${encodeURIComponent(username)}`;
  let response: Response;
  try {
    response = await fetcher(endpoint, { signal: AbortSignal.timeout(8_000) });
  } catch {
    throw new ChatLookupError('CHAT_LOOKUP_FAILED', 'Chat search did not answer.');
  }
  if (!response.ok) {
    throw new ChatLookupError('CHAT_LOOKUP_FAILED', 'Chat search did not answer.');
  }

  const result = countsSchema.safeParse(await response.json());
  const counts = result.success ? result.data.windows[WINDOW] : undefined;
  if (!counts || COUNTED_TERMS.some((term) => counts[term] === undefined)) {
    throw new ChatLookupError('CHAT_LOOKUP_FAILED', 'Chat search returned an unexpected answer.');
  }
  return Object.fromEntries(COUNTED_TERMS.map((term) => [term, counts[term]!]));
}

/**
 * Counts every term for one person and stores the lot: the raw numbers, so the
 * reasoning stays inspectable, and the two values read on every page.
 */
export async function refreshChatCounts(
  user: { id: string; username: string },
  fetcher: typeof fetch = fetch,
  db: Database = getDatabase(),
): Promise<{ team: Team; topEmote: string | null }> {
  const counts = await countChatTerms(user.username, fetcher);
  const team = teamFromCounts(counts.yee ?? 0, counts.pepe ?? 0);
  const topEmote = topEmoteFromCounts(counts);

  await db.transaction(async (transaction) => {
    await transaction.delete(userChatCounts).where(eq(userChatCounts.userId, user.id));
    await transaction.insert(userChatCounts).values(
      COUNTED_TERMS.map((term) => ({ userId: user.id, term, count: counts[term] ?? 0 })),
    );
    await transaction
      .update(users)
      .set({ team, topEmote, chatCheckedAt: new Date() })
      .where(eq(users.id, user.id));
  });

  return { team, topEmote };
}

/** A day between voluntary checks: the archive's counts move mostly once a day, when it rebuilds. */
export const CHECK_COOLDOWN_MS = 24 * 60 * 60 * 1_000;

/**
 * A check someone asked for themselves. The cooldown is enforced here rather
 * than in the interface, because a disabled button is a courtesy and not a
 * limit.
 */
export async function requestChatCheck(
  user: { id: string; username: string },
  fetcher: typeof fetch = fetch,
  db: Database = getDatabase(),
): Promise<{ team: Team; topEmote: string | null }> {
  const [row] = await db
    .select({ chatCheckedAt: users.chatCheckedAt })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);

  const checkedAt = row?.chatCheckedAt;
  if (checkedAt && checkedAt.getTime() > Date.now() - CHECK_COOLDOWN_MS) {
    throw new ChatLookupError(
      'CHAT_CHECK_TOO_SOON',
      'Your chat was counted in the last day. Try again tomorrow.',
      429,
    );
  }

  return refreshChatCounts(user, fetcher, db);
}

/** Every stored count for one person, for showing the working. */
export async function listChatCounts(
  userId: string,
  db: Database = getDatabase(),
): Promise<Record<string, number>> {
  const rows = await db
    .select({ term: userChatCounts.term, count: userChatCounts.count })
    .from(userChatCounts)
    .where(and(eq(userChatCounts.userId, userId), inArray(userChatCounts.term, [...COUNTED_TERMS])));
  return Object.fromEntries(rows.map(({ term, count }) => [term, count]));
}
