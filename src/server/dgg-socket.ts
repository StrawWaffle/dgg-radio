import { WebSocket } from 'ws';
import type { WatchSocketState } from '../shared/contracts';

/**
 * One reconnecting client for both destiny.gg sockets.
 *
 * It sends no `Origin` header. Both sockets answer 403 to an origin that is not
 * destiny.gg's own and accept a request carrying none at all, which is also why
 * this cannot run in a browser: a page always sends its own origin and cannot
 * be told not to. Claiming to be destiny.gg would work and is not what this is.
 *
 * The backoff below is chat-gui's, from `assets/chat/js/source.js`, because it
 * encodes problems already met against these servers rather than guessed at.
 */
const USER_AGENT = 'dgg-radio (+https://github.com/StrawWaffle/dgg-radio)';

/**
 * How long a socket must stay open before the connection counts as healthy. The
 * backend completes the WebSocket handshake before it authenticates, so a
 * connection it then rejects fires `open` first; without this, such a
 * connection would reset the backoff and be retried forever at the shortest
 * interval.
 */
export const STABLE_CONNECTION_MS = 5_000;

const RETRY_WINDOW_MS = 3_000;
const RETRY_WINDOW_CAP_MS = 60_000;
const RETRY_MIN_MS = 500;

/**
 * Spread for a Going Away reconnect. Cloudflare cycling a server closes every
 * client on it at the same instant, so a fast retry still needs jitter.
 */
const GOING_AWAY_SPREAD_MS = 1_000;

/**
 * Both servers send protocol-level ping frames — chat every 10 seconds, the
 * live socket every 30 — which `ws` answers by itself. That makes silence a
 * reliable signal rather than a guess: half a minute without a frame of any
 * kind means the connection is gone, whatever it claims about its state.
 */
export const SILENCE_MS = 30_000;

const SILENCE_CHECK_MS = 5_000;

/**
 * How long a connection may spend being established before it is given up on.
 *
 * `ws` does not time a handshake out by itself, so without this a connection
 * that never completes holds the socket open against a server that will never
 * answer, and the retry ladder never runs. The silence watch cannot cover this:
 * it deliberately leaves a connecting socket alone, having once terminated
 * every attempt five seconds in.
 */
const HANDSHAKE_TIMEOUT_MS = 10_000;

/**
 * Full jitter over a window that doubles with each consecutive failed attempt.
 * The jitter matters as much as the backoff: a mass disconnect releases every
 * client at once, and a fixed retry band only reschedules the stampede.
 */
export function retryDelayMs(attempts: number, random: () => number = Math.random): number {
  const windowMs = Math.min(RETRY_WINDOW_CAP_MS, RETRY_WINDOW_MS * 2 ** attempts);
  return RETRY_MIN_MS + Math.floor(random() * (windowMs - RETRY_MIN_MS));
}

/** Close code 1001 from a healthy connection is routine, so it retries almost at once. */
export function goingAwayDelayMs(random: () => number = Math.random): number {
  return Math.floor(random() * GOING_AWAY_SPREAD_MS);
}

/**
 * Whether an open connection has gone quiet for long enough to be replaced.
 *
 * `readyState` is half the answer and was once missing from it. `lastFrameAt`
 * survives a reconnect on purpose — the admin page asks "when did we last hear
 * from destiny.gg at all" — so reading it alone also condemns a socket that has
 * not opened yet. After any outage longer than {@link SILENCE_MS} that is every
 * attempt, terminated on the first check five seconds in, whatever the
 * handshake was doing. A DNS failure therefore surfaced as "closed before the
 * connection was established" rather than the resolver error underneath it, and
 * stayed that way for six days. A connection still being established is the
 * handshake timeout's to give up on.
 */
export function shouldTerminateForSilence(
  readyState: number,
  lastFrameAt: number | null,
  now: number,
): boolean {
  if (readyState !== WebSocket.OPEN) return false;
  if (lastFrameAt === null) return false;
  return now - lastFrameAt >= SILENCE_MS;
}

/**
 * Stop listening to a socket being discarded.
 *
 * The error sink is the point. Closing a socket that is still connecting makes
 * `ws` emit `error`, and an EventEmitter with no error listener throws it at
 * the process — so dropping every listener and then closing takes the server
 * down. Nothing wants the report any more; it just has to go somewhere.
 */
function silence(socket: WebSocket): void {
  socket.removeAllListeners();
  socket.on('error', () => undefined);
}

/**
 * While on the fallback, how long before trying the preferred address again.
 * The relay being down is unusual and short (a redeploy), so this need not be
 * quick; each switch back costs a reconnect.
 */
export const PREFERRED_RETRY_MS = 5 * 60_000;

