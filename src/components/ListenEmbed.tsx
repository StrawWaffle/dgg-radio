import { AlertTriangle, ExternalLink, Pause, Play, RotateCw, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CHANNEL, type EmbedChannelMessage } from '../client/embedSignIn';
import { stationPath, stationSlugFromSearch } from '../client/station';
import { MAIN_STATION_SLUG } from '../shared/stationConnection';
import ListenCard from './ListenCard';
import MediaPlayer, { nextYouTubeVideoId } from './MediaPlayer';
import { useWheelStep, VOLUME_WHEEL_STEP } from './useWheelStep';
import {
  LISTEN_PROTOCOL_VERSION,
  allowedParentOrigins,
  readCommand,
  type ListenOutgoing,
  type ListenState,
  type ListenStatus,
} from './listenEmbedProtocol';
import { embedConnectionKind } from './stationSocket';
import { useStationSnapshot } from './useStationSnapshot';
import './ListenEmbed.css';
import VolumeBubble from './VolumeBubble';
import { stageThumbnail } from '../client/thumbnails';

const DEFAULT_VOLUME = 0.7;

/**
 * The station for another site to frame: silent until the listener presses
 * Listen live, then in step with everyone else and following the queue. The
 * framing page can read what is playing and set the volume through
 * listenEmbedProtocol.ts.
 */
