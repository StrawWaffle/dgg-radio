import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { QueueItem } from '../shared/contracts';
import MediaPlayer from './MediaPlayer';
import { embedConnectionKind } from './stationSocket';
import { stationSlugFromSearch } from '../client/station';
import { MAIN_STATION_SLUG } from '../shared/stationConnection';
import { useStationSnapshot } from './useStationSnapshot';
import './EmbedView.css';
import { smallThumbnail } from '../client/thumbnails';

interface EmbedViewProps {
  apiUrl: string;
  mode: 'player' | 'playing' | 'progress' | 'queue';
}

function formatTime(seconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safeSeconds / 60);
  return `${minutes}:${String(safeSeconds % 60).padStart(2, '0')}`;
}

function useElapsedSeconds(current: QueueItem | null, serverTime: string | null): number {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    if (!current?.startedAt) {
      setElapsedSeconds(0);
      return;
    }
    const serverOffset = serverTime ? new Date(serverTime).getTime() - Date.now() : 0;
    const startedAt = new Date(current.startedAt).getTime();
    const update = () => {
      const elapsed = (Date.now() + serverOffset - startedAt) / 1_000;
      setElapsedSeconds(Math.min(current.media.durationSeconds, Math.max(0, elapsed)));
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [current?.id, current?.startedAt, current?.media.durationSeconds, serverTime]);

  return elapsedSeconds;
}