export interface DggSocketOptions {
  /** Where to connect: the chat archive's relay when there is one, else destiny.gg. */
  url: string;
  /**
   * Where to go when `url` refuses or drops before it is stable: destiny.gg's
   * own socket behind the relay. The socket comes back to `url` after
   * {@link PREFERRED_RETRY_MS}.
   */
  fallbackUrl?: string;
  /** {@link PREFERRED_RETRY_MS}, shorter in tests. */
  preferredRetryMs?: number;
  /** Every text frame, exactly as it arrived. */
  onFrame: (raw: string) => void;
  /** Called after each successful open, for whatever has to be re-established. */
  onOpen?: () => void;
}

export class DggSocket {
  private socket: WebSocket | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private silenceTimer: NodeJS.Timeout | null = null;
  private connectedAt: number | null = null;
  private lastFrameAt: number | null = null;
  private downSince: number | null = null;
  private attempts = 0;
  private wanted = false;
  /** Connected, or connecting, to the fallback address rather than the preferred one. */
  private onFallback = false;
  private fallbackSince: number | null = null;

  constructor(private readonly options: DggSocketOptions) {}

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.attempts = 0;
    this.onFallback = false;
    this.downSince = Date.now();
    this.connect();
  }

  stop(): void {
    this.wanted = false;
    this.clearTimers();
    this.connectedAt = null;
    this.downSince = null;
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      silence(socket);
      socket.close(1000, 'No longer needed');
    }
  }

  send(raw: string): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(raw);
  }

  state(): WatchSocketState {
    return {
      connected: this.socket?.readyState === WebSocket.OPEN,
      lastFrameAt: this.lastFrameAt === null ? null : new Date(this.lastFrameAt).toISOString(),
      downSince: this.downSince === null ? null : new Date(this.downSince).toISOString(),
      attempts: this.attempts,
    };
  }

  private get preferredRetryMs(): number {
    return this.options.preferredRetryMs ?? PREFERRED_RETRY_MS;
  }

  /** The address in use now: the preferred one unless it failed and there is a fallback. */
  get url(): string {
    return this.onFallback && this.options.fallbackUrl ? this.options.fallbackUrl : this.options.url;
  }

  private connect(): void {
    this.attempts += 1;
    this.connectedAt = null;
    const url = this.url;
    const socket = new WebSocket(url, {
      headers: { 'User-Agent': USER_AGENT },
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
    });
    this.socket = socket;

    socket.on('open', () => {
      this.connectedAt = Date.now();
      this.downSince = null;
      this.touch();
      this.options.onOpen?.();
    });
    socket.on('message', (data) => {
      this.touch();
      this.options.onFrame(data.toString());
    });
    // A control frame is not a message, but it is proof the connection is alive.
    socket.on('ping', () => this.touch());
    socket.on('pong', () => this.touch());
    socket.on('error', (error) => console.error(`${url} failed`, error.message));
    socket.on('close', (code) => this.onClose(code));

    this.startSilenceWatch();
  }

  private onClose(code: number): void {
    if (this.socket) silence(this.socket);
    this.socket = null;
    this.clearTimers();
    if (!this.wanted) return;
    this.downSince ??= Date.now();

    const stable =
      this.connectedAt !== null && Date.now() - this.connectedAt >= STABLE_CONNECTION_MS;
    this.connectedAt = null;
    if (stable) this.attempts = 0;

    // The preferred address failing sends the next attempt to the fallback at
    // once: that is what it is for, and destiny.gg is a different server.
    if (!stable && !this.onFallback && this.options.fallbackUrl) {
      console.warn(`${this.options.url} unavailable, using ${this.options.fallbackUrl}`);
      this.onFallback = true;
      this.fallbackSince = Date.now();
      this.retryTimer = setTimeout(() => this.connect(), RETRY_MIN_MS);
      return;
    }
    // A fallback that has run long enough goes back to the preferred address.
    if (this.onFallback && this.fallbackSince !== null && Date.now() - this.fallbackSince >= this.preferredRetryMs) {
      this.onFallback = false;
      this.fallbackSince = null;
    }
    const delay = code === 1001 && stable ? goingAwayDelayMs() : retryDelayMs(this.attempts);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private touch(): void {
    this.lastFrameAt = Date.now();
  }

  private startSilenceWatch(): void {
    this.silenceTimer = setInterval(() => {
      const socket = this.socket;
      // Time to try the preferred address again: close the fallback cleanly
      // and onClose takes it from there.
      if (
        socket?.readyState === WebSocket.OPEN &&
        this.onFallback &&
        this.fallbackSince !== null &&
        Date.now() - this.fallbackSince >= this.preferredRetryMs
      ) {
        console.warn(`trying ${this.options.url} again`);
        socket.close(1000, 'Back to the relay');
        return;
      }
      if (!socket || !shouldTerminateForSilence(socket.readyState, this.lastFrameAt, Date.now())) {
        return;
      }
      console.warn(`${this.url} went quiet, reconnecting`);
      // terminate rather than close: a socket this quiet will not answer a
      // closing handshake either, and close would wait for one.
      socket.terminate();
    }, SILENCE_CHECK_MS);
  }

  private clearTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.silenceTimer) clearInterval(this.silenceTimer);
    this.retryTimer = null;
    this.silenceTimer = null;
  }
}
