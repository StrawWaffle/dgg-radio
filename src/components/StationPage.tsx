import {
  ArrowUpToLine,
  Ban,
  ChevronDown,
  ChevronUp,
  Clock3,
  Heart,
  Shuffle,
  ListMusic,
  RadioTower,
  ScrollText,
  Search,
  Settings,
  SkipForward,
  ThumbsDown,
  ThumbsUp,
  TriangleAlert,
  UserRound,
  X,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { captureClientException } from '../client/analytics';
import { DEFAULT_EMOTE, isPlaylistUrl } from '../shared/contracts';
import { userClass } from './flair';
import type {
  PublicRule,
  QueueItem,
  QueueMovePlan,
  QueueJobStart,
  StationSnapshot,
  StationStaff,
  StationUser,
  SearchResponse,
  SearchProvider,
  SearchResult,
  YouTubeSearchStatus,
} from '../shared/contracts';
import { moveItem, type MoveDestination } from './reorder';
import QueueRow from './QueueRow';
import { BlockDialog } from './PlayModeration';
import { formatDuration, waitingNote } from '../shared/duration';
import { availableInCountry } from '../shared/regions';
import MyQueue from './MyQueue';
import { stationPath } from '../client/station';
import SaveToPlaylistButton from './SaveToPlaylistButton';
import { usePlaylistLibrary } from './usePlaylistLibrary';
import { ApiRequestError, type StationConnection } from './useStationConnection';
import type { StationLayout } from './useStationLayout';
import { sitePath } from '../client/paths';
import { countryName, PreviewButton, PreviewPlayer, ProviderFilter, QualityMark, RegionMark } from './SearchTools';
import { useRequestPreferences } from './useRequestPreferences';
import { useRoomBelow } from './useRoomBelow';
import { useQueueSplit } from './useQueueSplit';
import { useToast } from './Toasts';
import { searchPath, youtubeSearchNote } from '../client/search';
import { smallThumbnail } from '../client/thumbnails';

interface StationPageProps {
  apiUrl: string;
  /** The shell's connection, already pointed at this station. */
  connection: StationConnection;
  /** How the listener has arranged the page; the shell applies it to the grid. */
  layout: Pick<StationLayout, 'upNextCollapsed' | 'setUpNextCollapsed' | 'myQueueCollapsed' | 'setMyQueueCollapsed'>;
}

interface BlockTarget {
  item: QueueItem;
  /** Set when the block came from the player rather than a queue row. */
  fromPlayer: boolean;
}

const STAFF_ROLES: Record<Exclude<StationStaff['role'], 'developer'>, string> = {
  owner: 'owner',
  coowner: 'co-owner',
  mod: 'mod',
  admin: 'site admin',
};

function StaffName({ user }: { user: StationUser }) {
  return (
    <a className={userClass(user, 'profile-link')} href={sitePath(`/profile/${encodeURIComponent(user.username)}`)}>
      {user.username}
    </a>
  );
}

/**
 * Who looks after the station, so a listener knows whom to tell when something
 * got through. Read when first opened, so a closed section costs nothing.
 */
function StaffSection({ apiUrl, slug }: { apiUrl: string; slug: string }) {
  const [staff, setStaff] = useState<StationStaff[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = () => {
    if (staff || failed) return;
    void fetch(`${apiUrl}/api/stations/${encodeURIComponent(slug)}/staff`)
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error())))
      .then((payload: { staff: StationStaff[] }) => setStaff(payload.staff))
      .catch(() => setFailed(true));
  };

  return (
    <details className="rules-section" onToggle={(event) => event.currentTarget.open && load()}>
      <summary>Moderators <ChevronDown size={16} /></summary>
      <div className="rules-content">
        <p>
          Did something get through that should not have? Whisper one of them in destiny.gg chat
          (<code>/w name</code>). They can hide a play from the history and block it.
        </p>
        {failed ? (
          <p>The list could not be loaded.</p>
        ) : !staff ? (
          <p>Loading…</p>
        ) : (
          <>
            <ul className="staff-list">
              {staff.map(({ user, role }) =>
                role === 'developer' ? null : (
                  <li key={user.id}>
                    <StaffName user={user} /> <span className="staff-role">{STAFF_ROLES[role]}</span>
                  </li>
                ),
              )}
            </ul>
            {staff.some(({ role }) => role === 'developer') && (
              <p>
                Problems with the site itself, or ideas for it:{' '}
                {staff
                  .filter(({ role }) => role === 'developer')
                  .map(({ user }, index) => (
                    <Fragment key={user.id}>
                      {index > 0 && ', '}
                      <StaffName user={user} />
                    </Fragment>
                  ))}
                , who makes DGG Radio. Not for moderation: ask a mod above.
              </p>
            )}
          </>
        )}
      </div>
    </details>
  );
}

