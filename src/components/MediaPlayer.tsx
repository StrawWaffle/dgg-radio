import { AlertTriangle, BellOff, ChartSpline, ExternalLink, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import type { MediaProvider, QueueItem, TrackGenres } from '../shared/contracts';
import type { PlayerReport } from './listenEmbedProtocol';
import GenreTags from './TrackGenres';
import { providerName } from './TrackLinks';
import { useWheelStep, VOLUME_WHEEL_STEP } from './useWheelStep';
import { stageThumbnail } from '../client/thumbnails';
import VolumeBubble from './VolumeBubble';
import { curvedVolume, readVolumeCurve, writeVolumeCurve } from '../client/volumeCurve';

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
  /** Loads and plays another video in the same player, which is what lets a hidden tab move on. */
  loadVideoById(options: { videoId: string; startSeconds?: number }): void;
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
          videoId?: string;
          playerVars: Record<string, number | string>;
          events: {
            onReady: (event: YouTubePlayerEvent) => void;
            onError: (event: YouTubePlayerEvent) => void;
            onApiChange?: (event: YouTubePlayerEvent) => void;
            onAutoplayBlocked?: () => void;
            onStateChange?: (event: YouTubePlayerEvent) => void;
          };
        },
      ) => YouTubePlayer;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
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

/**
 * One provider's player, made once per listening session and handed each of
 * that provider's tracks in turn. Chrome does not start a video in a frame
 * that is new to a hidden tab until the tab is shown again, so a fresh
 * YouTube iframe per track left a background tab silent from the second track
 * on. A frame that has already played may start the next track while hidden.
 */
interface ProviderPlayer {
  provider: MediaProvider;
  /** Its place in the page, hidden while the other provider plays. */
  element: HTMLElement;
  /** Plays this track from where the station is in it. */
  load(item: QueueItem): void;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  position(): Promise<number>;
  setVolume(volume: number): void;
  destroy(): void;
}

/** What a player needs from the component, read when it acts rather than when it was made. */
interface PlayerHooks {
  captions: boolean;
  embedded: boolean;
  /** Where the station is in the track now, in seconds. */
  position(): number;
  volume(): number;
  error(message: string, errorCode?: number): void;
  autoplayBlocked(): void;
}

/** The players of one listening session, which ends when listening stops. */
interface PlayerSession {
  mount: HTMLElement;
  players: Partial<Record<MediaProvider, Promise<ProviderPlayer>>>;
  closed: boolean;
}

/** A player whose session ended while it was still being made. */
class PlayerSessionClosed extends Error {}

/**
 * YouTube has no parameter that forces captions off, so the caption module
 * is unloaded instead. Unloading a module that is not loaded does nothing,
 * so this is safe to call as often as it needs to be.
 */
function hideCaptions(player: YouTubePlayer, captions: boolean) {
  if (captions) return;
  try {
    player.setOption?.('captions', 'track', {});
    player.unloadModule?.('captions');
    player.unloadModule?.('cc');
  } catch {
    // Nothing to unload. A later call will catch the module when it lands.
  }
}

/** The IFrame API's state for a video that is playing. */
const YOUTUBE_PLAYING = 1;

/** How long a warm-up may take to start before it is given up. */
const WARM_UP_GIVE_UP_MS = 15_000;

/**
 * Played muted when no YouTube track is queued: "Me at the zoo", the first
 * video on YouTube, on its co-founder's channel since 2005.
 */
const WARM_UP_FALLBACK_VIDEO_ID = 'jNQXAC9IVRw';

/**
 * [warmUp] is a video to play muted for a moment as soon as the player is
 * ready, then pause, so that the frame has played before the tab is hidden.
 * It is for a session that starts on SoundCloud: without it, the first
 * YouTube track would start a frame that has never played, which Chrome
 * holds in a hidden tab. The player stays hidden throughout, the warm-up's
 * errors are not reported, and the first real track sets the listener's
 * volume, as every track does.
 */
