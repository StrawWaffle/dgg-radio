import { useCallback, useEffect, useRef, useState } from 'react';
import { captureClientEvent, captureClientException } from '../client/analytics';
import type { ApiErrorBody, ApiErrorDetail, StationSnapshot } from '../shared/contracts';
import type { StationClientMessage } from '../shared/stationConnection';
import { createStationSocketUrl, getStationVisitorId } from './stationSocket';

export class ApiRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string | null = null,
    public readonly detail: ApiErrorDetail = {},
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export type ApiRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

export interface StationConnection {
  /** The station this is connected to; null until the browser has said which. */
  slug: string | null;
  station: StationSnapshot | null;
  loading: boolean;
  connected: boolean;
  /** Why the station could not be loaded, shown in place until a load works. */
  loadError: string | null;
  refresh: () => Promise<void>;
  apiRequest: ApiRequest;
}

/**
 * The listener's connection to one station: its snapshot, kept current by the
 * socket's notices and a slow poll, and the socket itself, which is what counts
 * this browser as a listener. The app shell holds one for the whole visit, so
 * it survives moving between pages; a different slug reconnects.
 *
 * [listening] is whether the listener is playing the station (snoozed counts)
 * and lets that show: it goes to the server on the socket when it connects and
 * whenever it changes, never on a timer, which a hidden tab slows down. The
 * server forgets it with the socket.
 */
export function useStationConnection(apiUrl: string, slug: string | null, listening = false): StationConnection {
  // The snapshot remembers which station it came from, so a switch never shows
  // the last station's state under the next one's name, even for one render.
  const [snapshot, setSnapshot] = useState<{ slug: string; station: StationSnapshot } | null>(null);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const reconnectTimer = useRef<number | undefined>(undefined);
  const capturedConnection = useRef(false);
  const currentSlug = useRef(slug);
  currentSlug.current = slug;
  const socketRef = useRef<WebSocket | null>(null);
  /** When the snapshot was last asked for, by a notice, the poll or a page. */
  const lastLoad = useRef(0);
  const listeningRef = useRef(listening);
  listeningRef.current = listening;

  const apiRequest = useCallback<ApiRequest>(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const response = await fetch(`${apiUrl}${path}`, {
        ...init,
        credentials: 'include',
        headers: {
          ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
          ...init?.headers,
        },
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const errorBody = body as ApiErrorBody | null;
        throw new ApiRequestError(
          errorBody?.error?.message ?? 'The radio server rejected the request.',
          response.status,
          errorBody?.error?.code ?? null,
          errorBody?.error?.detail,
        );
      }
      return body as T;
    },
    [apiUrl],
  );

  const refresh = useCallback(async () => {
    if (!slug) return;
    lastLoad.current = Date.now();
    try {
      const station = await apiRequest<StationSnapshot>(`/api/stations/${slug}`);
      // An answer that arrives after a switch belongs to the station left behind.
      if (currentSlug.current !== slug) return;
      setSnapshot({ slug, station });
      setLoadError(null);
    } catch (error) {
      if (currentSlug.current !== slug) return;
      if (error instanceof ApiRequestError && error.status >= 500) {
        captureClientException(error, { area: 'station_snapshot', status: error.status });
      }
      setLoadError(error instanceof Error ? error.message : 'The station could not be loaded.');
    } finally {
      if (currentSlug.current === slug) setLoading(false);
    }
  }, [apiRequest, slug]);

  useEffect(() => {
    if (!slug) return;
    setLoading(true);
    void refresh();
    // While the socket is open its notices bring every change, so the poll only
    // checks once a minute; while it is down, every 15 seconds.
    const fallbackPoll = window.setInterval(() => {
      const open = socketRef.current?.readyState === WebSocket.OPEN;
      if (!open || Date.now() - lastLoad.current >= 60_000) void refresh();
    }, 15_000);
    return () => window.clearInterval(fallbackPoll);
  }, [refresh, slug]);

  const station = snapshot && snapshot.slug === slug ? snapshot.station : null;
  useEffect(() => {
    if (!slug) return;
    let stopped = false;
    let socket: WebSocket | undefined;
    const wsUrl = createStationSocketUrl(apiUrl, {
      kind: 'station',
      station: slug,
      visitorId: getStationVisitorId(),
    });

    const connect = () => {
      socket = new WebSocket(wsUrl);
      socketRef.current = socket;
      socket.onopen = () => {
        setConnected(true);
        sendPresence(socket, listeningRef.current);
        if (!capturedConnection.current) {
          captureClientEvent('radio_session_connected');
          capturedConnection.current = true;
        }
      };
      socket.onmessage = () => void refresh();
      socket.onerror = () => socket?.close();
      socket.onclose = (event) => {
        if (stopped) return;
        setConnected(false);
        // 4404: the station does not exist, which retrying will not change.
        // A station deleted while it is open is closed with it, and the
        // snapshot then says so.
        if (event.code !== 4404) {
          reconnectTimer.current = window.setTimeout(connect, 2_000);
        } else {
          void refresh();
        }
      };
    };
    connect();

    return () => {
      stopped = true;
      setConnected(false);
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
      socket?.close();
      socketRef.current = null;
    };
  }, [apiUrl, refresh, slug]);

  useEffect(() => {
    if (socketRef.current) sendPresence(socketRef.current, listening);
  }, [listening]);

  return {
    slug,
    station,
    loading,
    connected,
    loadError,
    refresh,
    apiRequest,
  };
}

/** Tells the server whether this listener is listening, if the socket is open. */
export function sendPresence(socket: { readyState: number; send(data: string): void } | undefined, listening: boolean): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const message: StationClientMessage = { type: 'presence', listening };
  socket.send(JSON.stringify(message));
}
