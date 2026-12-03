import { useEffect, useRef, useState } from 'react';
import {
  LISTEN_PROTOCOL_VERSION,
  OPENER_CONTACT_MS,
  openerOrigins,
  checkWindowMessage,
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
  /** Where commands may come from: destiny.gg's and this site's own (openerOrigins) by default. */
  allowedOrigins?: readonly string[];
}

/** Console lines the owner can read and send; message types and origins only. */
function note(text: string) {
  console.info(`[dgg-radio remote] ${text}`);
}

/** The window that opened this page, while it is still there. */
function liveOpener(): Window | null {
  const opener = window.opener as Window | null;
  return opener && !opener.closed ? opener : null;
}

/**
 * Window mode: the station page controlled by the page that opened it: Glorp on
 * destiny.gg, or DGG Radio's own player card on another site. Commands count only from the opener's tab (the
 * opener or a frame in it, such as bigscreen's chat) on an allowed origin.
 * The page tells the opener its state whenever it changes, and says hello
 * when it loads, on each new track, and every 30 seconds, so an opener that
 * reloaded or navigated learns this window again from the message's source.
 * Everything goes to the opener, also the answers to a frame's commands.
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
  allowedOrigins,
}: OpenerRemoteOptions): { connected: boolean; from: string | null } {
  const [connected, setConnected] = useState(false);
  /** The origin of the opener's last accepted command: Glorp's destiny.gg, or DGG Radio's own player card. */
  const [from, setFrom] = useState<string | null>(null);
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
    for (const origin of allowedOrigins ?? openerOrigins(window.location.origin)) {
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

  const hello = (why: string) => {
    lastHello.current = Date.now();
    if (!liveOpener()) return;
    note(`hello sent (${why})`);
    post({ type: 'dgg-radio:hello', version: LISTEN_PROTOCOL_VERSION });
  };

  const wasConnected = useRef(false);
  const showConnected = (next: boolean) => {
    if (next !== wasConnected.current) note(next ? 'connected' : 'no longer connected');
    wasConnected.current = next;
    setConnected(next);
  };
  const checkContact = () => {
    const now = Date.now();
    const live = liveOpener() !== null;
    showConnected(live && now - lastContact.current < OPENER_CONTACT_MS);
    if (live && now - lastHello.current >= HELLO_AGAIN_MS) hello('repeat');
  };

  useEffect(() => {
    let lastVolumeNote = Number.NEGATIVE_INFINITY;
    const onMessage = (event: MessageEvent) => {
      const opener = liveOpener();
      const check = checkWindowMessage(event, opener, allowedOrigins ?? openerOrigins(window.location.origin));
      if (!check) return;
      const type = String((event.data as { type: string }).type).slice(0, 40);
      if ('rejected' in check) {
        note(`rejected ${type} from ${event.origin}: ${check.rejected}`);
        return;
      }
      const { command } = check;
      // A dragged slider sends ten a second; one line a second is plenty.
      if (command.type !== 'dgg-radio:set-volume' || Date.now() - lastVolumeNote > 1_000) {
        if (command.type === 'dgg-radio:set-volume') lastVolumeNote = Date.now();
        note(`accepted ${type} from ${event.origin}`);
      }
      lastContact.current = Date.now();
      setFrom(event.origin);
      showConnected(true);
      // Answered to the opener, on the origin that asked, the only one allowed to hear it.
      const reply = (message: WindowOutgoing) => opener!.postMessage(message, event.origin);
      if (command.type === 'dgg-radio:get-state') reply(stateMessage());
      else if (command.type === 'dgg-radio:skip-mine') {
        void handlers.current
          .onSkipMine()
          .then((error) =>
            reply({ type: 'dgg-radio:skip-result', version: LISTEN_PROTOCOL_VERSION, ok: error === null, error }),
          );
      } else handlers.current.onCommand(command);
    };
    note(`window mode started; opener present: ${liveOpener() ? 'yes' : 'no'}`);
    window.addEventListener('message', onMessage);
    const timer = window.setInterval(checkContact, CONTACT_CHECK_MS);
    document.addEventListener('visibilitychange', checkContact);
    return () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', checkContact);
    };
  }, [allowedOrigins]);

  const firstHello = useRef(true);
  useEffect(() => {
    hello(firstHello.current ? 'load' : 'new track');
    firstHello.current = false;
  }, [trackId]);

  // Only on a change; compared by value, since the status is rebuilt each render.
  const statusKey = JSON.stringify(status);
  useEffect(() => post(stateMessage()), [statusKey]);

  return { connected, from };
}