function ScrollingText({ children, className }: { children: string; className: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLElement>(null);
  const [scrolling, setScrolling] = useState(false);

  useEffect(() => {
    const container = containerRef.current;
    const text = textRef.current;
    if (!container || !text) return;
    const measure = () => setScrolling(text.scrollWidth > container.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(text);
    return () => observer.disconnect();
  }, [children]);

  const style = {
    '--embed-scroll-duration': `${Math.max(14, children.length * 0.25)}s`,
  } as CSSProperties;

  return (
    <div ref={containerRef} className={`embed-scrolling-text ${className}`}>
      <div className={`embed-title-track${scrolling ? ' embed-title-track-scrolling' : ''}`} style={style}>
        <strong ref={textRef}>{children}</strong>
        {scrolling && <strong aria-hidden="true">{children}</strong>}
      </div>
    </div>
  );
}

function QueueEmbed({ queue }: { queue: QueueItem[] }) {
  return (
    <main className="embed-root embed-queue-root" aria-label="Upcoming queue">
      <ol className="embed-queue-list">
        {queue.map((item, index) => (
          <li className="embed-queue-item" key={item.id}>
            <span className="embed-queue-position">{index + 1}</span>
            {item.media.thumbnailUrl ? (
              <img className="embed-queue-art" src={smallThumbnail(item.media.thumbnailUrl)} alt="" />
            ) : (
              <span className="embed-queue-art embed-queue-art-empty" aria-hidden="true" />
            )}
            <div className="embed-queue-copy">
              <ScrollingText className="embed-queue-title">{item.media.title}</ScrollingText>
              <span>{item.media.artist} · {formatTime(item.media.durationSeconds)}</span>
              <span>{item.requestedBy ? `Requested by ${item.requestedBy.username}` : 'Requester hidden'}</span>
            </div>
          </li>
        ))}
      </ol>
    </main>
  );
}

/**
 * A vote count in its colour, the arrow kept so colour is not the only cue. A
 * count of zero stays in the plain text colour. A count that goes up flashes
 * briefly; the new key restarts the animation.
 */
function VoteCount({ kind, value }: { kind: 'up' | 'down'; value: number }) {
  const previous = useRef(value);
  const [pulses, setPulses] = useState(0);
  useEffect(() => {
    if (value > previous.current) setPulses((count) => count + 1);
    previous.current = value;
  }, [value]);

  return (
    <span key={pulses} className={`embed-vote${value > 0 ? ` embed-vote-${kind}` : ''}${pulses ? ' embed-vote-pulse' : ''}`}>
      {kind === 'up' ? '▲' : '▼'} {value}
    </span>
  );
}

export interface PlayingOptions {
  /** How big the lines under the title are, as a multiple of their default size. */
  metaScale: number;
  progress: boolean;
}

const META_SCALES: Record<string, number> = { small: 0.8, normal: 1, large: 1.25 };

/**
 * The now-playing card's options, from its URL like every other embed's:
 * `meta` is small, normal, large or a number from 0.5 to 2, and `progress=0`
 * hides the progress bar.
 */
export function playingOptions(search: string): PlayingOptions {
  const params = new URLSearchParams(search);
  const meta = params.get('meta') ?? 'normal';
  const number = Number(meta);
  const metaScale =
    META_SCALES[meta] ?? (meta.trim() !== '' && Number.isFinite(number) ? Math.min(2, Math.max(0.5, number)) : 1);
  return { metaScale, progress: params.get('progress') !== '0' };
}

function PlayingEmbed({
  current,
  serverTime,
  options,
}: {
  current: QueueItem | null;
  serverTime: string | null;
  options: PlayingOptions;
}) {
  const elapsedSeconds = useElapsedSeconds(current, serverTime);

  if (!current) return <main className="embed-root" aria-label="Nothing playing" />;

  const duration = current.media.durationSeconds;
  return (
    <main
      className="embed-root embed-playing-root"
      aria-live="polite"
      style={{ '--embed-meta-scale': options.metaScale } as CSSProperties}
    >
      {current.media.thumbnailUrl && (
        <img className="embed-playing-art" src={current.media.thumbnailUrl} alt="" />
      )}
      <div className="embed-playing-copy">
        <ScrollingText className="embed-playing-title">{current.media.title}</ScrollingText>
        <span className="embed-playing-artist">{current.media.artist}</span>
        <span className="embed-playing-meta">
          {current.requestedBy ? `Requested by ${current.requestedBy.username}` : 'Requester hidden'}
        </span>
        <span className="embed-playing-meta">
          <VoteCount kind="up" value={current.upvotes} />
          {' · '}
          <VoteCount kind="down" value={current.downvotes} />
        </span>
        <time>{formatTime(elapsedSeconds)} / {formatTime(duration)}</time>
        {options.progress && (
          // The same elapsed seconds the clock beside it shows, eased over the
          // half second between ticks. Keyed by the track, so a new one starts
          // from empty rather than sliding back.
          <div className="embed-progress" aria-hidden="true">
            <div
              key={current.id}
              className="embed-progress-fill"
              style={{ transform: `scaleX(${duration > 0 ? Math.min(1, elapsedSeconds / duration) : 0})` }}
            />
          </div>
        )}
      </div>
    </main>
  );
}

export interface ProgressOptions {
  /** Bar height in pixels. */
  height: number;
  /** A CSS colour: the station's accent, or a hex the streamer chose. */
  color: string;
  /** Where the "1:23 / 4:01" text goes, if anywhere. */
  time: 'left' | 'right' | 'none';
  /** How dark the unfilled part of the bar is, from 0 (clear) to 1. */
  track: number;
  /** With nothing playing: an empty bar, or nothing at all. */
  idle: 'empty' | 'hide';
}

const HEX_COLOUR = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * The progress bar source's options, from its URL like every other embed's:
 * `height` (2 to 80 px, 8 by default), `color` (a hex such as ff0080 or
 * #ff0080; the accent otherwise), `time` (left, right or none), `track` (0 to
 * 1, 0.35 by default) and `idle` (empty, or hide while nothing plays).
 */
export function progressOptions(search: string): ProgressOptions {
  const params = new URLSearchParams(search);
  const number = (name: string, fallback: number, min: number, max: number) => {
    const raw = params.get(name);
    const value = raw === null || raw.trim() === '' ? Number.NaN : Number(raw);
    return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  };
  const colour = params.get('color')?.trim() ?? '';
  const time = params.get('time');
  return {
    height: Math.round(number('height', 8, 2, 80)),
    color: HEX_COLOUR.test(colour) ? `#${colour.replace(/^#/, '')}` : 'var(--accent)',
    time: time === 'left' || time === 'right' ? time : 'none',
    track: number('track', 0.35, 0, 1),
    idle: params.get('idle') === 'hide' ? 'hide' : 'empty',
  };
}

/**
 * The progress bar on its own, for a streamer who wants it apart from the
 * now-playing card. The same elapsed seconds as the card's clock, eased
 * between ticks; keyed by the track, so a new one starts from empty.
 */
function ProgressEmbed({
  current,
  serverTime,
  options,
}: {
  current: QueueItem | null;
  serverTime: string | null;
  options: ProgressOptions;
}) {
  const elapsedSeconds = useElapsedSeconds(current, serverTime);
  if (!current && options.idle === 'hide') return <main className="embed-root" aria-label="Nothing playing" />;

  const duration = current?.media.durationSeconds ?? 0;
  const share = current && duration > 0 ? Math.min(1, elapsedSeconds / duration) : 0;
  const time = current && options.time !== 'none' && (
    <time className="embed-progress-time">
      {formatTime(elapsedSeconds)} / {formatTime(duration)}
    </time>
  );
  return (
    <main
      className={`embed-root embed-progress-root embed-progress-time-${options.time}`}
      aria-label={current ? `${current.media.title}, ${formatTime(elapsedSeconds)} of ${formatTime(duration)}` : 'Nothing playing'}
      style={
        {
          '--embed-progress-height': `${options.height}px`,
          '--embed-progress-colour': options.color,
          '--embed-progress-track': `rgba(0, 0, 0, ${options.track})`,
        } as CSSProperties
      }
    >
      {options.time === 'left' && time}
      <div className="embed-progress-bar">
        <div
          key={current?.id ?? 'idle'}
          className="embed-progress-bar-fill"
          style={{ transform: `scaleX(${share})` }}
        />
      </div>
      {options.time === 'right' && time}
    </main>
  );
}

/**
 * A stream overlay wants the video, not YouTube's subtitles, so the player
 * embed hides them unless the URL asks for them back. Read from the live URL
 * rather than the route, because these pages are prerendered and a query string
 * only exists in the browser.
 */
function captionsRequested(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('captions') === 'on';
}

/**
 * Experimental, opt-in with `?endcover=on`: covers the last seconds of a
 * YouTube video with its artwork, since YouTube offers no way to switch its
 * end screens off. Off by default, because it hides the end of every video.
 */
export function endScreensHidden(search: string): boolean {
  return new URLSearchParams(search).get('endcover') === 'on';
}

export default function EmbedView({ apiUrl, mode }: EmbedViewProps) {
  // A browser source names its station in its URL, like every other option.
  const [stationSlug] = useState(() =>
    typeof window === 'undefined' ? MAIN_STATION_SLUG : stationSlugFromSearch(window.location.search),
  );
  const { station } = useStationSnapshot(apiUrl, embedConnectionKind(mode), stationSlug);
  // Read after mount: the page is prerendered without a query string, and a
  // hydrated element keeps the server's attributes, so options read during the
  // first render would never reach an element that was already there.
  const [search, setSearch] = useState('');
  useEffect(() => setSearch(window.location.search), []);
  const options = useMemo(() => playingOptions(search), [search]);
  const progress = useMemo(() => progressOptions(search), [search]);
  const current = station?.current ?? null;

  if (mode === 'player') {
    return (
      <main className="embed-root embed-player-root">
        <MediaPlayer
          current={current}
          serverTime={station?.serverTime ?? null}
          embedded
          captions={captionsRequested()}
          hideEndScreens={endScreensHidden(search)}
        />
      </main>
    );
  }

  if (mode === 'queue') return <QueueEmbed queue={station?.queue ?? []} />;

  if (mode === 'progress') {
    return <ProgressEmbed current={current} serverTime={station?.serverTime ?? null} options={progress} />;
  }

  return <PlayingEmbed current={current} serverTime={station?.serverTime ?? null} options={options} />;
}
