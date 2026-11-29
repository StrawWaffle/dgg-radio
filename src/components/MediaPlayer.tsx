import { AlertTriangle, BellOff, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MediaProvider, QueueItem, TrackGenres } from '../shared/contracts';
import GenreTags from './TrackGenres';
import { useWheelStep, VOLUME_WHEEL_STEP } from './useWheelStep';

interface YouTubePlayer {
  playVideo(): void;
  /**
   * Undocumented in the current IFrame API reference but still implemented, and
   * the only way to switch captions off: no player parameter forces them off,
   * `cc_load_policy` only forces them on.
   */
  unloadModule?(module: string): void;
  /**
   * Also undocumented but implemented. Setting the caption track to an empty
   * object switches captions off where unloading alone does not: an uploader
   * who forces captions, or a viewer whose YouTube settings turn them on.
   */
  setOption?(module: string, option: string, value: unknown): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getIframe(): HTMLIFrameElement;
  setVolume(volume: number): void;
  mute(): void;
  unMute(): void;
  destroy(): void;
}

interface YouTubePlayerEvent {
  target: YouTubePlayer;
  data?: number;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement,
        options: {
          videoId: string;
          playerVars: Record<string, number | string>;
          events: {
            onReady: (event: YouTubePlayerEvent) => void;
            onError: (event: YouTubePlayerEvent) => void;
            onApiChange?: (event: YouTubePlayerEvent) => void;
            onAutoplayBlocked?: () => void;
          };
        },
      ) => YouTubePlayer;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface PlaybackController {
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  position(): Promise<number>;
  setVolume(volume: number): void;
  destroy(): void;
}

/**
 * YouTube's player will not stay unmuted at volume 0: setVolume(0) followed by
 * unMute() plays at volume 5, quiet but audible. So silence is its real mute,
 * and any other volume is set before unmuting.
 */
function applyYouTubeVolume(player: YouTubePlayer, volume: number) {
  if (volume === 0) {
    player.mute();
    return;
  }
  player.setVolume(volume);
  player.unMute();
}

let youtubeApiPromise: Promise<void> | undefined;
function loadYouTubeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  youtubeApiPromise ??= new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve();
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => reject(new Error('YouTube player failed to load.'));
    document.head.append(script);
  });
  return youtubeApiPromise;
}

let soundCloudApiPromise: Promise<void> | undefined;
function loadSoundCloudApi(): Promise<void> {
  if (window.SC?.Widget) return Promise.resolve();
  soundCloudApiPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://w.soundcloud.com/player/api.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('SoundCloud player failed to load.'));
    document.head.append(script);
  });
  return soundCloudApiPromise;
}

function formatTime(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safeSeconds / 60);
  return `${minutes}:${String(safeSeconds % 60).padStart(2, '0')}`;
}

interface MediaPlayerProps {
  current: QueueItem | null;
  /** What the track is, where anyone knows. The overlays deliberately omit it. */
  genres?: TrackGenres | null;
  serverTime: string | null;
  embedded?: boolean;
  /** Leave YouTube's own caption preference alone. Off hides them outright. */
  captions?: boolean;
  /** For the overlay: cover the video with its artwork while YouTube's end screens could show. */
  hideEndScreens?: boolean;
  /** Says so while nothing plays, instead of inviting the first request. */
  offAir?: boolean;
  /**
   * A bar along the bottom of the window instead of the full panel, for the
   * pages that are not the station. Only CSS changes: the provider's iframe
   * stays where it is in the document, because moving it would reload it.
   */
  compact?: boolean;
  /** Shown in the compact bar: the way back to the station. */
  stationLink?: ReactNode;
  /** Shown beside the volume on the full panel, such as the video size. */
  controls?: ReactNode;
  /**
   * Silent for now without touching the listener's volume or mute, while a
   * search preview plays. The station keeps playing in step underneath.
   */
  silenced?: boolean;
  /**
   * The volume, 0 to 100, for an embed with a volume control of its own.
   * Without it an embedded player plays at full volume.
   */
  volume?: number;
  onListeningStarted?: (provider: MediaProvider) => void;
  onPlayerError?: (message: string, provider: MediaProvider | undefined, errorCode?: number) => void;
}

const PLAYER_STATE_KEY = 'dgg-radio.player';

/** How long to give a restored player to actually start before giving up on it. */
const AUTOPLAY_GRACE_MS = 3_000;

/** Where unmuting a slider left at zero goes back to. */
const UNMUTED_FALLBACK_VOLUME = 50;

