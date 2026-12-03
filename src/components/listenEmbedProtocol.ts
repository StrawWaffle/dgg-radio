import { z } from 'zod';
import type { MediaProvider, StationSnapshot } from '../shared/contracts';
import { stationSlugSchema } from '../shared/stationConnection';

/**
 * The postMessage contract between DGG Radio and a page that controls it, in
 * two modes:
 *
 * - frame mode: the listen embed and the page that frames it;
 * - window mode: the station page and the page that opened it with
 *   window.open (Glorp, the destiny.gg userscript), through window.opener.
 *
 * Versioned, so a page written against version 1 keeps working until a
 * version 2 is announced; anything else is ignored. docs/listen-embed.md is
 * the other side of both.
 */
export const LISTEN_PROTOCOL_VERSION = 1;

/**
 * The sites allowed to control the embed and hear back from it. Any site can
 * frame it and use its own controls; only these can talk to it.
 */
export const LISTEN_PARENT_ORIGINS = ['https://play.dggtrivia.workers.dev'] as const;

const command = <T extends string>(type: T) =>
  z.object({ type: z.literal(type), version: z.literal(LISTEN_PROTOCOL_VERSION) });
const getStateCommand = command('dgg-radio:get-state');
const setVolumeCommand = command('dgg-radio:set-volume').extend({ volume: z.number().min(0).max(1) });
const pauseCommand = command('dgg-radio:pause');

const commandSchema = z.discriminatedUnion('type', [getStateCommand, setVolumeCommand, pauseCommand]);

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
  return readFrom(commandSchema, event, parent, allowedOrigins);
}

function readFrom<T>(
  schema: z.ZodType<T>,
  event: Pick<MessageEvent, 'data' | 'origin' | 'source'>,
  controller: MessageEventSource | null,
  allowedOrigins: readonly string[],
): T | null {
  if (!controller || event.source !== controller) return null;
  if (!allowedOrigins.includes(event.origin)) return null;
  const parsed = schema.safeParse(event.data);
  return parsed.success ? parsed.data : null;
}

// ---- Window mode ----------------------------------------------------------

/**
 * The sites whose pages may control the station page they opened: destiny.gg,
 * where Glorp runs, and its test site.
 */
export const OPENER_ORIGINS = ['https://www.destiny.gg', 'https://www.omniliberal.dev'] as const;

/**
 * Every origin the station page takes commands from: destiny.gg's (Glorp) and
 * the site's own [ownOrigin], where DGG Radio's player card lives when another
 * site embeds it (its iframe opens the station tab, so it is the opener).
 */
export function openerOrigins(ownOrigin: string): string[] {
  return [...OPENER_ORIGINS, ownOrigin];
}

/** Whether a connected opener is Glorp (destiny.gg) rather than DGG Radio's player card. */
export function isGlorpOrigin(origin: string): boolean {
  return (OPENER_ORIGINS as readonly string[]).includes(origin);
}

/** How long the station counts its opener as connected after the last word from it. */
export const OPENER_CONTACT_MS = 60_000;

const windowCommandSchema = z.discriminatedUnion('type', [
  getStateCommand,
  setVolumeCommand,
  pauseCommand,
  command('dgg-radio:play'),
  command('dgg-radio:snooze'),
  command('dgg-radio:unsnooze'),
  command('dgg-radio:skip-mine'),
  // Tune the page to another station, as following a link to it would: no reload,
  // the players kept, so listening carries on in a tab out of sight.
  command('dgg-radio:set-station').extend({ slug: stationSlugSchema }),
]);

export type WindowCommand = z.infer<typeof windowCommandSchema>;

/**
 * - idle: nothing is on air (or the station has not loaded). A listener who
 *   is listening hears the next track as soon as it starts.
 * - paused: something is on air and this listener is not hearing it.
 * - playing: this listener is listening to the track on air, or has snoozed
 *   it and hears the next one by itself.
 * - error: the track cannot be played here, or the browser refused to start.
 */
export type WindowState = 'idle' | 'paused' | 'playing' | 'error';