async function createYouTubePlayer(
  element: HTMLElement,
  session: PlayerSession,
  hooks: PlayerHooks,
  warmUp: string | null = null,
): Promise<ProviderPlayer> {
  await loadYouTubeApi();
  const YT = window.YT;
  if (session.closed || !YT) throw new PlayerSessionClosed();
  return new Promise((resolve) => {
    const target = document.createElement('div');
    element.replaceChildren(target);
    let captionTimer: number | undefined;
    let warming = false;
    let warmUpTimer: number | undefined;
    const endWarmUp = (player: YouTubePlayer) => {
      if (!warming) return;
      warming = false;
      window.clearTimeout(warmUpTimer);
      player.pauseVideo();
    };
    new YT.Player(target, {
      playerVars: {
        controls: 0,
        disablekb: 1,
        playsinline: 1,
        rel: 0,
        // No annotations. End screens have no switch at all (END_SCREEN_SECONDS).
        iv_load_policy: 3,
        origin: window.location.origin,
        ...(hooks.captions ? {} : { cc_load_policy: 0 }),
      },
      events: {
        onReady: ({ target: player }) => {
          player.getIframe().allow = 'autoplay; encrypted-media';
          hideCaptions(player, hooks.captions);
          /**
           * The module can appear at any point in playback, not only the first
           * seconds, and onApiChange is not dependable about announcing it: OBS
           * starts playing before the page would in an ordinary browser, and the one
           * change event can arrive before the captions exist. A track tested in
           * headless Edge had them back a minute in. So ask every few seconds for as
           * long as the player lives; it costs nothing when they are already off.
           */
          if (!hooks.captions) {
            captionTimer = window.setInterval(() => hideCaptions(player, false), CAPTION_CHECK_MS);
          }
          if (warmUp) {
            warming = true;
            player.mute();
            player.loadVideoById({ videoId: warmUp, startSeconds: 0 });
            warmUpTimer = window.setTimeout(() => endWarmUp(player), WARM_UP_GIVE_UP_MS);
          }
          resolve({
            provider: 'youtube',
            element,
            load: (item) => {
              warming = false;
              window.clearTimeout(warmUpTimer);
              applyYouTubeVolume(player, hooks.volume());
              player.loadVideoById({ videoId: item.media.providerMediaId, startSeconds: hooks.position() });
              hideCaptions(player, hooks.captions);
            },
            play: () => player.playVideo(),
            pause: () => player.pauseVideo(),
            seek: (seconds) => player.seekTo(seconds, true),
            position: async () => player.getCurrentTime() || 0,
            setVolume: (volume) => applyYouTubeVolume(player, volume),
            destroy: () => {
              if (captionTimer) window.clearInterval(captionTimer);
              window.clearTimeout(warmUpTimer);
              player.destroy();
            },
          });
        },
        // Fired whenever a module appears, which is when the caption
        // module can actually be unloaded.
        onApiChange: ({ target: player }) => hideCaptions(player, hooks.captions),
        // The warm-up ends the moment it plays: a fraction of a second, muted.
        onStateChange: ({ target: player, data }) => {
          if (data === YOUTUBE_PLAYING) endWarmUp(player);
        },
        // The warm-up is not a track, so its troubles are not reported.
        onError: ({ target: player, data }) => {
          if (warming) {
            endWarmUp(player);
            return;
          }
          hooks.error(`YouTube playback failed${data ? ` with error ${data}` : ''}.`, data);
        },
        onAutoplayBlocked: () => {
          if (!warming) hooks.autoplayBlocked();
        },
      },
    });
  });
}

/** The widget's options. A load resets them, so every load repeats them. */
const SOUNDCLOUD_OPTIONS = {
  hide_related: true,
  show_comments: false,
  show_user: true,
  show_reposts: false,
  visual: true,
};

