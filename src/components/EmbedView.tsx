import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { QueueItem } from '../shared/contracts';
import MediaPlayer from './MediaPlayer';
import { embedConnectionKind } from './stationSocket';
import { stationSlugFromSearch } from '../client/station';
import { MAIN_STATION_SLUG } from '../shared/stationConnection';
import { useStationSnapshot } from './useStationSnapshot';
import './EmbedView.css';

interface EmbedViewProps {
  apiUrl: string;
  mode: 'player' | 'playing' | 'queue';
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
              <img className="embed-queue-art" src={item.media.thumbnailUrl} alt="" />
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
 * count that goes up flashes briefly; the new key restarts the animation.
 */
function VoteCount({ kind, value }: { kind: 'up' | 'down'; value: number }) {
  const previous = useRef(value);
  const [pulses, setPulses] = useState(0);
  useEffect(() => {
    if (value > previous.current) setPulses((count) => count + 1);
    previous.current = value;
  }, [value]);

  return (
    <span key={pulses} className={`embed-vote embed-vote-${kind}${pulses ? ' embed-vote-pulse' : ''}`}>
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
          {' · '}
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

export default function EmbedView({ apiUrl, mode }: EmbedViewProps) {
  // A browser source names its station in its URL, like every other option.
  const [stationSlug] = useState(() =>
    typeof window === 'undefined' ? MAIN_STATION_SLUG : stationSlugFromSearch(window.location.search),
  );
  const { station } = useStationSnapshot(apiUrl, embedConnectionKind(mode), stationSlug);
  const [options] = useState(() => playingOptions(typeof window === 'undefined' ? '' : window.location.search));
  const current = station?.current ?? null;

  if (mode === 'player') {
    return (
      <main className="embed-root embed-player-root">
        <MediaPlayer
          current={current}
          serverTime={station?.serverTime ?? null}
          embedded
          captions={captionsRequested()}
        />
      </main>
    );
  }

  if (mode === 'queue') return <QueueEmbed queue={station?.queue ?? []} />;

  return <PlayingEmbed current={current} serverTime={station?.serverTime ?? null} options={options} />;
}
