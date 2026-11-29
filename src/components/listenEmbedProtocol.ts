import { z } from 'zod';
import type { MediaProvider } from '../shared/contracts';

/**
 * The postMessage contract between the listen embed and the page that frames
 * it. Versioned, so a parent written against version 1 keeps working until a
 * version 2 is announced; anything else is ignored. docs/listen-embed.md is
 * the parent's side of it.
 */
export const LISTEN_PROTOCOL_VERSION = 1;

/**
 * The sites allowed to control the embed and hear back from it. Any site can
 * frame it and use its own controls; only these can talk to it.
 */
export const LISTEN_PARENT_ORIGINS = ['https://play.dggtrivia.workers.dev'] as const;

const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('dgg-radio:get-state'), version: z.literal(LISTEN_PROTOCOL_VERSION) }),
  z.object({
    type: z.literal('dgg-radio:set-volume'),
    version: z.literal(LISTEN_PROTOCOL_VERSION),
    volume: z.number().min(0).max(1),
  }),
  z.object({ type: z.literal('dgg-radio:pause'), version: z.literal(LISTEN_PROTOCOL_VERSION) }),
]);

export type ListenCommand = z.infer<typeof commandSchema>;

/**
 * - connecting: the station has not loaded yet.
 * - offline: the station cannot be reached; the embed keeps retrying.
 * - idle: nothing is on air. A listener who pressed Listen live hears the
 *   next track as soon as it starts.
 * - paused: something is on air and this listener is not listening.
 * - playing: this listener is listening to the track on air.
 * - error: the track could not be played here, or the browser refused to
 *   start it.
 */
export type ListenState = 'connecting' | 'offline' | 'idle' | 'paused' | 'playing' | 'error';

export interface ListenTrack {
  title: string;
  artist: string;
  provider: MediaProvider;
}

export interface ListenStatus {
  state: ListenState;
  /** What is on air, whether or not this listener is listening; null when nothing is. */
  track: ListenTrack | null;
  /** The chosen volume, from 0 to 1, which muting leaves alone. */
  volume: number;
  muted: boolean;
  /** Whether this listener has pressed Listen live and not paused since. */
  listening: boolean;
  /** Why the state is error or offline; null otherwise. */
  error: string | null;
}

export type ListenOutgoing =
  | { type: 'dgg-radio:ready'; version: typeof LISTEN_PROTOCOL_VERSION }
  | ({ type: 'dgg-radio:state'; version: typeof LISTEN_PROTOCOL_VERSION } & ListenStatus);

/**
 * A command, if the message is one from the framing page on an allowed
 * origin. Everything else, from another window or origin, a different
 * version, or a malformed payload, is null.
 */
export function readCommand(
  event: Pick<MessageEvent, 'data' | 'origin' | 'source'>,
  parent: MessageEventSource | null,
  allowedOrigins: readonly string[],
): ListenCommand | null {
  if (!parent || event.source !== parent) return null;
  if (!allowedOrigins.includes(event.origin)) return null;
  const parsed = commandSchema.safeParse(event.data);
  return parsed.success ? parsed.data : null;
}

/**
 * Whether the embed may act for a signed-in listener: on its own, or framed
 * only by allowed sites. Anywhere else a page could trick someone into
 * clicking vote or save through it. A browser that does not list the frame's
 * ancestors (Firefox) also blocks the cookie those actions need, so it loses
 * nothing.
 */
export function signedInActionsAllowed(
  ancestorOrigins: ArrayLike<string> | undefined,
  framed: boolean,
  allowedOrigins: readonly string[],
): boolean {
  if (!framed) return true;
  if (!ancestorOrigins || ancestorOrigins.length === 0) return false;
  return Array.from(ancestorOrigins).every((origin) => allowedOrigins.includes(origin));
}

/**
 * The origins allowed to control this embed. A development build also trusts
 * a local page that frames it, so the contract can be tried without deploying.
 */
export function allowedParentOrigins(referrer: string, development: boolean): string[] {
  const origins: string[] = [...LISTEN_PARENT_ORIGINS];
  if (!development || !referrer) return origins;
  try {
    const url = new URL(referrer);
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') origins.push(url.origin);
  } catch {
    // No usable referrer: only the listed sites.
  }
  return origins;
}