async function createSoundCloudPlayer(
  element: HTMLElement,
  session: PlayerSession,
  first: QueueItem,
  hooks: PlayerHooks,
): Promise<ProviderPlayer> {
  await loadSoundCloudApi();
  const SC = window.SC;
  if (session.closed || !SC) throw new PlayerSessionClosed();
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.title = `SoundCloud player for ${first.media.title}`;
    // Some tracks (major labels) come only as DRM-encrypted HLS: without encrypted-media
    // the widget says it plays but stays silent.
    iframe.allow = 'autoplay; encrypted-media';
    // The widget has no empty state, so it is made with the first track.
    const query = new URLSearchParams({ url: first.media.canonicalUrl, auto_play: String(hooks.embedded) });
    for (const [key, value] of Object.entries(SOUNDCLOUD_OPTIONS)) query.set(key, String(value));
    iframe.src = `https://w.soundcloud.com/player/?${query}`;
    element.replaceChildren(iframe);
    const widget = SC.Widget(iframe);
    const events = SC.Widget.Events;
    let loadedUrl = first.media.canonicalUrl;
    const start = () => {
      widget.setVolume(hooks.volume());
      widget.seekTo(hooks.position() * 1_000);
      widget.play();
    };
    widget.bind(events.ERROR, () => hooks.error('SoundCloud playback failed.'));
    // READY can come again after a load; resolving twice does nothing.
    widget.bind(events.READY, () =>
      resolve({
        provider: 'soundcloud',
        element,
        load: (item) => {
          iframe.title = `SoundCloud player for ${item.media.title}`;
          if (item.media.canonicalUrl === loadedUrl) {
            start();
            return;
          }
          loadedUrl = item.media.canonicalUrl;
          widget.load(loadedUrl, { ...SOUNDCLOUD_OPTIONS, auto_play: true, callback: start });
        },
        play: () => widget.play(),
        pause: () => widget.pause(),
        seek: (seconds) => widget.seekTo(seconds * 1_000),
        position: () => new Promise((done) => widget.getPosition((milliseconds) => done(milliseconds / 1_000))),
        setVolume: (volume) => widget.setVolume(volume),
        destroy: () => {
          widget.unbind(events.READY);
          widget.unbind(events.ERROR);
          iframe.remove();
        },
      }),
    );
  });
}

/** The first YouTube track waiting in a station's queue, to warm the YouTube player up with. */
export function nextYouTubeVideoId(queue: readonly QueueItem[] | undefined): string | null {
  return queue?.find((item) => item.media.provider === 'youtube')?.media.providerMediaId ?? null;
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
  /**
   * The video to warm the YouTube player up with when listening starts on
   * another provider: the next YouTube track queued, where there is one.
   */
  warmUpVideoId?: string | null;
  /** For a page that opened this one (window mode): the player's controls. */
  control?: Ref<PlayerControl>;
  /** Told whenever what the player would report changes. */
  onReport?: (report: PlayerReport) => void;
}

/**
 * The station player's controls for a page that opened it. Nothing here
 * carries a user gesture, so play is only an attempt the browser may refuse.
 */
export interface PlayerControl {
  play(): void;
  /** Pauses without closing the players, so play can start them again in a tab out of sight. */
  pause(): void;
  /** From 0 to 1, and unmutes. */
  setVolume(volume: number): void;
  snooze(): void;
  unsnooze(): void;
}

