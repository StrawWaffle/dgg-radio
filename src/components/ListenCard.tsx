import { useEffect, useRef } from 'react';
import { embedSignIn, type CardHandle } from '../client/embedSignIn';

interface ListenCardProps {
  apiUrl: string;
  /** The site's base path, where the connect window and the station tab live. */
  base: string;
  stationSlug: string;
  /** The track on air as the embed's own station connection sees it: a new one asks the card to look again. */
  trackId: string | null;
  /** QUEUE pressed: true when the framing page shows the Queue itself, false to open it in the frame. */
  openQueue: () => boolean;
}

/** DggRadioCard.start, as this embed uses it (public/card/radio-card.js). */
type StartCard = (options: object) => CardHandle & { stop(): void };

/**
 * The listen embed's strip under the player: DGG Radio's player card, compact
 * (votes, saving, the Queue), signed in as embed/connect lets it on another
 * site (src/client/embedSignIn.ts). Its Queue opens over the whole frame, or over
 * the framing page when that page said it shows it (openQueue).
 */
export default function ListenCard({ apiUrl, base, stationSlug, trackId, openQueue }: ListenCardProps) {
  const box = useRef<HTMLDivElement>(null);
  const openQueueRef = useRef(openQueue);
  openQueueRef.current = openQueue;
  const card = useRef<(CardHandle & { stop(): void }) | null>(null);

  useEffect(() => {
    const host = box.current;
    const start = (globalThis as { DggRadioCard?: { start: StartCard } }).DggRadioCard?.start;
    if (!host || !start) return;
    const auth = embedSignIn(apiUrl, base);
    const started = start({
      request: auth.request,
      site: `${window.location.origin}${base}/`,
      slug: stationSlug,
      compact: true,
      fonts: false,
      signIn: auth.signIn,
      signOut: auth.signOut,
      popupSite: (auth.site ?? window.location.origin).replace(/^https?:\/\//, ''),
      openQueue: () => openQueueRef.current(),
      onPreview: auth.previewing,
      mount(cardElement: HTMLElement, panel: HTMLElement) {
        host.appendChild(cardElement);
        document.body.appendChild(panel);
      },
    });
    auth.attach(started);
    card.current = started;
    return () => {
      started.stop();
      card.current = null;
    };
  }, [apiUrl, base, stationSlug]);

  useEffect(() => {
    if (trackId) card.current?.refresh();
  }, [trackId]);

  return <div className="listen-card" ref={box} />;
}