function UserAvatar({ user }: { user: StationUser }) {
  return (
    <span className={userClass(user, 'avatar avatar-frame')} aria-hidden="true">
      {user.avatarUrl ? (
        <img src={user.avatarUrl} alt="" />
      ) : (
        <span className={`emote ${user.topEmote ?? DEFAULT_EMOTE}`} />
      )}
    </span>
  );
}

/**
 * The queued track of whoever is playing right now. They aren't really waiting
 * yet: their next turn comes after everyone else's, and anyone who joins in the
 * meantime goes in ahead of it, so it stays last and can't be moved.
 */
function onAirNextId(station: StationSnapshot): string | undefined {
  const currentRequesterId = station.current?.requestedBy?.id;
  if (!currentRequesterId) return undefined;
  return station.queue.find(({ requestedBy }) => requestedBy?.id === currentRequesterId)?.id;
}

/** Where the signed-in listener stands in the rotation, in a few words. */
/**
 * The station asking an idle seat holder "Keep my spot?" as their turn nears,
 * with the seconds left to answer. Once they run out the turn is passed over,
 * and the same button still puts them back in turn.
 */
export function StillHerePrompt({
  expiresAt,
  serverTime,
  busy,
  onAnswer,
}: {
  expiresAt: string;
  serverTime: string;
  busy: boolean;
  onAnswer: () => void;
}) {
  // The server's clock, so a fast or slow computer still counts the right seconds.
  const offset = useMemo(() => Date.parse(serverTime) - Date.now(), [serverTime]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const secondsLeft = Math.max(0, Math.ceil((Date.parse(expiresAt) - now - offset) / 1_000));
  return (
    <div className="still-here" role="status">
      <p>
        {secondsLeft > 0
          ? "It's almost your turn. Want to keep your spot?"
          : 'You seemed away, so your turn is being passed over. Want to keep your spot?'}
        {secondsLeft > 0 && <span className="still-here-seconds">{secondsLeft} s left</span>}
      </p>
      <button type="button" disabled={busy} onClick={onAnswer}>
        Keep my spot
      </button>
    </div>
  );
}

function seatStatus(station: StationSnapshot): string {
  if (!station.inQueue) return 'you are not in the queue';
  const meId = station.me?.id;
  if (station.current?.requestedBy?.id === meId) return 'you are playing now';
  const index = station.queue.findIndex(({ requestedBy }) => requestedBy?.id === meId);
  return index === -1 ? 'you are in the queue' : `you are in the queue at ${index + 1}`;
}

function canMoveStationItem(
  station: StationSnapshot,
  item: QueueItem,
  index: number,
  destination: MoveDestination,
): boolean {
  const lockedLastId = onAirNextId(station);
  if (item.id === lockedLastId) return false;
  const lastMovableIndex = station.queue.length - (lockedLastId ? 2 : 1);
  return destination === 'up' || destination === 'top'
    ? index > 0
    : index < lastMovableIndex;
}

/** Folds one section of the queue column down to its heading, or opens it again. */
function FoldButton({ folded, controls, name, onToggle }: { folded: boolean; controls: string; name: string; onToggle: () => void }) {
  const label = folded ? `Show ${name}` : `Fold ${name} away`;
  return (
    <button
      type="button"
      className="icon-button queue-collapse"
      aria-expanded={!folded}
      aria-controls={controls}
      aria-label={label}
      title={label}
      onClick={onToggle}
    >
      {folded ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
    </button>
  );
}

/**
 * The station's own page around the player: votes and moderation, requests,
 * the queue, the scores and the rules. The shell owns the connection and the
 * player, which sits in front of these in the same grid (`.station-layout`),
 * so this renders the main column's remainder and the queue column.
 */
export default function StationPage({ apiUrl, connection, layout }: StationPageProps) {
  const { apiRequest, refresh: refreshStation, station } = connection;
  const toast = useToast();
  const stationApi = `/api/stations/${connection.slug}`;
  const [busy, setBusy] = useState(false);
  const [requestUrl, setRequestUrl] = useState('');
  const { mode, setMode, provider, setProvider } = useRequestPreferences();
  const [searchQuery, setSearchQuery] = useState('');
  const queueColumn = useRef<HTMLElement>(null);
  useRoomBelow(queueColumn);
  useQueueSplit(queueColumn);
  /** The station's length limit, shown by the request box and checked against search results. */
  const maxDuration = station?.settings.maxDurationSeconds ?? null;
  const limit = maxDuration === null ? null : formatDuration(maxDuration);
  /** The lower limit while the queue is busy, when the station shares its limit among the queue. */
  const busyLimit =
    station && station.durationLimit.seconds < station.settings.maxDurationSeconds ? station.durationLimit : null;
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [youtubeStatus, setYoutubeStatus] = useState<YouTubeSearchStatus>('ok');
  const [blockTarget, setBlockTarget] = useState<BlockTarget | null>(null);
  const playlistLibrary = usePlaylistLibrary(
    apiUrl,
    station?.current ? [station.current.media.id] : [],
    Boolean(station?.me),
  );

  /**
   * Someone queued in another station is asked whether to bring their queue here,
   * with what this station would leave behind. Answers whether it moved.
   */
  const offerQueueMove = async (): Promise<boolean> => {
    const plan = await apiRequest<QueueMovePlan>(`${stationApi}/queue/move`);
    if (!plan.from) return false;
    const coming = plan.tracks.filter((track) => track.refused === null).length;
    const leaving = plan.tracks.filter((track) => track.refused !== null);
    const lines = [
      `You have ${plan.tracks.length} track${plan.tracks.length === 1 ? '' : 's'} waiting in ${plan.from.name}.`,
      `Move your queue here? ${coming} will come along. If you were in the queue there, you go to the back of this one.`,
      ...(leaving.length > 0
        ? ['', 'This station will not take:', ...leaving.map((track) => `• ${track.title}: ${track.refused}`)]
        : []),
    ];
    if (!window.confirm(lines.join('\n'))) return false;
    await apiRequest(`${stationApi}/queue/move`, { method: 'POST' });
    return true;
  };

  const [reveal, setReveal] = useState<{ id: string; at: number } | null>(null);
  const [searchingQueue, setSearchingQueue] = useState(false);

  /** Returns the response body on success and null on failure, so callers can read it. */
  const mutate = async <T,>(
    path: string,
    method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    body?: unknown,
  ): Promise<T | null> => {
    setBusy(true);
    const send = () =>
      apiRequest<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    try {
      let payload: T;
      try {
        payload = await send();
      } catch (error) {
        // A listener queues in one station; asking here is how they change which.
        if (!(error instanceof ApiRequestError && error.code === 'QUEUED_ELSEWHERE')) throw error;
        if (!(await offerQueueMove())) {
          toast(error.message);
          return null;
        }
        payload = await send();
      }
      await refreshStation();
      return payload;
    } catch (error) {
      if (error instanceof ApiRequestError && error.status >= 500) {
        captureClientException(error, { area: 'api_mutation', path, status: error.status });
      }
      toast(error instanceof Error ? error.message : 'The request failed.');
      // A second copy of a track in one's own queue: show where the first one is.
      if (error instanceof ApiRequestError && error.code === 'ALREADY_IN_YOUR_QUEUE' && error.detail.queueItemId) {
        layout.setMyQueueCollapsed(false);
        setReveal({ id: error.detail.queueItemId, at: Date.now() });
      }
      return null;
    } finally {
      setBusy(false);
    }
  };

  /** The pasted link, to the bottom of the listener's queue or, with `next`, the top: a playlist as one block in its order. */
  const submitRequest = async (next: boolean) => {
    const url = requestUrl.trim();
    if (!url) return;

    // One box for both: a playlist link takes the bulk path on its own.
    // It is added in the background; progress shows at the top of every page.
    if (isPlaylistUrl(url)) {
      const path = `${stationApi}/queue/playlist${next ? '?next=1' : ''}`;
      let started = await mutate<QueueJobStart>(path, 'POST', { url });
      if (started?.status === 'confirm') {
        if (!window.confirm("This playlist will use a large part of today's adding allowance. Add it anyway?")) return;
        started = await mutate<QueueJobStart>(`${path}${next ? '&' : '?'}confirm=1`, 'POST', { url });
      }
      if (started?.status === 'nothing') toast(started.message, 'info');
      if (started) setRequestUrl('');
      return;
    }
    if (await mutate(`${stationApi}/queue${next ? '?next=1' : ''}`, 'POST', { url })) setRequestUrl('');
  };

  const addSearchResult = async (result: SearchResult, next = false) => {
    if (await mutate(`${stationApi}/queue${next ? '?next=1' : ''}`, 'POST', { url: result.url })) {
      setResults((current) => current.filter((entry) => entry.url !== result.url));
    }
  };

  const runSearch = async (from: SearchProvider = provider) => {
    const query = searchQuery.trim();
    if (query.length < 2) return;
    setSearching(true);
    let status: number | null = null;
    try {
      const response = await fetch(`${apiUrl}${searchPath(query, from)}`, {
        credentials: 'include',
      });
      status = response.status;
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload?.error?.message ?? 'Search failed.');
      const answer = payload as SearchResponse;
      setResults(answer.results);
      setYoutubeStatus(answer.youtube);
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error('Search failed.');
      // An answer the station meant to give -- a rate limit, a query it rejected --
      // is not a fault worth a trace. A provider that failed or an API that
      // could not be reached is, and the query rides along because a replay
      // masks what people type and the search box is the one field that
      // explains the error.
      if (status === null || status >= 500) {
        captureClientException(error, { area: 'search', query, status });
      }
      toast(error.message);
      setResults([]);
      setYoutubeStatus('ok');
    } finally {
      setSearching(false);
    }
  };

  const vote = async (value: -1 | 1) => {
    if (!station?.current) return;
    const nextValue = station.current.myVote === value ? 0 : value;
    await mutate(`/api/queue/${station.current.id}/vote`, 'POST', { value: nextValue });
  };

  const askReason = (action: string): string | null => {
    const reason = window.prompt(`${action}. Give a short reason:`)?.trim();
    if (!reason) return null;
    if (reason.length < 3) {
      toast('The moderation reason must be at least three characters.');
      return null;
    }
    return reason;
  };

  const moveMyTracks = (ids: string[], to: number) => mutate('/api/queue/order', 'PATCH', { ids, to });

  const moveStationTrack = useCallback(
    async (item: QueueItem, destination: MoveDestination) => {
      const currentRequesterId = station?.current?.requestedBy?.id;
      const lockedLastId = station?.queue.find(
        ({ requestedBy }) => requestedBy?.id === currentRequesterId,
      )?.id;
      const orderedIds = moveItem(station?.queue ?? [], item.id, destination, lockedLastId);
      if (orderedIds) await mutate(`${stationApi}/queue/station-order`, 'PATCH', { orderedIds });
    },
    [station?.current?.requestedBy?.id, station?.queue, mutate],
  );

  const shuffleQueue = async () => {
    if (await mutate('/api/queue/shuffle', 'POST')) toast('Shuffled your queue', 'info');
  };

  const withdrawMyTracks = async (ids: string[]) => (await mutate('/api/queue/withdraw', 'POST', { ids })) !== null;

  const dismissNotice = async (queueItemId: string) => {
    await mutate(`/api/queue/${queueItemId}/notice`, 'DELETE');
  };

  const moderateQueueItem = async (action: 'remove' | 'block' | 'kick', item: QueueItem) => {
    if (action === 'block') {
      setBlockTarget({ item, fromPlayer: false });
      return;
    }
    if (action === 'kick') {
      const reason = askReason(`Kick ${item.requestedBy?.username ?? 'this listener'} from the queue`);
      if (reason) await mutate(`/api/queue/${item.id}/kick`, 'POST', { reason });
      return;
    }
    const reason = askReason(`Remove ${item.media.title}`);
    if (!reason) return;
    await mutate(`/api/queue/${item.id}/remove`, 'POST', { reason });
  };

  const confirmBlock = async (choice: {
    ruleIds: string[];
    entryType: 'track' | 'artist';
    note?: string;
  }) => {
    if (!blockTarget) return;
    const { item } = blockTarget;
    setBlockTarget(null);
    await mutate(`/api/queue/${item.id}/block`, 'POST', choice);
  };

  const skip = async () => {
    const reason = askReason('Skip the current track');
    if (reason) await mutate(`${stationApi}/current/skip`, 'POST', { reason });
  };

  /** The requester's own skip: no reason and no vote, only a check that they mean it. */
  const skipMine = async () => {
    if (!station?.current) return;
    if (!window.confirm(`Skip ${station.current.media.title}? It stops for everyone now.`)) return;
    await mutate(`/api/queue/${station.current.id}/skip`, 'POST');
  };

  const blockCurrent = () => {
    if (!station?.current) return;
    setBlockTarget({ item: station.current, fromPlayer: true });
  };

  /**
   * Makes this the station requests go to. With tracks waiting elsewhere that
   * is a queue move, asked about first; with none it just changes where the
   * next request from a playlist or the history lands.
   */
  const tuneIn = async () => {
    setBusy(true);
    try {
      const plan = await apiRequest<QueueMovePlan>(`${stationApi}/queue/move`);
      if (plan.from) {
        if (!(await offerQueueMove())) return;
      } else {
        await apiRequest(`${stationApi}/tune-in`, { method: 'PUT' });
      }
      await refreshStation();
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not tune in here.');
    } finally {
      setBusy(false);
    }
  };

  /** In or out of the rotation. Either way the listener keeps listening and keeps their queue. */
  const toggleQueue = async () => {
    await mutate(`${stationApi}/queue/seat`, station?.inQueue ? 'DELETE' : 'PUT');
  };

  /** "Keep my spot": counts as activity on the server, which closes the question. */
  const keepSpot = async () => {
    await mutate(`${stationApi}/queue/still-here`, 'POST');
  };

  const setOnAir = async (onAir: boolean) => {
    await mutate(`${stationApi}/on-air`, 'PUT', { onAir });
  };

  // Site admins come back as owners, so this is the station's own answer.
  const owner = station?.myStationRole === 'owner';
  // Co-owners run the station's settings and rules, so they get Manage too.
  const manager = owner || station?.myStationRole === 'coowner';
  const moderator = station?.myStationRole != null;

  return (
    <>
      <div className="main-column">
        <section className="now-controls">
          {/* Up, Down and Like: three equal buttons, each active state a colour, an icon and a word. */}
          <div className="vote-group" aria-label="Vote on the current track">
            <button
              className={`vote-button vote-up${station?.current?.myVote === 1 ? ' is-active' : ''}`}
              type="button"
              aria-pressed={station?.current?.myVote === 1}
              disabled={!station?.me || !station.current || busy}
              onClick={() => void vote(1)}
            >
              <ThumbsUp size={17} fill={station?.current?.myVote === 1 ? 'currentColor' : 'none'} />
              <span className="vote-word">Up</span>{' '}
              <span className="vote-count">{station?.current?.upvotes ?? 0}</span>
            </button>
            <button
              className={`vote-button vote-down${station?.current?.myVote === -1 ? ' is-active' : ''}`}
              type="button"
              aria-pressed={station?.current?.myVote === -1}
              disabled={!station?.me || !station.current || busy}
              onClick={() => void vote(-1)}
            >
              <ThumbsDown size={17} fill={station?.current?.myVote === -1 ? 'currentColor' : 'none'} />
              <span className="vote-word">Down</span>{' '}
              <span className="vote-count">{station?.current?.downvotes ?? 0}</span>
            </button>
            {station?.me && station.current ? (
              <SaveToPlaylistButton
                key={station.current.media.id}
                target={{
                  kind: 'media',
                  mediaId: station.current.media.id,
                  title: station.current.media.title,
                }}
                library={playlistLibrary}
              />
            ) : (
              // Signed out or nothing playing: the same control, waiting.
              <span className="save-playlist">
                <button type="button" className="save-playlist-button" disabled>
                  <Heart size={17} /> <span>Like</span>
                </button>
                <button type="button" className="save-playlist-more" disabled aria-label="Save to a playlist">
                  <ChevronDown size={15} />
                </button>
              </span>
            )}
          </div>
          {!station?.me && <span className="vote-hint">Sign in to vote</span>}
          {/* The server decides whose track it is; this only spares everyone else the button. */}
          {station?.me && station.current?.requestedBy?.id === station.me.id && (
            <button className="skip-mine" type="button" disabled={busy} onClick={() => void skipMine()}>
              <SkipForward size={16} /> Skip my song
            </button>
          )}
        </section>

        <section className="request-section">
          <div className="section-heading">
            <h2>Request a track</h2>
            {limit && (
              <span>
                Up to {limit} per track
                {busyLimit && (
                  <>
                    , {formatDuration(busyLimit.seconds)} with {busyLimit.people} in the queue
                  </>
                )}
              </span>
            )}
          </div>
          {station?.tunedStation && station.tunedStation.slug !== station.station.slug && (
            <p className="tuned-elsewhere">
              <span>
                Your requests from playlists and history go to{' '}
                <a href={stationPath(station.tunedStation.slug)}>{station.tunedStation.name}</a>.
              </span>
              <button type="button" disabled={busy} onClick={() => void tuneIn()}>
                <RadioTower size={15} /> Tune in here
              </button>
            </p>
          )}
          {station?.onAir === false && (
            <p className="off-air-note">
              This station is off air. Requests open again when it is back on air.
            </p>
          )}
          <div className="request-modes" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'link'}
              className={mode === 'link' ? 'mode-active' : ''}
              onClick={() => setMode('link')}
            >
              Paste a link
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'search'}
              className={mode === 'search' ? 'mode-active' : ''}
              onClick={() => setMode('search')}
            >
              Search YouTube + SoundCloud
            </button>
          </div>

          {mode === 'link' ? (
            <>
              <form
                className="request-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitRequest(false);
                }}
              >
                <label htmlFor="track-url">Track or playlist URL</label>
                <div>
                  <input
                    id="track-url"
                    type="url"
                    placeholder="https://www.youtube.com/watch?v=..."
                    value={requestUrl}
                    disabled={!station?.me || station.onAir === false || busy}
                    onChange={(event) => setRequestUrl(event.target.value)}
                  />
                  <button type="submit" disabled={!station?.me || station.onAir === false || !requestUrl.trim() || busy}>
                    {isPlaylistUrl(requestUrl.trim()) ? 'Import playlist' : 'Add to queue'}
                  </button>
                  <button
                    type="button"
                    className="add-next-button"
                    title={
                      isPlaylistUrl(requestUrl.trim())
                        ? 'Import next: the whole playlist, in order, to the top of your queue'
                        : 'Add next: to the top of your queue, to play on your next turn'
                    }
                    aria-label={isPlaylistUrl(requestUrl.trim()) ? 'Import playlist next' : 'Add next'}
                    disabled={!station?.me || station.onAir === false || !requestUrl.trim() || busy}
                    onClick={() => void submitRequest(true)}
                  >
                    <ArrowUpToLine size={16} />
                  </button>
                </div>
              </form>
              <p>
                A playlist or set link adds all of it to your queue, up to 5,000 tracks, in the
                background. Requests are
                checked for availability in {station?.settings.targetCountry ?? 'the playback region'},
                embedding, age restriction, and the length limit first.
              </p>
            </>
          ) : (
            <>
              <form
                className="request-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void runSearch();
                }}
              >
                <label htmlFor="track-search">Search YouTube or SoundCloud by title or artist</label>
                <div>
                  <input
                    id="track-search"
                    type="search"
                    placeholder="Boards of Canada"
                    value={searchQuery}
                    disabled={!station?.me || station.onAir === false || busy}
                    onChange={(event) => setSearchQuery(event.target.value)}
                  />
                  <button
                    type="submit"
                    disabled={!station?.me || searchQuery.trim().length < 2 || busy}
                  >
                    {searching ? 'Searching...' : 'Search'}
                  </button>
                </div>
              </form>
              <ProviderFilter
                value={provider}
                disabled={searching}
                onChange={(next) => {
                  setProvider(next);
                  // A search already made is asked again; otherwise this is the next one's filter.
                  if (searchQuery.trim().length >= 2 && results.length > 0) void runSearch(next);
                }}
              />
              {youtubeSearchNote(youtubeStatus, 'Use Paste a link instead.') && (
                <p className="search-note" role="status">
                  {youtubeSearchNote(youtubeStatus, 'Use Paste a link instead.')}
                </p>
              )}
              {results.length > 0 && (
                <ul className="search-results">
                  {results.map((result) => {
                    // The station would refuse it, so it is shown but cannot be added.
                    const tooLong = maxDuration !== null && result.durationSeconds > maxDuration;
                    const country = station?.settings.targetCountry;
                    const blockedIn =
                      country !== undefined && result.regions !== null && !availableInCountry(result.regions, country) ? country : null;
                    const blocked = blockedIn !== null;
                    // It can be added, but waits in the queue while the queue is busy.
                    const waits = !tooLong && busyLimit !== null && result.durationSeconds > busyLimit.seconds;
                    const refusal = tooLong
                      ? `Longer than this station's ${limit} limit`
                      : blockedIn
                        ? `Not available in ${countryName(blockedIn)}, where the station plays from`
                        : undefined;
                    const note = refusal ?? (waits ? waitingNote(busyLimit) : undefined);
                    return (
                    <li key={result.url} className={tooLong || blocked ? 'search-too-long' : undefined}>
                      {result.thumbnailUrl ? (
                        <img src={smallThumbnail(result.thumbnailUrl)} alt="" loading="lazy" />
                      ) : (
                        <span className="search-art-empty">
                          <ListMusic size={16} />
                        </span>
                      )}
                      <div className="search-copy">
                        <strong>{result.title}</strong>
                        <span>
                          <span className={`search-provider search-provider-${result.provider}`}>
                            {result.provider === 'youtube' ? 'YouTube' : 'SoundCloud'}
                          </span>{' '}
                          ·{' '}
                          {result.artist} · {formatDuration(result.durationSeconds)}{' '}
                          <QualityMark result={result} />
                          <RegionMark result={result} country={country} />
                          {tooLong && <span className="search-over-limit"> over the {limit} limit</span>}
                          {waits && (
                            <span className="search-waits" title={note}>
                              {' '}
                              ! over {formatDuration(busyLimit.seconds)} for now, waits
                            </span>
                          )}
                        </span>
                      </div>
                      <PreviewButton result={result} />
                      <button
                        type="button"
                        disabled={busy || tooLong || blocked}
                        title={note}
                        onClick={() => void addSearchResult(result)}
                      >
                        Add
                      </button>
                      <button
                        type="button"
                        className="add-next-button"
                        title={note ?? 'Add next: to the top of your queue, to play on your next turn'}
                        aria-label={`Add ${result.title} next`}
                        disabled={busy || tooLong || blocked}
                        onClick={() => void addSearchResult(result, true)}
                      >
                        <ArrowUpToLine size={16} />
                      </button>
                      <PreviewPlayer result={result} />
                    </li>
                    );
                  })}
                </ul>
              )}
              <p>
                Search YouTube and SoundCloud. Every result is checked before it joins your queue.
              </p>
            </>
          )}

          {blockTarget && (
      <BlockDialog
        subject={blockTarget.item.media}
        rules={(station?.rules ?? []).filter((rule) => station?.editableRuleIds.includes(rule.id))}
        busy={busy}
        onCancel={() => setBlockTarget(null)}
        onConfirm={(choice) => void confirmBlock(choice)}
      />
    )}

        </section>

        <section className="stats-section">
          <div className="section-heading">
            <h2>Top Jammers</h2>
            <span>
              All time here, by votes on played tracks ·{' '}
              {station && <a href={sitePath(`/stats?station=${encodeURIComponent(station.station.slug)}&section=jammers`)}>More stats</a>}
            </span>
          </div>
          {station?.selectorStats.length ? (
            <div className="stats-table-wrap">
              <table className="stats-table">
                <thead>
                  <tr><th>Jammer</th><th>Plays</th><th>Up</th><th>Down</th><th>Score</th></tr>
                </thead>
                <tbody>
                  {station.selectorStats.map((entry, index) => (
                    <tr key={entry.user.id}>
                      <td>
                        <span className="rank">{index + 1}</span>
                        <UserAvatar user={entry.user} />
                        <a
                          className={userClass(entry.user, 'profile-link')}
                          href={sitePath(`/profile/${encodeURIComponent(entry.user.username)}`)}
                        >
                          {entry.user.username}
                        </a>
                      </td>
                      <td>{entry.plays}</td>
                      <td>{entry.upvotes}</td>
                      <td>{entry.downvotes}</td>
                      <td className={entry.score > 0 ? 'positive-score' : entry.score < 0 ? 'negative-score' : ''}>
                        {entry.score > 0 ? '+' : ''}{entry.score}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="empty-copy">Scores appear after the first track receives votes.</p>
          )}
        </section>

        <details className="rules-section">
          <summary>Station rules <ChevronDown size={16} /></summary>
          <div className="rules-content">
            {station?.rules.length ? (
              <ol className="rule-list">
                {station.rules.map((rule) => (
                  <li key={rule.id}>
                    <strong>{rule.name}</strong>
                    {rule.station && (
                      <span className="rule-source">
                        from <a href={stationPath(rule.station.slug)}>{rule.station.name}</a>
                      </span>
                    )}
                    {rule.description && <p>{rule.description}</p>}
                  </li>
                ))}
              </ol>
            ) : (
              <p>No rules are switched on right now.</p>
            )}
          </div>
        </details>

        {station && <StaffSection apiUrl={apiUrl} slug={station.station.slug} />}

        {station && (
          <details className="rules-section" open>
            <summary>
              About this station <ChevronDown size={16} />
            </summary>
            <div className="rules-content">
              {station.settings.description
                .split(/\n{2,}/)
                .filter((paragraph) => paragraph.trim())
                .map((paragraph, index) => (
                  <p key={index}>{paragraph}</p>
                ))}
              <p>
                Tracks can be up to {formatDuration(station.settings.maxDurationSeconds)} long.
                {station.settings.shortestDurationSeconds > 0 && (
                  <>
                    {' '}
                    When more people are in the queue, that time is shared among them, down to{' '}
                    {formatDuration(station.settings.shortestDurationSeconds)}. A longer track waits in its queue
                    until the queue is smaller.
                  </>
                )}
              </p>
            </div>
          </details>
        )}
      </div>

      <aside className="queue-column" ref={queueColumn}>
        {/* The moderators' tools, quiet, above the queue they mostly act on. */}
        {moderator && station && (
          <div className="mod-bar" role="toolbar" aria-label="Moderator tools">
            {station.current && (
              <>
                <button type="button" disabled={busy} onClick={blockCurrent}>
                  <Ban size={16} /> Block
                </button>
                <button type="button" disabled={busy} onClick={() => void skip()}>
                  <SkipForward size={16} /> Skip
                </button>
              </>
            )}
            <button
              type="button"
              disabled={busy}
              title={
                station.onAir
                  ? 'Stop taking requests. The track playing finishes; queues wait.'
                  : 'Take requests again, and carry on with the waiting queues.'
              }
              onClick={() => void setOnAir(!station.onAir)}
            >
              <RadioTower size={16} /> {station.onAir ? 'Go off air' : 'Go on air'}
            </button>
            {manager ? (
              <a
                href={sitePath(`/admin?station=${encodeURIComponent(station.station.slug)}`)}
                title="The station's settings, rules, moderators and mod log"
              >
                <Settings size={16} /> Manage
              </a>
            ) : (
              <a
                href={sitePath(`/admin?station=${encodeURIComponent(station.station.slug)}#log`)}
                title="What this station's mods have done, and undoing a hide"
              >
                <ScrollText size={16} /> Mod log
              </a>
            )}
          </div>
        )}
        <section className="queue-card up-next-card">
          <div className="queue-heading">
            <div>
              <h2>Up next</h2>
              <span>
                {station?.queue.length ?? 0} waiting · one turn each
                {station?.me && ` · ${seatStatus(station)}`}
              </span>
              {station?.settings.countChatActivity && station.settings.afkMinutes > 0 && (
                <span className="queue-chat-note">Chatting in destiny.gg counts as being here</span>
              )}
            </div>
            <div className="queue-heading-actions">
              {station?.me ? (
                <button
                  type="button"
                  className="queue-toggle"
                  aria-pressed={station.inQueue}
                  disabled={busy || (!station.inQueue && station.myQueue.length === 0)}
                  title={
                    station.inQueue
                      ? 'Step out of the rotation. You keep listening and keep your queue.'
                      : station.myQueue.length === 0
                        ? 'Add a track to your queue first. The queue plays from it.'
                        : 'Take a place at the back of the rotation, so your queue plays on your turn.'
                  }
                  onClick={() => void toggleQueue()}
                >
                  {station.inQueue ? 'Leave queue' : 'Join queue'}
                </button>
              ) : (
                <Clock3 size={18} />
              )}
              <FoldButton
                folded={layout.upNextCollapsed}
                controls="up-next-body"
                name="Up next"
                onToggle={() => layout.setUpNextCollapsed(!layout.upNextCollapsed)}
              />
            </div>
          </div>
          {station?.stillHere && (
            <StillHerePrompt
              expiresAt={station.stillHere.expiresAt}
              serverTime={station.serverTime}
              busy={busy}
              onAnswer={() => void keepSpot()}
            />
          )}
          <div id="up-next-body" className="queue-panel-body" hidden={layout.upNextCollapsed}>
            {station?.queue.length ? (
              <ol className="queue-list">
                {station.queue.map((item, index) => {
                  const onAir = item.id === onAirNextId(station);
                  return (
                    <Fragment key={item.id}>
                      {onAir && (
                        <li className="queue-join-line">
                          <span>New listeners join here</span>
                        </li>
                      )}
                      <QueueRow
                        item={item}
                        index={index}
                        canBlock={moderator}
                        canRemove={manager}
                        canKick={moderator}
                        busy={busy}
                        onModerate={(action, selected) => void moderateQueueItem(action, selected)}
                        onMove={moderator && !onAir ? (selected, destination) => void moveStationTrack(selected, destination) : undefined}
                        canMoveUp={moderator && canMoveStationItem(station, item, index, 'up')}
                        canMoveDown={moderator && canMoveStationItem(station, item, index, 'down')}
                        canMoveTop={moderator && canMoveStationItem(station, item, index, 'top')}
                        canMoveBottom={moderator && canMoveStationItem(station, item, index, 'bottom')}
                        onAirNote={onAir ? `${item.requestedBy?.username ?? 'This listener'} is playing now, so their next track waits for everyone else's turn` : undefined}
                        away={item.away}
                        waiting={busyLimit && item.media.durationSeconds > busyLimit.seconds ? busyLimit : null}
                      />
                    </Fragment>
                  );
                })}
              </ol>
            ) : (
              <div className="queue-empty">
                <ListMusic size={26} />
                <p>No requests waiting.</p>
                <span>Each person gets one turn before their next track plays.</span>
              </div>
            )}
          </div>

        </section>
        {station?.me && (
          <section className="queue-card">
            {station.myNotices.length > 0 && (
              <>
                <div className="queue-heading queue-heading-mine">
                  <div>
                    <h2>Dropped from your queue</h2>
                    <span>The station could not play these when your turn came</span>
                  </div>
                  <TriangleAlert size={18} />
                </div>
                <ul className="queue-notices">
                  {station.myNotices.map((entry) => (
                    <li key={entry.queueItemId}>
                      <div>
                        <strong>{entry.title}</strong>
                        <span>{entry.artist}</span>
                        <p>{entry.message}</p>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Dismiss the notice about ${entry.title}`}
                        onClick={() => void dismissNotice(entry.queueItemId)}
                      >
                        <X size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}

            <div className="queue-heading queue-heading-mine">
              <div>
                <h2>Your queue</h2>
                <span>
                  {station.myQueue.length
                    ? station.inQueue
                      ? `${station.myQueue.length} waiting · the top one plays on your turn`
                      : `${station.myQueue.length} waiting · plays once you join the queue`
                    : 'Nothing queued'}
                </span>
              </div>
              <div className="queue-heading-actions">
              {station.myQueue.length >= 2 && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Search your queue"
                  aria-pressed={searchingQueue}
                  title="Search your queue"
                  onClick={() => {
                    if (!searchingQueue) layout.setMyQueueCollapsed(false);
                    setSearchingQueue(!searchingQueue);
                  }}
                >
                  <Search size={16} />
                </button>
              )}
              {station.myQueue.length >= 2 && (
                <button
                  type="button"
                  className="icon-button queue-shuffle"
                  aria-label="Shuffle your queue"
                  title="Shuffle your queue"
                  disabled={busy}
                  onClick={() => void shuffleQueue()}
                >
                  <Shuffle size={16} />
                </button>
              )}
              <FoldButton
                folded={layout.myQueueCollapsed}
                controls="my-queue-body"
                name="your queue"
                onToggle={() => layout.setMyQueueCollapsed(!layout.myQueueCollapsed)}
              />
              </div>
            </div>
            <div id="my-queue-body" className="queue-panel-body" hidden={layout.myQueueCollapsed}>
              {station.myQueue.length > 0 && (
                <MyQueue
                  items={station.myQueue}
                  busy={busy}
                  busyLimit={busyLimit}
                  onMove={moveMyTracks}
                  onWithdraw={withdrawMyTracks}
                  reveal={reveal}
                  searching={searchingQueue && station.myQueue.length >= 2}
                  onCloseSearch={() => setSearchingQueue(false)}
                />
              )}
              <div className="identity-note">
                <UserRound size={17} />
                <p>Requests and votes stay attached to your Destiny account, even if you later change your username.</p>
              </div>
            </div>
          </section>
        )}
      </aside>
    </>
  );
}