/** Chrome holds a new player in a tab out of sight until the tab is shown. */
const HIDDEN_START_REFUSED = 'The radio tab has to be shown once to start listening. Switch to it and press play.';
const AUTOPLAY_REFUSED = 'The browser didn’t let the radio start by itself. Press play on the radio page.';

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
  warmUpVideoId = null,
  control,
  onReport,
}: MediaPlayerProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<ProviderPlayer | null>(null);
  const [listening, setListening] = useState(embedded);
  /**
   * Paused from the page that opened this one: still listening, with the
   * players kept and paused, so resuming works in a tab out of sight, where a
   * new player would not start.
   */
  const [held, setHeld] = useState(false);
  const playing = listening && !held;
  /** Why the browser kept playback from starting, for the page that opened this one. */
  const [blocked, setBlocked] = useState<string | null>(null);
  const [volume, setVolume] = useState(embedded ? 100 : 70);
  const [muted, setMuted] = useState(false);
  /** What the slider shows: nothing while muted, the chosen volume otherwise. */
  const audibleVolume = muted ? 0 : volume;
  /** Whether the slider follows loudness (client/volumeCurve.ts). Read after mount, like the volume. */
  const [volumeCurve, setVolumeCurve] = useState(true);
  useEffect(() => setVolumeCurve(readVolumeCurve()), []);
  const toggleVolumeCurve = () => {
    setVolumeCurve(!volumeCurve);
    writeVolumeCurve(!volumeCurve);
  };
  /** What the provider is told, which a preview silences too. */
  const chosenVolume = volumeOverride ?? audibleVolume;
  const providerVolume = silenced ? 0 : volumeCurve ? curvedVolume(chosenVolume) : chosenVolume;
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
    setHeld(false);
    setBlocked(AUTOPLAY_REFUSED);
    return true;
  };

  const startListening = () => {
    setBlocked(null);
    // Pressing play means hearing it, snoozed or not.
    if (snoozedId) {
      setSnoozedId(null);
      writeSnoozed(null);
    }
    if (held) setHeld(false);
    else setListening(true);
    if (current) onListeningStarted?.(current.media.provider);
  };

  const toggleListening = () => {
    restoredWithoutGesture.current = false;
    if (!playing) {
      startListening();
      return;
    }
    setListening(false);
    setHeld(false);
  };

  useImperativeHandle(control, () => ({
    play: () => {
      if (playing) return;
      if (!listening && document.visibilityState === 'hidden') {
        setBlocked(HIDDEN_START_REFUSED);
        return;
      }
      // Watched like a restored session: a refusal drops back to paused and says why.
      restoredWithoutGesture.current = true;
      startListening();
    },
    pause: () => {
      if (playing) setHeld(true);
    },
    setVolume: (next) => {
      setVolume(Math.round(Math.min(1, Math.max(0, next)) * 100));
      setMuted(false);
    },
    snooze: () => {
      if (!current) return;
      setSnoozedId(current.id);
      writeSnoozed(current.id);
    },
    unsnooze: () => {
      if (!snoozed) return;
      setSnoozedId(null);
      writeSnoozed(null);
    },
  }));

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
    // Paused from the opener counts as stopped: a reload should not start it again.
    writePlayerState({ listening: playing, volume, muted });
  }, [embedded, playing, volume, muted]);

  useEffect(() => {
    const timer = window.setInterval(() => setElapsedSeconds(desiredPosition()), 500);
    setElapsedSeconds(desiredPosition());
    return () => window.clearInterval(timer);
  }, [current?.id, current?.startedAt, serverOffset]);

  useEffect(() => {
    controllerRef.current?.setVolume(providerVolume);
  }, [providerVolume]);

  const report: PlayerReport = {
    listening: playing,
    snoozed,
    volume: audibleVolume,
    muted,
    error: blocked ?? playerError,
    blocked: blocked !== null,
  };
  useEffect(() => {
    onReport?.(report);
  }, [playing, snoozed, audibleVolume, muted, blocked, playerError]);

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

  /** Read by the players when they act, so they never act on a render gone by. */
  const hooksRef = useRef({ position: desiredPosition, error: reportPlayerError });
  hooksRef.current = { position: desiredPosition, error: reportPlayerError };
  const sessionRef = useRef<PlayerSession | null>(null);
  /** Read when a session starts; a new track does not start one. */
  const startRef = useRef({ provider: current?.media.provider, warmUpVideoId });
  startRef.current = { provider: current?.media.provider, warmUpVideoId };

  const playerHooks = (): PlayerHooks => ({
    captions,
    embedded,
    position: () => hooksRef.current.position(),
    volume: () => providerVolumeRef.current,
    error: (message, errorCode) => hooksRef.current.error(message, errorCode),
    autoplayBlocked: () => {
      if (!autoplayRefused()) hooksRef.current.error('YouTube blocked automatic playback.');
    },
  });
  /** A place for a provider's player, hidden until a track of its own shows it. */
  const playerElement = (session: PlayerSession) => {
    const element = document.createElement('div');
    element.hidden = true;
    session.mount.append(element);
    return element;
  };

  // A listening session. The players it makes last until listening stops.
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !listening) return;
    const session: PlayerSession = { mount, players: {}, closed: false };
    sessionRef.current = session;

    // Starting on anything but YouTube, the YouTube player is made now, while
    // the tab is in sight, and plays a moment of something muted, so that the
    // first YouTube track can start even after the tab is hidden.
    const start = startRef.current;
    if (start.provider !== 'youtube') {
      const warming = createYouTubePlayer(
        playerElement(session),
        session,
        playerHooks(),
        start.warmUpVideoId ?? WARM_UP_FALLBACK_VIDEO_ID,
      );
      session.players.youtube = warming;
      // The first YouTube track makes the player again, and reports it if that fails too.
      warming.catch(() => {
        if (session.players.youtube === warming) delete session.players.youtube;
      });
    }

    const sync = async () => {
      const controller = controllerRef.current;
      if (!controller) return;
      if (embedded) controller.play();
      const desired = hooksRef.current.position();
      const actual = await controller.position();
      if (Math.abs(desired - actual) > 2.5) controller.seek(desired);
    };
    const syncTimer = window.setInterval(() => void sync(), 10_000);

    return () => {
      session.closed = true;
      sessionRef.current = null;
      window.clearInterval(syncTimer);
      controllerRef.current = null;
      for (const player of Object.values(session.players)) {
        void player.then(
          (made) => made.destroy(),
          () => undefined,
        );
      }
      mount.replaceChildren();
    };
  }, [captions, embedded, listening]);

  // Each track goes to its provider's player, which is made the first time it is needed.
  useEffect(() => {
    const session = sessionRef.current;
    if (!session) return;
    const show = (element: HTMLElement | null) => {
      for (const child of session.mount.children) (child as HTMLElement).hidden = child !== element;
    };
    if (controllerRef.current && controllerRef.current.provider !== current?.media.provider) {
      controllerRef.current.pause();
      controllerRef.current = null;
    }
    // A snoozed track, or a pause from the opener, pauses the player rather
    // than closing it, so that the next track can still start in a tab that
    // is out of sight.
    if (!current || snoozed || held) {
      controllerRef.current?.pause();
      controllerRef.current = null;
      show(null);
      return;
    }

    let stale = false;
    setPlayerError(null);
    const item = current;
    const provider = item.media.provider;
    let made = session.players[provider];
    if (!made) {
      const element = playerElement(session);
      const hooks = playerHooks();
      made =
        provider === 'youtube'
          ? createYouTubePlayer(element, session, hooks)
          : createSoundCloudPlayer(element, session, item, hooks);
      session.players[provider] = made;
    }
    const pending = made;

    void (async () => {
      try {
        const player = await pending;
        if (stale || session.closed) return;
        show(player.element);
        player.load(item);
        controllerRef.current = player;

        // A refresh carries no user gesture, so the browser may refuse to start
        // audio. YouTube says so through onAutoplayBlocked; SoundCloud says
        // nothing, so the position has to be watched instead. Either way a
        // refusal drops back to the paused state rather than leaving a playing
        // indicator over silence.
        if (restoredWithoutGesture.current) {
          try {
            const before = await player.position();
            await new Promise((resolve) => window.setTimeout(resolve, AUTOPLAY_GRACE_MS));
            if (stale || session.closed) return;
            const after = await player.position();
            if (after > before) restoredWithoutGesture.current = false;
            else autoplayRefused();
          } catch {
            // Could not tell. Leave playback alone rather than interrupting it.
            restoredWithoutGesture.current = false;
          }
        }
      } catch (error) {
        if (session.closed) return;
        // A player that failed to load is made again for the next track.
        if (session.players[provider] === pending) delete session.players[provider];
        hooksRef.current.error(error instanceof Error ? error.message : 'The player failed to load.');
      }
    })();
    return () => {
      stale = true;
    };
  }, [captions, current?.id, embedded, listening, snoozed, held]);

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
          style={current?.media.thumbnailUrl ? { backgroundImage: `url(${stageThumbnail(current.media.thumbnailUrl)})` } : undefined}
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
        style={current?.media.thumbnailUrl ? { backgroundImage: `url(${stageThumbnail(current.media.thumbnailUrl)})` } : undefined}
      >
        <div ref={mountRef} className="player-embed" aria-hidden={!playing} />
        {!current && (
          <div className="player-empty">
            {offAir ? 'Off air.' : 'The station is quiet. Add the first track.'}
          </div>
        )}
        {current && !playing && (
          <button className="listen-button" type="button" onClick={toggleListening}>
            <Play size={20} fill="currentColor" />
            Start listening
          </button>
        )}
        {playing && snoozed && (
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
          <strong>
            {current ? (
              <a
                href={current.media.canonicalUrl}
                target="_blank"
                rel="noreferrer"
                title={`Open on ${providerName(current.media.provider)}`}
              >
                <span>{current.media.title}</span>
                <ExternalLink size={14} aria-hidden="true" />
              </a>
            ) : (
              'Nothing playing'
            )}
          </strong>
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
              aria-label={playing ? 'Stop listening' : 'Start listening'}
              onClick={toggleListening}
            >
              {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
            </button>
          )}
          {current && playing && (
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
          <span className="volume-bubble-anchor volume">
            <input
              ref={volumeSliderRef}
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
            <VolumeBubble slider={volumeSliderRef} value={audibleVolume} />
          </span>
          <button
            className="icon-button volume-curve-button"
            type="button"
            aria-pressed={volumeCurve}
            aria-label="Volume follows loudness"
            title={
              volumeCurve
                ? 'Volume follows loudness: half way is much quieter, with more room at the quiet end. Click for a straight volume.'
                : 'Straight volume: half way is only a little quieter. Click to make the volume follow loudness.'
            }
            onClick={toggleVolumeCurve}
          >
            <ChartSpline size={17} aria-hidden="true" />
          </button>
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
