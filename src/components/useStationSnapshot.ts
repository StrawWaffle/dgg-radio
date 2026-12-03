import { useCallback, useEffect, useRef, useState } from 'react';
import type { StationSnapshot } from '../shared/contracts';
import type { EmbedConnectionKind } from '../shared/stationConnection';
import { createStationSocketUrl } from './stationSocket';

interface StationSnapshotState {
  station: StationSnapshot | null;
  error: string | null;
  /** Loads the snapshot again now, rather than at the next notice or poll. */
  refresh: () => Promise<void>;
}

/** Keep a public station snapshot current through WebSocket notices; polled every 15 s while the socket is down, once a minute while it's open. */
export function useStationSnapshot(
  apiUrl: string,
  connectionKind: EmbedConnectionKind,
  stationSlug: string,
): StationSnapshotState {
  const [station, setStation] = useState<StationSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reconnectTimer = useRef<number | undefined>(undefined);
  /** The socket is open: its notices bring every change, and the poll slows to a check a minute. */
  const lastLoad = useRef(0);
  const socketOpen = useRef(false);

  const refresh = useCallback(async () => {
    try {
      lastLoad.current = Date.now();
      const response = await fetch(`${apiUrl}/api/stations/${stationSlug}`, { credentials: 'include' });
      if (!response.ok) throw new Error(`The station API returned ${response.status}.`);
      setStation(await response.json() as StationSnapshot);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The station could not be loaded.');
    }
  }, [apiUrl, stationSlug]);

  useEffect(() => {
    void refresh();
    const fallbackPoll = window.setInterval(() => {
      if (!socketOpen.current || Date.now() - lastLoad.current >= 60_000) void refresh();
    }, 15_000);
    return () => window.clearInterval(fallbackPoll);
  }, [refresh]);

  useEffect(() => {
    let stopped = false;
    let socket: WebSocket | undefined;
    let reconnected = false;
    const wsUrl = createStationSocketUrl(apiUrl, { kind: connectionKind, station: stationSlug });

    const connect = () => {
      socket = new WebSocket(wsUrl);
      // Opened after a gap: anything missed while it was down is fetched once.
      socket.onopen = () => {
        if (!socketOpen.current && reconnected) void refresh();
        socketOpen.current = true;
      };
      socket.onmessage = () => void refresh();
      socket.onerror = () => socket?.close();
      socket.onclose = (event) => {
        socketOpen.current = false;
        reconnected = true;
        // 4404: no such station, which retrying will not change.
        if (!stopped && event.code !== 4404) {
          reconnectTimer.current = window.setTimeout(connect, 2_000);
        }
      };
    };
    connect();

    return () => {
      stopped = true;
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
      socketOpen.current = false;
      socket?.close();
    };
  }, [apiUrl, connectionKind, refresh, stationSlug]);

  return { station, error, refresh };
}
