import { useEffect, useRef, useState } from 'react';
import {
  LISTEN_PROTOCOL_VERSION,
  OPENER_CONTACT_MS,
  OPENER_ORIGINS,
  readWindowCommand,
  type WindowCommand,
  type WindowOutgoing,
  type WindowStatus,
} from './listenEmbedProtocol';

/** How often the connected mark looks again at the clock and the opener. */
const CONTACT_CHECK_MS = 5_000;

/**
 * How often the opener is greeted again. A destiny.gg tab that navigated to
 * another page can still hear this tab, but can no longer find it by name,
 * so without this it would wait for the next track.
 */
export const HELLO_AGAIN_MS = 30_000;

interface OpenerRemoteOptions {
  status: WindowStatus;
  /** The queue item on air: each new one says hello again. */
  trackId: string | null;
  /** Every command but get-state and skip-mine. */
  onCommand: (command: Exclude<WindowCommand, { type: 'dgg-radio:get-state' | 'dgg-radio:skip-mine' }>) => void;
  /** Resolves with null when the skip was taken, or why not. */
  onSkipMine: () => Promise<string | null>;
  allowedOrigins?: readonly string[];
}

/** The window that opened this page, while it is still there. */
function liveOpener(): Window | null {
  const opener = window.opener as Window | null;
  return opener && !opener.closed ? opener : null;
}

/**
 * Window mode: the station page controlled by the page that opened it, which
 * is Glorp on destiny.gg. Commands count only from window.opener on an
 * allowed origin. The page tells the opener its state whenever it changes,
 * and says hello when it loads, on each new track, and every 30 seconds, so
 * an opener that reloaded or navigated learns
 * this window again from the message's source.
 *
 * Every answer is sent from the message handler or from the render the
 * command caused, never from a timer, which a tab out of sight slows down.
 * Only the connected mark and the repeated hello use one.
 */
export function useOpenerRemote({
  status,
  trackId,
  onCommand,
  onSkipMine,
  allowedOrigins = OPENER_ORIGINS,
}: OpenerRemoteOptions): { connected: boolean } {
  const [connected, setConnected] = useState(false);
  const lastContact = useRef(Number.NEGATIVE_INFINITY);
  const lastHello = useRef(Number.NEGATIVE_INFINITY);
  const statusRef = useRef(status);
  statusRef.current = status;
  const handlers = useRef({ onCommand, onSkipMine });
  handlers.current = { onCommand, onSkipMine };

  /**
   * Sent to each allowed origin by name: the browser delivers it only to the
   * one the opener is on, and drops the rest.
   */
  const post = (message: WindowOutgoing) => {
    const opener = liveOpener();
    if (!opener) return;
    for (const origin of allowedOrigins) {
      try {
        opener.postMessage(message, origin);
      } catch {
        // The opener went away between the check and the post.
      }
    }
  };
  const stateMessage = (): WindowOutgoing => ({
    type: 'dgg-radio:state',
    version: LISTEN_PROTOCOL_VERSION,
    ...statusRef.current,
  });

  const hello = () => {
    lastHello.current = Date.now();
    post({ type: 'dgg-radio:hello', version: LISTEN_PROTOCOL_VERSION });
  };

  const checkContact = () => {
    const now = Date.now();
    const live = liveOpener() !== null;
    setConnected(live && now - lastContact.current < OPENER_CONTACT_MS);
    if (live && now - lastHello.current >= HELLO_AGAIN_MS) hello();
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const command = readWindowCommand(event, liveOpener(), allowedOrigins);
      if (!command) return;
      lastContact.current = Date.now();
      setConnected(true);
      // Answered to the origin that asked, the only one allowed to hear it.
      const reply = (message: WindowOutgoing) => (event.source as Window).postMessage(message, event.origin);
      if (command.type === 'dgg-radio:get-state') reply(stateMessage());
      else if (command.type === 'dgg-radio:skip-mine') {
        void handlers.current
          .onSkipMine()
          .then((error) =>
            reply({ type: 'dgg-radio:skip-result', version: LISTEN_PROTOCOL_VERSION, ok: error === null, error }),
          );
      } else handlers.current.onCommand(command);
    };
    window.addEventListener('message', onMessage);
    const timer = window.setInterval(checkContact, CONTACT_CHECK_MS);
    document.addEventListener('visibilitychange', checkContact);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', checkContact);
    };
  }, [allowedOrigins]);

  useEffect(hello, [trackId]);

  // Only on a change; compared by value, since the status is rebuilt each render.
  const statusKey = JSON.stringify(status);
  useEffect(() => post(stateMessage()), [statusKey]);

  return { connected };
}
