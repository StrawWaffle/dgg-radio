/**
 * Signing in DGG Radio's player card on a page of the site's embeds
 * (docs/player-card.md, "Signing in on another site"), shared by the listen
 * embed and the card embed.
 *
 * Framed by another site, only that site's embed token speaks for the
 * listener: with the cookie, any page around the frame could act for them
 * without asking. The token comes from embed/connect, opened on a click, and
 * is kept in this frame's storage, which the browser keeps apart for each site
 * that frames it; it is used only while the top page is still that site.
 * On its own (not framed) the page is DGG Radio's, and the cookie is the
 * sign-in.
 */

/** DggRadioCard's reading of an answer (public/card/radio-card.js). */
export interface CardAnswer {
  status: number;
  body: unknown;
  error: { code: string; message: string | null } | null;
  wait: number;
}

/** The parts of a started card's handle this module uses. */
export interface CardHandle {
  refresh(): void;
  say(text: string | null): void;
}

// DggRadioCard: public/card/radio-card.js, loaded by the page before this runs
// (TypeScript reads its global from the file itself).

interface KeptToken {
  token: string;
  site: string;
  expiresAt: string;
}

const TOKEN_KEY = 'dgg-radio:embed-token';

function stored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Storage refused (a private window): it lasts as long as the page.
  }
}

/** The site around this frame (the top page), or null when not framed or the browser doesn't say. */
export function framingSite(): string | null {
  if (window.top === window) return null;
  const ancestors = window.location.ancestorOrigins;
  return ancestors && ancestors.length > 0 ? ancestors[ancestors.length - 1]! : null;
}

export interface EmbedSignIn {
  framed: boolean;
  site: string | null;
  /** start's request: the token in a frame (or nothing), the cookie on its own. */
  request(method: string, path: string, body?: unknown): Promise<CardAnswer | null>;
  /** start's signIn: the connect window in a frame on a known site, none on an unknown one. */
  signIn: { href: string; onClick?: (event: Event) => void } | null;
  /** start's signOut: disconnects this site in this browser, in a frame. */
  signOut: { text: string; onClick: () => void } | null;
  /** The card started with these, for the sign-in's notices and to look again once connected. */
  attach(card: CardHandle): void;
  /** Tells this site's other frames of DGG Radio (the Queue over the page, the strip) to look again. */
  changed(): void;
  /** start's onPreview: tells this site's frames of DGG Radio a search result's preview opened or closed. */
  previewing(playing: boolean): void;
}

/** What this site's frames of DGG Radio tell each other on CHANNEL. */
export type EmbedChannelMessage = { type: 'changed' } | { type: 'preview'; playing: boolean };

/** Between this site's frames of DGG Radio: one changed something, the others look again. */
export const CHANNEL = 'dgg-radio:embed';

export function embedSignIn(apiUrl: string, base: string): EmbedSignIn {
  const framed = window.top !== window;
  const site = framingSite();
  const connectUrl = `${window.location.origin}${base}/embed/connect/`;
  let card: CardHandle | null = null;
  let popup: Window | null = null;

  const read = (): KeptToken | null => {
    try {
      const kept = JSON.parse(stored(TOKEN_KEY) ?? 'null') as KeptToken | null;
      return kept && kept.site === site && typeof kept.token === 'string' && Date.parse(kept.expiresAt) > Date.now() ? kept : null;
    } catch {
      return null;
    }
  };
  let token = read();
  // Signed in or out in another of this site's frames (they share this storage).
  window.addEventListener('storage', (event) => {
    if (event.key !== TOKEN_KEY) return;
    token = read();
    card?.say(null);
    card?.refresh();
  });
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<EmbedChannelMessage>) => {
      if (event.data?.type === 'changed') card?.refresh();
    };
  } catch {
    channel = null;
  }
  const forget = () => {
    token = null;
    store(TOKEN_KEY, null);
  };

  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin || !popup || event.source !== popup) return;
    const data = event.data as { type?: unknown; version?: unknown; site?: unknown; token?: unknown; expiresAt?: unknown } | null;
    if (!data || data.version !== 1) return;
    if (data.type === 'dgg-radio:connected' && data.site === site && typeof data.token === 'string' && typeof data.expiresAt === 'string') {
      token = { token: data.token, site: data.site as string, expiresAt: data.expiresAt };
      store(TOKEN_KEY, JSON.stringify(token));
      popup = null;
      card?.say(null);
      card?.refresh();
    } else if (data.type === 'dgg-radio:connect-cancelled') {
      popup = null;
    }
  });

  return {
    framed,
    site,
    request(method, path, body) {
      const bearer = framed && token ? token.token : null;
      return DggRadioCard.fetchSend(apiUrl, method, path, body, bearer, !framed).then((answer) => {
        // Disconnected on DGG Radio, expired, or the site blocked: signed out here.
        if (answer && answer.status === 401 && bearer && token?.token === bearer) forget();
        return answer;
      });
    },
    signIn: !framed
      ? { href: `${apiUrl}/api/auth/login` }
      : site
        ? {
            href: connectUrl,
            onClick(event) {
              event.preventDefault();
              popup = window.open(connectUrl, 'dgg-radio-connect', 'popup,width=440,height=660');
              if (!popup) {
                card?.say(`The browser blocked DGG Radio's sign-in window. Allow pop-ups for ${site.replace(/^https?:\/\//, '')}, then try again.`);
              }
            },
          }
        : null,
    signOut: framed
      ? {
          text: 'Disconnect this site',
          onClick() {
            const bearer = token?.token ?? null;
            forget();
            if (bearer) void DggRadioCard.fetchSend(apiUrl, 'POST', '/api/auth/logout', undefined, bearer);
            card?.refresh();
          },
        }
      : null,
    attach(started) {
      card = started;
    },
    changed() {
      channel?.postMessage({ type: 'changed' } satisfies EmbedChannelMessage);
    },
    previewing(playing) {
      channel?.postMessage({ type: 'preview', playing } satisfies EmbedChannelMessage);
    },
  };
}
