import { useEffect, useState } from 'react';
import type { OwnedStation, SessionSnapshot } from '../shared/contracts';

const MAIN: OwnedStation = { slug: 'main', name: 'dggJams' };

export interface TunedStation {
  station: OwnedStation;
  /** Whether the listener is in a station's queue, so what they add will play. */
  inQueue: boolean;
  /** Whether the site has answered: until then `station` is only the main one by default. */
  known: boolean;
}

/**
 * The station the signed-in listener is tuned to, which is where a page with
 * no station of its own sends a request, and whether they are in its queue.
 * The main station until it is known, and for anybody signed out.
 */
export function useTunedStation(apiUrl: string): TunedStation {
  const [tuned, setTuned] = useState<TunedStation>({ station: MAIN, inQueue: false, known: false });

  useEffect(() => {
    let cancelled = false;
    void fetch(`${apiUrl}/api/me`, { credentials: 'include' })
      .then((response) => (response.ok ? response.json() : null))
      .then((session: SessionSnapshot | null) => {
        if (cancelled) return;
        setTuned(
          session?.tunedStation
            ? { station: session.tunedStation, inQueue: session.inQueue, known: true }
            : (current) => ({ ...current, known: true }),
        );
      })
      .catch(() => {
        if (!cancelled) setTuned((current) => ({ ...current, known: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl]);

  return tuned;
}

/** What to say once something has gone into the listener's own queue. */
export function addedMessage(what: string, tuned: TunedStation, next = false): string {
  const where = next ? 'the top of your queue' : 'your queue';
  return tuned.inQueue
    ? `Added ${what} to ${where} on ${tuned.station.name}.`
    : `Added ${what} to ${where}. It plays once you Join queue on ${tuned.station.name}.`;
}