export interface WindowStatus {
  state: WindowState;
  /** The station the page is tuned to; null until it has loaded. */
  station: { slug: string; name: string } | null;
  /** What is on air, whether or not this listener hears it. */
  track: (ListenTrack & { mine: boolean }) | null;
  /** What the listener hears, 0 to 1: 0 while muted. */
  volume: number;
  muted: boolean;
  /** Silent until the next track, which then plays by itself. */
  snoozed: boolean;
  /** Whether skip-mine would be taken: the track on air is this listener's own request. */
  canSkip: boolean;
  /** Why the state is error; null otherwise. */
  error: string | null;
}

export type WindowOutgoing =
  | { type: 'dgg-radio:hello'; version: typeof LISTEN_PROTOCOL_VERSION }
  | ({ type: 'dgg-radio:state'; version: typeof LISTEN_PROTOCOL_VERSION } & WindowStatus)
  | { type: 'dgg-radio:skip-result'; version: typeof LISTEN_PROTOCOL_VERSION; ok: boolean; error: string | null };

/**
 * Whether [source] is the opener's tab: the opener itself, or a frame inside
 * it. A script in a frame that calls window.open on its top page makes the top
 * page the opener, but its postMessage comes from the frame. Glorp does this
 * on destiny.gg's bigscreen, where it runs in the chat frame and its card sits
 * on the page around it. `top` can be read across origins.
 */
function inOpenerTab(source: MessageEventSource | null, opener: Window): boolean {
  if (!source) return false;
  if (source === opener) return true;
  try {
    return (source as Window).top === opener;
  } catch {
    return false;
  }
}

export type WindowMessageCheck =
  | { command: WindowCommand }
  | { rejected: 'no opener' | 'origin not allowed' | 'not from the opener tab' | 'unknown or malformed command' }
  /** Not a DGG Radio message at all, such as a provider player's own: not worth a word. */
  | null;

/**
 * What to make of a message in window mode: a command from the opener's tab
 * on an allowed origin, a DGG Radio message turned away and why, or null for
 * anything else.
 */
export function checkWindowMessage(
  event: Pick<MessageEvent, 'data' | 'origin' | 'source'>,
  opener: Window | null,
  allowedOrigins: readonly string[],
): WindowMessageCheck {
  const data: unknown = event.data;
  const type = typeof data === 'object' && data !== null ? (data as { type?: unknown }).type : undefined;
  if (typeof type !== 'string' || !type.startsWith('dgg-radio:')) return null;
  if (!opener) return { rejected: 'no opener' };
  if (!allowedOrigins.includes(event.origin)) return { rejected: 'origin not allowed' };
  if (!inOpenerTab(event.source, opener)) return { rejected: 'not from the opener tab' };
  const parsed = windowCommandSchema.safeParse(data);
  return parsed.success ? { command: parsed.data } : { rejected: 'unknown or malformed command' };
}

/** What the station page's player says about itself, for window mode. */
export interface PlayerReport {
  /** Hearing the station, or snoozed while listening. */
  listening: boolean;
  snoozed: boolean;
  /** What the listener hears, 0 to 100. */
  volume: number;
  muted: boolean;
  /** The player's own trouble, or the browser refusing to start it. */
  error: string | null;
  /** The error is the browser refusing to start, which leaves the player stopped. */
  blocked: boolean;
}

export function windowStatus(
  station: Pick<StationSnapshot, 'station' | 'current' | 'me'> | null,
  player: PlayerReport,
): WindowStatus {
  const current = station?.current ?? null;
  const mine = Boolean(station?.me && current?.requestedBy?.id === station.me.id);
  const state: WindowState =
    player.blocked && player.error
      ? 'error'
      : !current
        ? 'idle'
        : !player.listening
          ? 'paused'
          : player.error && !player.snoozed
            ? 'error'
            : 'playing';
  return {
    state,
    station: station ? { slug: station.station.slug, name: station.station.name } : null,
    track: current
      ? { title: current.media.title, artist: current.media.artist, provider: current.media.provider, mine }
      : null,
    volume: player.volume / 100,
    muted: player.muted,
    snoozed: player.snoozed,
    canSkip: mine,
    error: state === 'error' ? player.error : null,
  };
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