export default function ListenEmbed({ apiUrl, base }: { apiUrl: string; base: string }) {
  const [stationSlug] = useState(() =>
    typeof window === 'undefined' ? MAIN_STATION_SLUG : stationSlugFromSearch(window.location.search),
  );
  const { station, error: stationError } = useStationSnapshot(
    apiUrl,
    embedConnectionKind('listen'),
    stationSlug,
  );
  const current = station?.current ?? null;

  const [listening, setListening] = useState(false);
  const [volume, setVolume] = useState(DEFAULT_VOLUME);
  const [muted, setMuted] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);
  /** Bumped by Retry, which builds the provider's player again. */
  const [attempt, setAttempt] = useState(0);

  // An error belongs to the track that raised it.
  useEffect(() => setPlayerError(null), [current?.id]);

  const state: ListenState =
    !station && stationError
      ? 'offline'
      : !station
        ? 'connecting'
        : !current
          ? 'idle'
          : !listening
            ? 'paused'
            : playerError
              ? 'error'
              : 'playing';
  const reconnecting = Boolean(station && stationError);

  const status: ListenStatus = useMemo(
    () => ({
      state,
      track: current
        ? { title: current.media.title, artist: current.media.artist, provider: current.media.provider }
        : null,
      volume,
      muted,
      listening,
      error: state === 'error' ? playerError : state === 'offline' ? stationError : null,
    }),
    [state, current?.id, volume, muted, listening, playerError, stationError],
  );

  const parentOrigins = useMemo(
    () =>
      typeof window === 'undefined' ? [] : allowedParentOrigins(document.referrer, import.meta.env.DEV),
    [],
  );

  /**
   * Sent to each allowed origin by name: the browser delivers it only to the
   * one the framing page is actually on, and drops the rest.
   */
  const post = (message: ListenOutgoing) => {
    if (window.parent === window) return;
    for (const origin of parentOrigins) window.parent.postMessage(message, origin);
  };
  const statusRef = useRef(status);
  statusRef.current = status;
  const stateMessage = (): ListenOutgoing => ({
    type: 'dgg-radio:state',
    version: LISTEN_PROTOCOL_VERSION,
    ...statusRef.current,
  });

  /** The framing page said it shows the Queue over its whole page (dgg-radio:host). */
  const hostsQueue = useRef(false);
  /** QUEUE on the strip: the framing page shows it, when it said it would; true when it was asked. */
  const openQueue = () => {
    if (!hostsQueue.current) return false;
    post({ type: 'dgg-radio:open-queue', version: LISTEN_PROTOCOL_VERSION, station: stationSlug });
    return true;
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const command = readCommand(event, window.parent === window ? null : window.parent, parentOrigins);
      if (!command) return;
      if (command.type === 'dgg-radio:set-volume') {
        setVolume(command.volume);
        setMuted(false);
      } else if (command.type === 'dgg-radio:pause') {
        setListening(false);
      } else if (command.type === 'dgg-radio:host') {
        hostsQueue.current = command.queue;
      } else {
        // Answered to the origin that asked, the only one allowed to hear it.
        (event.source as Window).postMessage(stateMessage(), event.origin);
      }
    };
    window.addEventListener('message', onMessage);
    post({ type: 'dgg-radio:ready', version: LISTEN_PROTOCOL_VERSION });
    return () => window.removeEventListener('message', onMessage);
  }, [parentOrigins]);

  // Only on a change worth showing; the position never ticks through here.
  useEffect(() => post(stateMessage()), [status]);

  // A search result's preview in the Queue (here, or over the framing page):
  // the station is silent for this listener while it plays, and plays on.
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => {
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel(CHANNEL);
    } catch {
      return;
    }
    channel.onmessage = (event: MessageEvent<EmbedChannelMessage>) => {
      if (event.data?.type === 'preview') setPreviewing(event.data.playing);
    };
    return () => channel.close();
  }, []);

  const listen = () => {
    setPlayerError(null);
    setAttempt((count) => count + 1);
    setListening(true);
  };
  const silent = muted || volume === 0;
  // The wheel over the slider, as on the station's own player.
  const volumeSliderRef = useRef<HTMLInputElement>(null);
  useWheelStep(volumeSliderRef, (direction) => {
    const shown = silent ? 0 : Math.round(volume * 100);
    setVolume(Math.min(100, Math.max(0, shown + direction * VOLUME_WHEEL_STEP)) / 100);
    setMuted(false);
  });
  const toggleMute = () => {
    if (silent) {
      setMuted(false);
      if (volume === 0) setVolume(DEFAULT_VOLUME);
    } else setMuted(true);
  };

  // The prerendered page knows no query string, so a named station's link
  // waits for the browser, as every other option read from the URL does.
  const [stationUrl, setStationUrl] = useState(stationPath(MAIN_STATION_SLUG));
  useEffect(() => setStationUrl(stationPath(stationSlug)), [stationSlug]);
  const message =
    state === 'offline'
      ? 'Can’t reach DGG Radio. Retrying…'
      : reconnecting
        ? 'Reconnecting…'
        : state === 'error'
          ? 'Can’t play this track here.'
          : state === 'connecting'
            ? 'Connecting…'
            : state === 'idle'
              ? listening
                ? 'Off air. The next track plays here when it starts.'
                : 'Off air.'
              : null;

  return (
    <main className="listen-root" aria-label="DGG Radio">
      <div
        className="listen-stage"
        style={current?.media.thumbnailUrl ? { backgroundImage: `url(${stageThumbnail(current.media.thumbnailUrl)})` } : undefined}
      >
        {listening && current && (
          <MediaPlayer
            key={attempt}
            current={current}
            serverTime={station?.serverTime ?? null}
            embedded
            captions={false}
            volume={muted ? 0 : Math.round(volume * 100)}
            silenced={previewing}
            onPlayerError={(text) => setPlayerError(text)}
            warmUpVideoId={nextYouTubeVideoId(station?.queue)}
          />
        )}
        {!listening && current && (
          <button className="listen-live" type="button" onClick={listen}>
            <Play size={22} fill="currentColor" aria-hidden="true" />
            Listen live
          </button>
        )}
      </div>

      <ListenCard
        apiUrl={apiUrl}
        base={base}
        stationSlug={stationSlug}
        trackId={current?.id ?? null}
        openQueue={openQueue}
      />

      <div className="listen-bar">
        <button
          className="listen-icon"
          type="button"
          aria-label={listening ? 'Pause' : 'Listen live'}
          title={listening ? 'Pause' : 'Listen live'}
          disabled={!listening && !current}
          onClick={listening ? () => setListening(false) : listen}
        >
          {listening ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
        </button>
        <div className="listen-copy" aria-live="polite">
          <strong>{current?.media.title ?? 'DGG Radio'}</strong>
          {message ? (
            <span
              className={state === 'error' || state === 'offline' ? 'listen-problem' : undefined}
              title={status.error ?? undefined}
            >
              {(state === 'error' || state === 'offline') && <AlertTriangle size={13} aria-hidden="true" />} {message}
            </span>
          ) : (
            <span>{current?.media.artist}</span>
          )}
        </div>
        {state === 'error' && (
          <button className="listen-icon" type="button" aria-label="Retry" title="Retry" onClick={listen}>
            <RotateCw size={17} />
          </button>
        )}
        <button
          className="listen-icon"
          type="button"
          aria-label={silent ? 'Unmute' : 'Mute'}
          aria-pressed={silent}
          title={silent ? 'Unmute' : 'Mute'}
          onClick={toggleMute}
        >
          {silent ? <VolumeX size={17} /> : <Volume2 size={17} />}
        </button>
        <span className="volume-bubble-anchor listen-volume">
          <input
            ref={volumeSliderRef}
            type="range"
            min="0"
            max="100"
            value={silent ? 0 : Math.round(volume * 100)}
            aria-label="Volume"
            onChange={(event) => {
              setVolume(Number(event.target.value) / 100);
              setMuted(false);
            }}
          />
          <VolumeBubble slider={volumeSliderRef} value={silent ? 0 : Math.round(volume * 100)} />
        </span>
        <a className="listen-icon" href={stationUrl} target="_blank" rel="noopener" aria-label="Open DGG Radio" title="Open DGG Radio">
          <ExternalLink size={17} />
        </a>
      </div>
    </main>
  );
}