/** How often to switch YouTube's captions off again while a track plays. */
const CAPTION_CHECK_MS = 2_000;

/**
 * How long before the end of a YouTube track the overlay player covers the
 * video. YouTube shows end screens in the last 5 to 20 seconds, at the
 * uploader's choice, and has no parameter to turn them off; the artwork shows
 * instead for that long. The audio carries on underneath.
 */
export const END_SCREEN_SECONDS = 20;

interface StoredPlayerState {
  listening: boolean;
  /** The volume to play at when not muted, kept through a mute so unmuting goes back to it. */
  volume: number;
  muted: boolean;
}

/**
 * Playback preferences are per listener, not part of the station, so they live in
 * this browser. Reads and writes are guarded: a private window or blocked site
 * data throws, and the player has to work anyway.
 */
function readPlayerState(): StoredPlayerState | null {
  try {
    const raw = window.localStorage.getItem(PLAYER_STATE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { listening, volume, muted } = parsed as Partial<StoredPlayerState>;
    if (typeof volume !== 'number' || Number.isNaN(volume)) return null;
    return {
      listening: listening === true,
      volume: Math.min(100, Math.max(0, volume)),
      muted: muted === true,
    };
  } catch {
    return null;
  }
}

const SNOOZED_KEY = 'dgg-radio.snoozed';

/**
 * A snooze lasts one track, so it is kept for this tab only, where a reload
 * mid-track does not bring the song back. It is a queue item id, and stops
 * mattering the moment another item plays.
 */
function readSnoozed(): string | null {
  try {
    return window.sessionStorage.getItem(SNOOZED_KEY);
  } catch {
    return null;
  }
}

function writeSnoozed(queueItemId: string | null): void {
  try {
    if (queueItemId) window.sessionStorage.setItem(SNOOZED_KEY, queueItemId);
    else window.sessionStorage.removeItem(SNOOZED_KEY);
  } catch {
    // The snooze still holds for as long as the page stays open.
  }
}

function writePlayerState(state: StoredPlayerState): void {
  try {
    window.localStorage.setItem(PLAYER_STATE_KEY, JSON.stringify(state));
  } catch {
    // Preferences simply do not persist here.
  }
}

export default function MediaPlayer({
  current,
  genres,
  serverTime,
  embedded = false,
  captions = true,
  hideEndScreens = false,
  offAir = false,
  compact = false,
  stationLink,
  controls,
  silenced = false,
  volume: volumeOverride,
  onListeningStarted,
  onPlayerError,
}: MediaPlayerProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<PlaybackController | null>(null);
  const [listening, setListening] = useState(embedded);
  const [volume, setVolume] = useState(embedded ? 100 : 80);
  const [muted, setMuted] = useState(false);
  /** What the slider shows: nothing while muted, the chosen volume otherwise. */
  const audibleVolume = muted ? 0 : volume;
  /** What the provider is told, which a preview silences too. */
  const providerVolume = silenced ? 0 : (volumeOverride ?? audibleVolume);
  /** For a player that becomes ready after the volume last changed. */
  const providerVolumeRef = useRef(providerVolume);
  providerVolumeRef.current = providerVolume;
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [playerError, setPlayerError] = useState<string | null>(null);
  /**
   * The queue item this listener snoozed. Matching the item rather than the
   * track means the next play of the same song is a new item and plays.
   */
  const [snoozedId, setSnoozedId] = useState<string | null>(null);
  const snoozed = !embedded && current !== null && snoozedId === current.id;
  useEffect(() => {
    if (!embedded) setSnoozedId(readSnoozed());
  }, [embedded]);
  const toggleSnooze = () => {
    const next = snoozed ? null : (current?.id ?? null);
    setSnoozedId(next);
    writeSnoozed(next);
  };
  /**
   * Set while listening is resuming from storage rather than from a click, and
   * cleared once the browser has either started playing or refused to.
   */
  const restoredWithoutGesture = useRef(false);
  /** Guards the mount, and any change that is not the listener's own choice. */
  const skipWrite = useRef(true);

  const serverOffset = useMemo(
    () => (serverTime ? new Date(serverTime).getTime() - Date.now() : 0),
    [serverTime],
  );

  const desiredPosition = () => {
    if (!current?.startedAt) return 0;
    return Math.max(0, (Date.now() + serverOffset - new Date(current.startedAt).getTime()) / 1_000);
  };

  const reportPlayerError = (message: string, errorCode?: number) => {
    setPlayerError(message);
    onPlayerError?.(message, current?.media.provider, errorCode);
  };

  /**
   * A browser is entitled to refuse audio that no one asked for. That is not an
   * error worth showing: drop back to the paused state as though the page had
   * loaded that way. The stored preference is left alone, so a browser that
   * later comes to trust the site will resume on its own.
   */
  const autoplayRefused = () => {
    if (!restoredWithoutGesture.current) return false;
    restoredWithoutGesture.current = false;
    skipWrite.current = true;
    setListening(false);
    return true;
  };

  const toggleListening = () => {
    restoredWithoutGesture.current = false;
    // Pressing play means hearing it, snoozed or not.
    if (!listening && snoozedId) {
      setSnoozedId(null);
      writeSnoozed(null);
    }
    setListening((value) => {
      const next = !value;
      if (next && current) {
        onListeningStarted?.(current.media.provider);
      }
      return next;
    });
  };

  // Restore after mount rather than in the initial state, so the server-rendered
  // markup and the first client render agree.
  useEffect(() => {
    if (embedded) return;
    const stored = readPlayerState();
    if (!stored) return;
    setVolume(stored.volume);
    setMuted(stored.muted);
    if (stored.listening) {
      restoredWithoutGesture.current = true;
      setListening(true);
    }
  }, [embedded]);

  useEffect(() => {
    if (embedded) return;
    if (skipWrite.current) {
      skipWrite.current = false;
      return;
    }
    writePlayerState({ listening, volume, muted });
  }, [embedded, listening, volume, muted]);

  useEffect(() => {
    const timer = window.setInterval(() => setElapsedSeconds(desiredPosition()), 500);
    setElapsedSeconds(desiredPosition());
    return () => window.clearInterval(timer);
  }, [current?.id, current?.startedAt, serverOffset]);

  useEffect(() => {
    controllerRef.current?.setVolume(providerVolume);
  }, [providerVolume]);

  /**
   * Muting keeps the volume to come back to. A slider dragged all the way down
   * counts as muted too, and unmuting that goes back to a sensible level
   * rather than to silence.
   */
  const toggleMute = () => {
    if (muted || volume === 0) {
      setMuted(false);
      if (volume === 0) setVolume(UNMUTED_FALLBACK_VOLUME);
    } else {
      setMuted(true);
    }
  };
  const silent = muted || volume === 0;

  /** The wheel over the slider moves it ten at a time, from what it shows. */
  const volumeSliderRef = useRef<HTMLInputElement>(null);
  useWheelStep(volumeSliderRef, (direction) => {
    setVolume(Math.min(100, Math.max(0, audibleVolume + direction * VOLUME_WHEEL_STEP)));
    setMuted(false);
  });

  useEffect(() => {
    const mount = mountRef.current;
    // A snoozed track has no player at all; the next track builds one as usual.
    if (!mount || !current || !listening || snoozed) return;
    let cancelled = false;
    let syncTimer: number | undefined;
    let captionTimer: number | undefined;
    setPlayerError(null);

    /**
     * YouTube has no parameter that forces captions off, so the caption module
     * is unloaded instead. Unloading a module that is not loaded does nothing,
     * so this is safe to call as often as it needs to be.
     */
    const hideCaptions = (player: YouTubePlayer) => {
      if (captions) return;
      try {
        player.setOption?.('captions', 'track', {});
        player.unloadModule?.('captions');
        player.unloadModule?.('cc');
      } catch {
        // Nothing to unload. A later call will catch the module when it lands.
      }
    };

    /**
     * The module can appear at any point in playback, not only the first
     * seconds, and onApiChange is not dependable about announcing it: OBS
     * starts playing before the page would in an ordinary browser, and the one
     * change event can arrive before the captions exist. A track tested in
     * headless Edge had them back a minute in. So ask every few seconds for as
     * long as the track plays; it costs nothing when they are already off.
     */
    const keepCaptionsHidden = (player: YouTubePlayer) => {
      if (captions) return;
      captionTimer = window.setInterval(() => hideCaptions(player), CAPTION_CHECK_MS);
    };

    const sync = async () => {
      const controller = controllerRef.current;
      if (!controller) return;
      if (embedded) controller.play();
      const desired = desiredPosition();
      const actual = await controller.position();
      if (Math.abs(desired - actual) > 2.5) controller.seek(desired);
    };

    const createPlayer = async () => {
      try {
        if (current.media.provider === 'youtube') {
          await loadYouTubeApi();
          if (cancelled || !window.YT) return;
          const target = document.createElement('div');
          mount.replaceChildren(target);
          const player = new window.YT.Player(target, {
            videoId: current.media.providerMediaId,
            playerVars: {
              autoplay: 1,
              controls: 0,
              disablekb: 1,
              playsinline: 1,
              rel: 0,
              // No annotations. End screens have no switch at all (END_SCREEN_SECONDS).
              iv_load_policy: 3,
              origin: window.location.origin,
              ...(captions ? {} : { cc_load_policy: 0 }),
            },
            events: {
              onReady: ({ target: readyPlayer }) => {
                readyPlayer.getIframe().allow = 'autoplay; encrypted-media';
                applyYouTubeVolume(readyPlayer, providerVolumeRef.current);
                hideCaptions(readyPlayer);
                keepCaptionsHidden(readyPlayer);
                readyPlayer.seekTo(desiredPosition(), true);
                readyPlayer.playVideo();
              },
              // Fired whenever a module appears, which is when the caption
              // module can actually be unloaded.
              onApiChange: ({ target: changedPlayer }) => hideCaptions(changedPlayer),
              onError: ({ data }) => {
                reportPlayerError(`YouTube playback failed${data ? ` with error ${data}` : ''}.`, data);
              },
              onAutoplayBlocked: () => {
                if (!autoplayRefused()) reportPlayerError('YouTube blocked automatic playback.');
              },
            },
          });
          controllerRef.current = {
            play: () => player.playVideo(),
            pause: () => player.pauseVideo(),
            seek: (seconds) => player.seekTo(seconds, true),
            position: async () =>
              typeof player.getCurrentTime === 'function' ? player.getCurrentTime() || 0 : 0,
            setVolume: (nextVolume) => applyYouTubeVolume(player, nextVolume),
            destroy: () => player.destroy(),
          };
        } else {
          await loadSoundCloudApi();
          if (cancelled || !window.SC) return;
          const iframe = document.createElement('iframe');
          iframe.title = `SoundCloud player for ${current.media.title}`;
          iframe.allow = 'autoplay';
          iframe.src = `https://w.soundcloud.com/player/?url=${encodeURIComponent(current.media.canonicalUrl)}&auto_play=${embedded}&hide_related=true&show_comments=false&show_user=true&show_reposts=false&visual=true`;
          mount.replaceChildren(iframe);
          const widget = window.SC.Widget(iframe);
          const events = window.SC.Widget.Events;
          widget.bind(events.READY, () => {
            widget.setVolume(providerVolumeRef.current);
            widget.seekTo(desiredPosition() * 1_000);
            widget.play();
          });
          widget.bind(events.ERROR, () => reportPlayerError('SoundCloud playback failed.'));
          controllerRef.current = {
            play: () => widget.play(),
            pause: () => widget.pause(),
            seek: (seconds) => widget.seekTo(seconds * 1_000),
            position: () =>
              new Promise((resolve) => widget.getPosition((milliseconds) => resolve(milliseconds / 1_000))),
            setVolume: (nextVolume) => widget.setVolume(nextVolume),
            destroy: () => {
              widget.unbind(events.READY);
              widget.unbind(events.ERROR);
              iframe.remove();
            },
          };
        }
        syncTimer = window.setInterval(() => void sync(), 10_000);

        // A refresh carries no user gesture, so the browser may refuse to start
        // audio. YouTube says so through onAutoplayBlocked; SoundCloud says
        // nothing, so the position has to be watched instead. Either way a
        // refusal drops back to the paused state rather than leaving a playing
        // indicator over silence.
        if (restoredWithoutGesture.current) {
          try {
            const before = (await controllerRef.current?.position()) ?? 0;
            await new Promise((resolve) => window.setTimeout(resolve, AUTOPLAY_GRACE_MS));
            if (cancelled) return;
            const after = (await controllerRef.current?.position()) ?? 0;
            if (after > before) restoredWithoutGesture.current = false;
            else autoplayRefused();
          } catch {
            // Could not tell. Leave playback alone rather than interrupting it.
            restoredWithoutGesture.current = false;
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'The player failed to load.';
        reportPlayerError(message);
      }
    };

    void createPlayer();
    return () => {
      cancelled = true;
      if (syncTimer) window.clearInterval(syncTimer);
      if (captionTimer) window.clearInterval(captionTimer);
      controllerRef.current?.destroy();
      controllerRef.current = null;
      mount.replaceChildren();
    };
  }, [captions, current?.id, embedded, listening, snoozed]);

  const duration = current?.media.durationSeconds ?? 0;
  const progress = duration > 0 ? Math.min(100, (elapsedSeconds / duration) * 100) : 0;

  if (embedded) {
    const provider = current?.media.provider ?? 'empty';
    const ending =
      hideEndScreens && provider === 'youtube' && duration > 0 && duration - elapsedSeconds <= END_SCREEN_SECONDS;
    return (
      <section className={`embed-media embed-media-${provider}`} aria-label="Synchronized player">
        <div
          className={`embed-media-stage${ending ? ' embed-media-ending' : ''}`}
          style={current?.media.thumbnailUrl ? { backgroundImage: `url(${current.media.thumbnailUrl})` } : undefined}
        >
          <div ref={mountRef} className="embed-media-provider" />
        </div>
      </section>
    );
  }

  return (
    <section
      className={`player-panel${compact ? ' player-compact' : ''}${current ? '' : ' player-idle'}`}
      aria-label="Now playing"
    >
      <div
        className="player-stage"
        style={current?.media.thumbnailUrl ? { backgroundImage: `url(${current.media.thumbnailUrl})` } : undefined}
      >
        <div ref={mountRef} className="player-embed" aria-hidden={!listening} />
        {!current && (
          <div className="player-empty">
            {offAir ? 'Off air.' : 'The station is quiet. Add the first track.'}
          </div>
        )}
        {current && !listening && (
          <button className="listen-button" type="button" onClick={toggleListening}>
            <Play size={20} fill="currentColor" />
            Start listening
          </button>
        )}
        {listening && snoozed && (
          <div className="player-snoozed" role="status">
            <p>
              <BellOff size={18} aria-hidden="true" /> Snoozed. The next track plays by itself.
            </p>
            <button type="button" onClick={toggleSnooze}>
              Play this one after all
            </button>
          </div>
        )}
      </div>

      {/* Directly under the video, edge to edge, with the times at its two ends. */}
      <div className="progress-track" aria-hidden="true">
        <div style={{ width: `${progress}%` }} />
      </div>
      <div className="time-row">
        <span>{formatTime(Math.min(elapsedSeconds, duration))}</span>
        <span>{formatTime(duration)}</span>
      </div>
      <div className="player-info">
        <div className="track-copy">
          <strong>{current?.media.title ?? 'Nothing playing'}</strong>
          <span>
            {current
              ? `${current.media.artist} · ${current.requestedBy ? `requested by ${current.requestedBy.username}` : 'requester hidden until the track ends'}`
              : offAir
                ? 'Requests open again when the station is back on air'
                : 'Queue a YouTube or SoundCloud link'}
          </span>
          {current && genres && (
            <span className="track-genre-line">
              <GenreTags genres={genres} />
            </span>
          )}
        </div>
        <div className="playback-controls">
          {current && (
            <button
              className="icon-button"
              type="button"
              aria-label={listening ? 'Stop listening' : 'Start listening'}
              onClick={toggleListening}
            >
              {listening ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
            </button>
          )}
          {current && listening && (
            <button
              className="icon-button snooze-button"
              type="button"
              aria-pressed={snoozed}
              aria-label={snoozed ? 'Play this track after all' : 'Snooze this track'}
              title={
                snoozed
                  ? 'Snoozed until the next track. Click to play this one after all.'
                  : 'Snooze this track: silent for you until the next one starts, which then plays by itself'
              }
              onClick={toggleSnooze}
            >
              <BellOff size={17} aria-hidden="true" />
            </button>
          )}
          <button
            className="icon-button mute-button"
            type="button"
            aria-label={silent ? 'Unmute' : 'Mute'}
            aria-pressed={silent}
            title={silent ? 'Unmute' : 'Mute'}
            onClick={toggleMute}
          >
            {silent ? <VolumeX size={17} aria-hidden="true" /> : <Volume2 size={17} aria-hidden="true" />}
          </button>
          <input
            ref={volumeSliderRef}
            className="volume"
            type="range"
            min="0"
            max="100"
            value={audibleVolume}
            aria-label="Volume"
            onChange={(event) => {
              setVolume(Number(event.target.value));
              setMuted(false);
            }}
          />
          {compact ? stationLink : controls}
        </div>
      </div>

      {playerError && (
        <p className="player-error" role="alert">
          <AlertTriangle size={16} /> {playerError} A moderator can skip the track if the error persists.
        </p>
      )}
    </section>
  );
}
