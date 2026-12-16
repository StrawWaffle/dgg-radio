import { useToast } from './Toasts';
import { addedMessage, canModerate, useTunedStation, type TunedStation } from './useTunedStation';
import { PlayModerationButtons } from './PlayModeration';
import { ArrowUpToLine, ChevronLeft, ChevronRight, ListMusic, Play, Search, X } from 'lucide-react';
import { useEffect, useState, type SubmitEvent } from 'react';
import { DEFAULT_EMOTE } from '../shared/contracts';
import { MAIN_STATION_SLUG, stationSlugSchema } from '../shared/stationConnection';
import { userClass } from './flair';
import type {
  ApiErrorBody,
  AvailablePeriod,
  CommunityStats,
  GenreCount,
  GenreStats,
  HistoryEntry,
  LegacyJammerStats,
  LegacyPlay,
  LegacyTrackStats,
  ArchiveStats,
  StationUser,
  UserProfile,
  StationListing,
} from '../shared/contracts';
import SaveToPlaylistButton from './SaveToPlaylistButton';
import GenreTags, { GenreCredit } from './TrackGenres';
import { ArtistLink, ProviderLink, TrackLink } from './TrackLinks';
import { usePlaylistLibrary, type PlaylistLibraryController } from './usePlaylistLibrary';
import './CommunityPage.css';
import { sitePath } from '../client/paths';
import { smallThumbnail } from '../client/thumbnails';
import { connectionLabel } from '../shared/apps';
import { stationPath } from '../client/station';

interface CommunityPageProps {
  apiUrl: string;
  view: 'profile' | 'stats' | 'history' | 'queup';
}



const dateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

function formatDate(value: string): string {
  return dateFormatter.format(new Date(value));
}

const dayFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}:${remainder.toString().padStart(2, '0')}`;
}

function profileUrl(username: string): string {
  return sitePath(`/profile/${encodeURIComponent(username)}`);
}

function Avatar({
  user,
  large = false,
  title,
}: {
  user: StationUser;
  large?: boolean;
  title?: string;
}) {
  const base = large ? 'community-avatar community-avatar-large avatar-frame' : 'community-avatar avatar-frame';

  return (
    <span className={userClass(user, base)} title={title}>
      {user.avatarUrl ? (
        <img src={user.avatarUrl} alt="" />
      ) : (
        <span className={`emote ${user.topEmote ?? DEFAULT_EMOTE}`} />
      )}
    </span>
  );
}

const TEAM_EXPLAINER =
  'Team is counted from your Destiny chat: whichever of "yee" or "pepe" you say at least ' +
  'three times out of four. A more even mix, or neither word, leaves you unassigned.';

const EMOTE_EXPLAINER =
  'Your profile emote is the dancing or music emote you use most in Destiny chat. ' +
  'MMMM stands in until your chat has been counted.';

function TeamText({ team, title }: { team: StationUser['team']; title?: string }) {
  if (!team) {
    return <span className="team-unassigned" title={title}>team unassigned</span>;
  }
  return (
    <span className={`team-${team}`} title={title}>
      {team === 'pepe' ? 'Team PEPE' : 'Team YEE'}
    </span>
  );
}

/**
 * Requesting a track from a list of ones already played. It is the station's
 * ordinary request, so everything the station decides about a request still
 * applies and the answer comes back as a notice rather than a new row here.
 */
function QueueButton({
  title,
  busy,
  onQueue,
}: {
  title: string;
  busy: boolean;
  /** `next` puts it at the top of the listener's queue rather than the bottom. */
  onQueue: (next: boolean) => void;
}) {
  return (
    <>
      <button
        type="button"
        className="history-queue-button"
        title="Add to your queue"
        aria-label={`Add ${title} to your queue`}
        disabled={busy}
        onClick={() => onQueue(false)}
      >
        <Play size={15} />
      </button>
      <button
        type="button"
        className="history-queue-button"
        title="Add next: to the top of your queue, to play on your next turn"
        aria-label={`Add ${title} next`}
        disabled={busy}
        onClick={() => onQueue(true)}
      >
        <ArrowUpToLine size={15} />
      </button>
    </>
  );
}

function Score({ value }: { value: number }) {
  return (
    <span className={value > 0 ? 'score-positive' : value < 0 ? 'score-negative' : undefined}>
      {value > 0 ? '+' : ''}{value}
    </span>
  );
}

function HistoryTable({
  entries,
  showRequester,
  library,
  onQueue,
  queueing,
  onSelectGenre,
  showStation = false,
  empty = 'No tracks have played yet.',
  moderation,
}: {
  entries: HistoryEntry[];
  showRequester: boolean;
  /** Which station each played on, for a list that spans several. */
  showStation?: boolean;
  library?: PlaylistLibraryController;
  /** Absent where requesting makes no sense, such as somebody else's profile. */
  onQueue?: (entry: HistoryEntry, next: boolean) => void;
  queueing?: string | null;
  /** Absent on a list that cannot be narrowed, such as a profile's own plays. */
  onSelectGenre?: (genre: string) => void;
  /** An empty list means something different once a search has narrowed it. */
  empty?: string;
  /** Hide and Block on the rows of stations the viewer moderates. */
  moderation?: { apiUrl: string; tuned: TunedStation; onChanged: () => void };
}) {
  if (entries.length === 0) return <p className="community-empty">{empty}</p>;

  return (
    <div className="community-table-wrap">
      <table className="community-table history-table">
        <thead>
          <tr>
            <th>Track</th>
            {showRequester && <th>Requested by</th>}
            {showStation && <th>Station</th>}
            <th>Played</th>
            <th>Votes</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id}>
              <td>
                <div className="history-track">
                  {entry.media.thumbnailUrl ? (
                    <img src={smallThumbnail(entry.media.thumbnailUrl)} alt="" loading="lazy" />
                  ) : (
                    <span className="history-art-empty"><ListMusic size={16} /></span>
                  )}
                  <div>
                    <span className="history-track-title">
                      <TrackLink
                        provider={entry.media.provider}
                        providerMediaId={entry.media.providerMediaId}
                        title={entry.media.title}
                      />
                      {library?.signedIn && (
                        <>
                          <SaveToPlaylistButton
                            target={{
                              kind: 'media',
                              mediaId: entry.media.id,
                              title: entry.media.title,
                            }}
                            library={library}
                            compact
                          />
                          {onQueue && (
                            <QueueButton
                              title={entry.media.title}
                              busy={queueing === entry.id}
                              onQueue={(next) => onQueue(entry, next)}
                            />
                          )}
                        </>
                      )}
                      {moderation && canModerate(moderation.tuned, entry.station.slug) && (
                        <PlayModerationButtons
                          apiUrl={moderation.apiUrl}
                          play={{
                            kind: 'station',
                            id: entry.id,
                            title: entry.media.title,
                            artist: entry.media.artist,
                            station: entry.station,
                          }}
                          onChanged={(hidden) => {
                            if (hidden !== 'none') moderation.onChanged();
                          }}
                        />
                      )}
                    </span>
                    <span>
                      <ProviderLink
                        provider={entry.media.provider}
                        url={entry.media.canonicalUrl}
                      />
                      {' · '}
                      <ArtistLink
                        provider={entry.media.provider}
                        providerArtistId={entry.media.providerArtistId}
                        artist={entry.media.artist}
                      />
                      {' · '}{formatDuration(entry.media.durationSeconds)}
                      <GenreTags genres={entry.genres} onSelect={onSelectGenre} />
                    </span>
                  </div>
                </div>
              </td>
              {showRequester && (
                <td data-label="Requested by">
                  <a
                    className={userClass(entry.requestedBy, 'profile-link')}
                    href={profileUrl(entry.requestedBy.username)}
                  >
                    {entry.requestedBy.username}
                  </a>
                </td>
              )}
              {showStation && (
                <td data-label="Station">
                  <a href={stationPath(entry.station.slug)}>{entry.station.name}</a>
                </td>
              )}
              <td data-label="Played"><time dateTime={entry.startedAt}>{formatDate(entry.startedAt)}</time></td>
              <td data-label="Votes"><span className="vote-up">+{entry.upvotes}</span> <span className="vote-down">-{entry.downvotes}</span></td>
              <td data-label="Result" className={`history-status status-${entry.status}`}>{entry.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CHECK_COOLDOWN_MS = 24 * 60 * 60 * 1_000;

/** Your own team and emote come from Destiny chat, and can be recounted daily. */
function ChatCheck({ profile, apiUrl }: { profile: UserProfile; apiUrl: string }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const checkedAt = profile.chatCheckedAt ? new Date(profile.chatCheckedAt).getTime() : null;
  const readyAt = checkedAt === null ? null : checkedAt + CHECK_COOLDOWN_MS;
  const waiting = readyAt !== null && readyAt > Date.now();

  async function check() {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(`${apiUrl}/api/me/chat-check`, {
        method: 'POST',
        credentials: 'include',
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error?.message ?? 'The check did not run.');
      setNotice('Counted. Reload to see the result.');
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : 'The check did not run.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <p className="profile-check">
      <button type="button" disabled={busy || waiting} onClick={() => void check()}>
        {busy ? 'Counting…' : 'Recount my chat'}
      </button>
      <span>
        {notice ??
          (waiting
            ? `Counted ${formatDate(profile.chatCheckedAt!)}. Once a day.`
            : 'Reads your yee and pepe messages, and your emotes, from Destiny chat.')}
      </span>
    </p>
  );
}

interface ConnectedSite {
  site: string;
  connectedAt: string;
}

/**
 * Sites you let use DGG Radio's player card for you, and apps such as Glorp
 * (embed and app tokens), each with
 * a way to disconnect it in every browser. Shown only on your own profile,
 * and only once there is one.
 */
function ConnectedSites({ apiUrl }: { apiUrl: string }) {
  const [sites, setSites] = useState<ConnectedSite[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${apiUrl}/api/auth/connections`, { credentials: 'include' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { sites: ConnectedSite[] } | null) => {
        if (!cancelled && body) setSites(body.sites);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [apiUrl]);

  async function disconnect(site: string) {
    setBusy(site);
    setNotice(null);
    try {
      const response = await fetch(`${apiUrl}/api/auth/connections`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ site }),
      });
      if (!response.ok) throw new Error();
      setSites((current) => (current ?? []).filter((entry) => entry.site !== site));
    } catch {
      setNotice('That site is still connected. Try again in a moment.');
    } finally {
      setBusy(null);
    }
  }

  if (!sites || sites.length === 0) return null;
  return (
    <section className="community-section">
      <div className="community-section-heading">
        <h2>Connected sites</h2>
        <span>They can vote, save and manage your queue for you</span>
      </div>
      <ul className="connected-sites">
        {sites.map((entry) => (
          <li key={entry.site}>
            <span>{connectionLabel(entry.site)}</span>
            <small>Connected {formatDate(entry.connectedAt)}</small>
            <button type="button" disabled={busy !== null} onClick={() => void disconnect(entry.site)}>
              {busy === entry.site ? 'Disconnecting…' : 'Disconnect'}
            </button>
          </li>
        ))}
      </ul>
      {notice && <p className="community-error" role="alert">{notice}</p>}
    </section>
  );
}

function ProfileView({
  profile,
  apiUrl,
  onChanged,
}: {
  profile: UserProfile;
  apiUrl: string;
  /** A moderator hid one of these plays: read the profile again. */
  onChanged: () => void;
}) {
  const { stats } = profile;
  const tuned = useTunedStation(apiUrl);
  const library = usePlaylistLibrary(apiUrl, profile.history.map(({ media }) => media.id));
  return (
    <>
      <header className="profile-heading">
        <Avatar user={profile.user} large title={EMOTE_EXPLAINER} />
        <div>
          <h1 className={userClass(profile.user)}>{profile.user.username}</h1>
          <p>
            <TeamText team={profile.user.team} title={TEAM_EXPLAINER} /> ·{' '}
            Joined {formatDate(profile.joinedAt)}
          </p>
          {profile.isSelf && <ChatCheck profile={profile} apiUrl={apiUrl} />}
        </div>
      </header>

      <dl className="stat-strip profile-stats">
        <div><dt>Requests</dt><dd>{stats.requests}</dd></div>
        <div><dt>Plays</dt><dd>{stats.plays}</dd></div>
        <div><dt>Jammer score</dt><dd><Score value={stats.score} /></dd></div>
        <div><dt>Votes per play</dt><dd>{stats.averageVotesPerPlay.toFixed(1)}</dd></div>
        <div><dt>Score per play</dt><dd>{stats.averageScorePerPlay > 0 ? '+' : ''}{stats.averageScorePerPlay.toFixed(1)}</dd></div>
      </dl>

      {library.error && (
        <p className="community-error" role="alert">
          {library.error} Saving to a playlist is unavailable.
        </p>
      )}
      <section className="community-section">
        <div className="community-section-heading">
          <h2>Play history</h2>
          <span>{stats.played} finished · {stats.skipped} skipped, on every station</span>
        </div>
        <HistoryTable
          entries={profile.history}
          showRequester={false}
          showStation={new Set(profile.history.map((entry) => entry.station.slug)).size > 1}
          library={library}
          moderation={{ apiUrl, tuned, onChanged }}
        />
      </section>
      {profile.isSelf && <ConnectedSites apiUrl={apiUrl} />}
    </>
  );
}

/**
 * What was played, by genre: the stations' plays on the stats page, the QueUp
 * archive's on its own page. [plays] reads the count that page is about, and
 * [historyHref] is where a genre leads (the history it was counted from).
 */
function GenreSection({
  genres,
  plays,
  historyHref,
}: {
  genres: GenreStats;
  plays: (row: GenreCount) => number;
  historyHref: (genre: string) => string;
}) {
  if (genres.genres.length === 0) return null;

  const shown = genres.genres
    .filter((row) => plays(row) > 0)
    .sort((left, right) => plays(right) - plays(left));
  const largest = Math.max(1, ...shown.map(plays));
  const { labelledTracks, tracks } = genres.coverage;
  const covered = tracks > 0 ? ((labelledTracks / tracks) * 100).toFixed(1) : '0.0';

  return (
    <section className="community-section">
      <div className="community-section-heading">
        <h2>Genres</h2>
        <span>
          {labelledTracks.toLocaleString()} of {tracks.toLocaleString()} tracks labelled ({covered}%)
        </span>
      </div>

      {shown.length === 0 ? (
        <p className="community-empty">Nothing labelled has played there yet.</p>
      ) : (
        <ol className="genre-chart">
          {shown.map((row) => {
            const total = plays(row);
            return (
              <li key={row.genre}>
                <span className="genre-name">
                  <a href={historyHref(row.genre)}>{row.genre}</a>
                  {row.sources.map((source) => (
                    <span
                      key={source}
                      className={`genre-source genre-source-${source}`}
                      title={
                        source === 'discogs'
                          ? 'A Discogs genre or style. Discogs uses about fifteen broad genres with a sharper style list under them.'
                          : 'A MusicBrainz genre. MusicBrainz uses a folksonomy of hundreds, so its names are narrower.'
                      }
                    >
                      {source === 'discogs' ? 'D' : 'MB'}
                    </span>
                  ))}
                </span>
                <span className="genre-bar" aria-hidden="true">
                  <span className="genre-bar-fill" style={{ width: `${(total / largest) * 100}%` }} />
                </span>
                <span className="genre-plays">{total.toLocaleString()}</span>
              </li>
            );
          })}
        </ol>
      )}

      <p className="genre-note">
        Counted from plays of tracks a source names, in that source's own words, so a
        broad <span className="genre-source genre-source-discogs">D</span> Discogs genre
        and a narrow <span className="genre-source genre-source-musicbrainz">MB</span>{' '}
        MusicBrainz one sit side by side rather than being merged into each other.
        Genres that describe an artist rather than a track are left out.
      </p>
      <GenreCredit shown />
    </section>
  );
}

/**
 * The archive's most played. There is no `media` row behind any of these and no
 * duration, because QueUp's records are all there is: a provider id, a title,
 * and what the votes came to.
 */
function LegacyTrackTable({ tracks }: { tracks: LegacyTrackStats[] }) {
  if (tracks.length === 0) return <p className="community-empty">Nothing imported from QueUp.</p>;
  return (
    <div className="community-table-wrap">
      <table className="community-table track-table legacy-table">
        <thead><tr><th>#</th><th>Track</th><th>Plays</th><th>Up</th><th>Down</th><th>Score</th></tr></thead>
        <tbody>
          {tracks.map((entry, index) => (
            <tr key={`${entry.provider}:${entry.providerMediaId}`}>
              <td>{index + 1}</td>
              <td>
                <div className="history-track">
                  {entry.thumbnailUrl ? (
                    <img src={smallThumbnail(entry.thumbnailUrl)} alt="" loading="lazy" />
                  ) : (
                    <span className="history-art-empty"><ListMusic size={16} /></span>
                  )}
                  <div>
                    <TrackLink
                      provider={entry.provider}
                      providerMediaId={entry.providerMediaId}
                      title={entry.title}
                    />
                    <span>
                      <ProviderLink provider={entry.provider} url={entry.canonicalUrl} />
                    </span>
                  </div>
                </div>
              </td>
              <td data-label="Plays">{entry.plays}</td>
              <td data-label="Up">{entry.upvotes}</td>
              <td data-label="Down">{entry.downvotes}</td>
              <td data-label="Score"><Score value={entry.score} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The archive's requesters, by their QueUp names. No account is behind one. */
function LegacyJammerTable({ jammers }: { jammers: LegacyJammerStats[] }) {
  if (jammers.length === 0) return <p className="community-empty">Nothing imported from QueUp.</p>;
  return (
    <div className="community-table-wrap">
      <table className="community-table jammer-table legacy-table">
        <thead><tr><th>#</th><th>Jammer</th><th>Plays</th><th>Up</th><th>Down</th><th>Score</th></tr></thead>
        <tbody>
          {jammers.map((entry, index) => (
            <tr key={entry.requesterName}>
              <td>{index + 1}</td>
              <td className="legacy-requester">{entry.requesterName}</td>
              <td data-label="Plays">{entry.plays}</td>
              <td data-label="Up">{entry.upvotes}</td>
              <td data-label="Down">{entry.downvotes}</td>
              <td data-label="Score"><Score value={entry.score} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const STATS_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'tracks', label: 'Tracks' },
  { id: 'jammers', label: 'Jammers' },
  { id: 'genres', label: 'Genres' },
] as const;

type StatsSection = (typeof STATS_SECTIONS)[number]['id'];

/** Which section is open, and which slice of time it is about. */
interface StatsState {
  section: StatsSection;
  year: number | null;
  month: number | null;
  /** As the address says: one station's slug, null for every station, undefined for yours. */
  station: string | null | undefined;
}

const STATS_START: StatsState = { section: 'overview', year: null, month: null, station: undefined };

/**
 * `?station=` names one station, and `all` every station (no station may take
 * that slug). Without it a page is about the station you're tuned to: undefined.
 */
function readStationParam(params: URLSearchParams): string | null | undefined {
  const slug = params.get('station')?.trim().toLowerCase();
  if (slug === 'all') return null;
  return slug && stationSlugSchema.safeParse(slug).success ? slug : undefined;
}

function writeStationParam(params: URLSearchParams, station: string | null | undefined) {
  if (station === null) params.set('station', 'all');
  else if (station) params.set('station', station);
}

/**
 * The station a page shows: the one the address names (or every one), else the
 * one you're tuned to once the site has said which. Undefined until then, and
 * nothing is fetched meanwhile, so the page doesn't load the main station first.
 */
function shownStation(chosen: string | null | undefined, tuned: TunedStation): string | null | undefined {
  if (chosen !== undefined) return chosen;
  return tuned.known ? tuned.station.slug : undefined;
}

/** Every station, for the picker and to name them; null until the list is in. */
function useStations(apiUrl: string): StationListing[] | null {
  const [stations, setStations] = useState<StationListing[] | null>(null);
  useEffect(() => {
    void fetch(`${apiUrl}/api/stations`)
      .then((response) => (response.ok ? response.json() : { stations: [] }))
      .then((body: { stations?: StationListing[] }) => setStations(body.stations ?? []))
      .catch(() => setStations([]));
  }, [apiUrl]);
  return stations;
}

/** A station's name from the list, else from the station you're tuned to, else its slug. */
function stationName(stations: StationListing[] | null, slug: string, tuned: TunedStation): string {
  return stations?.find((station) => station.slug === slug)?.name ?? (tuned.station.slug === slug ? tuned.station.name : slug);
}

/**
 * Which station a page is about, or all of them. The QueUp archive belongs to
 * the main station, so it shows for that station and for all of them.
 */
function StationPicker({
  stations,
  value,
  onChange,
}: {
  stations: StationListing[] | null;
  /** Undefined while the station you're tuned to isn't known yet. */
  value: string | null | undefined;
  onChange: (station: string | null) => void;
}) {
  // The picker's place is held until the list and the station are known.
  if (!stations || value === undefined) {
    return (
      <label className="community-station" aria-hidden="true" style={{ visibility: 'hidden' }}>
        Station
        <select disabled />
      </label>
    );
  }
  // One station is the whole site; a choice between it and itself is no choice.
  if (stations.length < 2) return null;

  return (
    <label className="community-station">
      Station
      <select
        value={value ?? ''}
        onChange={(event) => onChange(event.currentTarget.value || null)}
      >
        <option value="">All stations</option>
        {stations.map((station) => (
          <option key={station.slug} value={station.slug}>
            {station.name}
          </option>
        ))}
      </select>
    </label>
  );
}

const MONTH_NAMES = Array.from({ length: 12 }, (_, index) =>
  new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2024, index, 1)),
  ),
);

function readStatsState(): StatsState {
  const params = new URLSearchParams(window.location.search);
  const section = params.get('section');
  const year = Number(params.get('year'));
  const month = Number(params.get('month'));
  return {
    section: STATS_SECTIONS.some((entry) => entry.id === section)
      ? (section as StatsSection)
      : 'overview',
    year: Number.isInteger(year) && year > 0 ? year : null,
    // A month on its own describes nothing, so it needs a year beside it.
    month: Number.isInteger(month) && month >= 1 && month <= 12 ? month : null,
    station: readStationParam(params),
  };
}

function statsQuery(state: StatsState): string {
  const params = new URLSearchParams();
  if (state.section !== 'overview') params.set('section', state.section);
  if (state.year) params.set('year', String(state.year));
  if (state.year && state.month) params.set('month', String(state.month));
  writeStationParam(params, state.station);
  const query = params.toString();
  return query ? `?${query}` : window.location.pathname;
}

/** How the period reads in a sentence, for the heading under the title. */
function periodLabel(state: StatsState): string {
  if (!state.year) return 'All time';
  if (!state.month) return String(state.year);
  return `${MONTH_NAMES[state.month - 1]} ${state.year}`;
}

/**
 * Years across the top, and the months of whichever year is open underneath.
 *
 * Only periods the station actually has plays in are offered. A month picker full
 * of months nothing happened in invites clicking through empty pages, and the
 * archive starts partway through 2024, so several of them would be.
 */
function PeriodPicker({
  periods,
  state,
  onPeriod,
}: {
  periods: AvailablePeriod[];
  state: { year: number | null; month: number | null };
  onPeriod: (period: { year: number | null; month: number | null }) => void;
}) {
  if (periods.length === 0) return null;
  const months = periods.find((entry) => entry.year === state.year)?.months ?? [];

  return (
    <div className="stats-period">
      <div className="stats-period-row" role="group" aria-label="Year">
        <button
          type="button"
          className={state.year === null ? 'is-active' : undefined}
          aria-pressed={state.year === null}
          onClick={() => onPeriod({ year: null, month: null })}
        >
          All time
        </button>
        {periods.map((entry) => (
          <button
            key={entry.year}
            type="button"
            className={state.year === entry.year ? 'is-active' : undefined}
            aria-pressed={state.year === entry.year}
            onClick={() => onPeriod({ year: entry.year, month: null })}
          >
            {entry.year}
          </button>
        ))}
      </div>

      {state.year !== null && months.length > 0 && (
        <div className="stats-period-row stats-period-months" role="group" aria-label="Month">
          <button
            type="button"
            className={state.month === null ? 'is-active' : undefined}
            aria-pressed={state.month === null}
            onClick={() => onPeriod({ year: state.year, month: null })}
          >
            All year
          </button>
          {months.map((month) => (
            <button
              key={month}
              type="button"
              className={state.month === month ? 'is-active' : undefined}
              aria-pressed={state.month === month}
              onClick={() => onPeriod({ year: state.year, month })}
            >
              {MONTH_NAMES[month - 1]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The period picker's rows, held open while the stats load, so the tabs and
 * the numbers below don't move down when the picker comes.
 */
function PeriodPlaceholder({ state }: { state: { year: number | null; month: number | null } }) {
  return (
    <div className="stats-period" aria-hidden="true">
      <div className="stats-period-row">
        <button type="button" className="is-active" disabled tabIndex={-1}>
          {state.year ?? 'All time'}
        </button>
      </div>
      {state.year !== null && (
        <div className="stats-period-row stats-period-months">
          <button type="button" className="is-active" disabled tabIndex={-1}>
            {state.month ? MONTH_NAMES[state.month - 1] : 'All year'}
          </button>
        </div>
      )}
    </div>
  );
}

function OverviewSection({ stats }: { stats: CommunityStats }) {
  return (
    <>
      <dl className="stat-strip">
        {/* Every account on the site; for one station, those who've had a track play there. */}
        <div><dt>{stats.station ? 'Requesters' : 'Accounts'}</dt><dd>{stats.totals.members}</dd></div>
        <div><dt>Tracks played</dt><dd>{stats.totals.tracksPlayed}</dd></div>
        <div><dt>Votes cast</dt><dd>{stats.totals.votes}</dd></div>
      </dl>

      <section className="community-section">
        <div className="community-section-heading">
          <h2>Yee vs Pepe</h2>
          <span>Unassigned means Destiny did not return a team flair.</span>
        </div>
        <div className="community-table-wrap">
          <table className="community-table team-table">
            <thead><tr><th>Team</th><th>Members</th><th>Plays</th><th>Up</th><th>Down</th><th>Score</th></tr></thead>
            <tbody>
              {stats.teams.map((team) => (
                <tr key={team.team}>
                  <td className={`team-name team-name-${team.team}`}>
                    {team.team === 'pepe' ? 'PEPE' : team.team === 'yee' ? 'YEE' : 'Unassigned'}
                  </td>
                  <td data-label="Members">{team.members}</td>
                  <td data-label="Plays">{team.plays}</td>
                  <td data-label="Up">{team.upvotes}</td>
                  <td data-label="Down">{team.downvotes}</td>
                  <td data-label="Score"><Score value={team.score} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function TracksSection({ stats }: { stats: CommunityStats }) {
  return (
    <section className="community-section">
      <div className="community-section-heading">
        <h2>Top Played</h2>
        <span>Times a track reached the player, then its score</span>
      </div>
      {stats.tracks.length ? (
        <div className="community-table-wrap">
          <table className="community-table track-table">
            <thead><tr><th>#</th><th>Track</th><th>Plays</th><th>Up</th><th>Down</th><th>Score</th></tr></thead>
            <tbody>
              {stats.tracks.map((entry, index) => (
                <tr key={entry.media.id}>
                  <td>{index + 1}</td>
                  <td>
                    <div className="history-track">
                      {entry.media.thumbnailUrl ? (
                        <img src={smallThumbnail(entry.media.thumbnailUrl)} alt="" loading="lazy" />
                      ) : (
                        <span className="history-art-empty"><ListMusic size={16} /></span>
                      )}
                      <div>
                        <span className="history-track-title">
                          <TrackLink
                            provider={entry.media.provider}
                            providerMediaId={entry.media.providerMediaId}
                            title={entry.media.title}
                          />
                        </span>
                        <span>
                          <ProviderLink
                            provider={entry.media.provider}
                            url={entry.media.canonicalUrl}
                          />
                          {' · '}
                          <ArtistLink
                            provider={entry.media.provider}
                            providerArtistId={entry.media.providerArtistId}
                            artist={entry.media.artist}
                          />
                          {' · '}{formatDuration(entry.media.durationSeconds)}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td data-label="Plays">{entry.plays}</td>
                  <td data-label="Up">{entry.upvotes}</td>
                  <td data-label="Down">{entry.downvotes}</td>
                  <td data-label="Score"><Score value={entry.score} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="community-empty">No tracks have played in that time.</p>}
    </section>
  );
}

function JammersSection({ stats }: { stats: CommunityStats }) {
  return (
    <section className="community-section">
      <div className="community-section-heading"><h2>Top Jammers</h2><span>Score, then number of plays</span></div>
      {stats.jammers.length ? (
        <div className="community-table-wrap">
          <table className="community-table jammer-table">
            <thead><tr><th>#</th><th>Jammer</th><th>Plays</th><th>Up</th><th>Down</th><th>Score</th></tr></thead>
            <tbody>
              {stats.jammers.map((entry, index) => (
                <tr key={entry.user.id}>
                  <td>{index + 1}</td>
                  <td>
                    <div className="jammer-user">
                      <Avatar user={entry.user} />
                      <a className={userClass(entry.user, 'profile-link')} href={profileUrl(entry.user.username)}>
                        {entry.user.username}
                      </a>
                      <TeamText team={entry.user.team} />
                    </div>
                  </td>
                  <td data-label="Plays">{entry.plays}</td>
                  <td data-label="Up">{entry.upvotes}</td>
                  <td data-label="Down">{entry.downvotes}</td>
                  <td data-label="Score"><Score value={entry.score} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="community-empty">Nobody requested anything in that time.</p>}
    </section>
  );
}

/**
 * The stats page reads itself, because the period is part of the question and
 * changing it changes every number on the page. The section is not: switching
 * tabs shows something already fetched.
 */
function StatsView({ apiUrl }: { apiUrl: string }) {
  const tuned = useTunedStation(apiUrl);
  const stations = useStations(apiUrl);
  const [state, setState] = useState<StatsState>(STATS_START);
  const [ready, setReady] = useState(false);
  const [stats, setStats] = useState<CommunityStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fromUrl = () => {
      setState(readStatsState());
      setReady(true);
    };
    fromUrl();
    window.addEventListener('popstate', fromUrl);
    return () => window.removeEventListener('popstate', fromUrl);
  }, []);

  const { year, month } = state;
  const station = shownStation(state.station, tuned);
  useEffect(() => {
    if (!ready || station === undefined) return;
    let cancelled = false;
    const load = async () => {
      try {
        const query = new URLSearchParams();
        if (year) query.set('year', String(year));
        if (year && month) query.set('month', String(month));
        if (station) query.set('station', station);
        const response = await fetch(`${apiUrl}/api/stats?${query}`, { credentials: 'include' });
        if (!response.ok) throw new Error('The stats could not be read.');
        const answer = (await response.json()) as CommunityStats;
        if (cancelled) return;
        setStats(answer);
        setError(null);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : 'The stats could not be read.');
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [apiUrl, ready, year, month, station]);

  const go = (change: Partial<StatsState>) => {
    setState((current) => {
      const next = { ...current, ...change };
      window.history.pushState(null, '', statsQuery(next));
      return next;
    });
  };

  return (
    <>
      <header className="community-title">
        <h1>Stats</h1>
        <p>
          {stats?.station ? `${stats.station.name} · ` : 'Every station · '}
          {periodLabel(state)} · votes received on tracks that reached the player.{' '}
          <a href={sitePath('/queup')}>Before, on QueUp</a>
        </p>
        <StationPicker stations={stations} value={station} onChange={(next) => go({ station: next })} />
      </header>

      {stats ? (
        <PeriodPicker
          periods={stats.periods}
          state={state}
          onPeriod={(period) => go(period)}
        />
      ) : (
        <PeriodPlaceholder state={state} />
      )}

      <div className="history-tabs" role="tablist" aria-label="Which stats">
        {STATS_SECTIONS.map((section) => (
          <button
            key={section.id}
            type="button"
            role="tab"
            id={`stats-tab-${section.id}`}
            aria-selected={state.section === section.id}
            aria-controls="stats-panel"
            className={state.section === section.id ? 'is-active' : undefined}
            onClick={() => go({ section: section.id })}
          >
            {section.label}
          </button>
        ))}
      </div>

      <div id="stats-panel" role="tabpanel" aria-labelledby={`stats-tab-${state.section}`}>
        {error ? (
          <p className="community-error" role="alert">{error}</p>
        ) : !stats ? (
          <p className="community-loading">Loading...</p>
        ) : state.section === 'overview' ? (
          <OverviewSection stats={stats} />
        ) : state.section === 'tracks' ? (
          <TracksSection stats={stats} />
        ) : state.section === 'jammers' ? (
          <JammersSection stats={stats} />
        ) : (
          <GenreSection
            genres={stats.genres}
            plays={(row) => row.stationPlays}
            historyHref={(genre) =>
              // A genre opens the history it was counted in: this station's, or every one's.
              sitePath(`/history?genre=${encodeURIComponent(genre)}&station=${encodeURIComponent(stats.station?.slug ?? 'all')}`)
            }
          />
        )}
      </div>
    </>
  );
}

const HISTORY_PAGE = 50;

/**
 * Which history, what was searched for, and which page of it. It lives in the
 * address bar rather than only in the component, so that what somebody is
 * looking at can be sent to somebody else — which is also why the histories are
 * paged by number rather than walked by a cursor.
 */
interface HistoryState {
  search: string;
  genre: string;
  page: number;
  /** As the address says: one station's slug, null for every station, undefined for yours. */
  station: string | null | undefined;
}

const START: HistoryState = { search: '', genre: '', page: 1, station: undefined };

function readHistoryState(): HistoryState {
  const params = new URLSearchParams(window.location.search);
  const page = Number(params.get('page'));
  return {
    search: params.get('q')?.trim() ?? '',
    genre: params.get('genre')?.trim() ?? '',
    page: Number.isInteger(page) && page > 0 ? page : 1,
    station: readStationParam(params),
  };
}

/** Only what differs from the default, so an unfiltered history has a clean URL. */
function historyQuery(state: HistoryState): string {
  const params = new URLSearchParams();
  if (state.search) params.set('q', state.search);
  if (state.genre) params.set('genre', state.genre);
  if (state.page > 1) params.set('page', String(state.page));
  writeStationParam(params, state.station);
  const query = params.toString();
  return query ? `?${query}` : window.location.pathname;
}

interface HistoryFeed<Entry> {
  entries: Entry[];
  total: number;
  loading: boolean;
  error: string | null;
  /** Rewrites what is on screen without re-reading the page it came from. */
  update: (change: (entries: Entry[]) => Entry[]) => void;
  /** Reads the same page again, after a moderator took plays out of it. */
  reload: () => void;
}

interface FeedPage<Entry> {
  entries: Entry[];
  total: number;
}

/**
 * One history, one page at a time. Both of them answer the same shape, so the
 * station's own plays and the QueUp archive are read by the same hook and behave
 * the same way: newest first, a page number, and a search that narrows the list
 * and the count together.
 */
function useHistoryFeed<Entry>(
  apiUrl: string,
  path: string,
  search: string,
  genre: string,
  page: number,
  unreadable: string,
  ready: boolean,
  station: string | null = null,
): HistoryFeed<Entry> {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    // Nothing is worth fetching until the address bar has been read, or the
    // first thing every shared link does is load the wrong page.
    if (!ready) return;
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      try {
        const query = new URLSearchParams({ limit: String(HISTORY_PAGE), page: String(page) });
        if (search) query.set('q', search);
        if (genre) query.set('genre', genre);
        if (station) query.set('station', station);
        const response = await fetch(`${apiUrl}${path}?${query}`, { credentials: 'include' });
        if (!response.ok) throw new Error(unreadable);
        const answer = (await response.json()) as FeedPage<Entry>;
        if (cancelled) return;
        setEntries(answer.entries);
        setTotal(answer.total);
        setError(null);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : unreadable);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [apiUrl, path, search, genre, page, unreadable, ready, station, reloads]);

  return {
    entries,
    total,
    loading,
    error,
    update: (change) => setEntries(change),
    reload: () => setReloads((count) => count + 1),
  };
}

/**
 * The pages worth offering out of the hundreds there can be: the ends, a few
 * either side of where the reader is, and a gap for everything between.
 */
function pageWindow(page: number, pageCount: number): (number | 'gap')[] {
  const wanted = new Set([1, pageCount]);
  for (let nearby = page - 2; nearby <= page + 2; nearby += 1) {
    if (nearby >= 1 && nearby <= pageCount) wanted.add(nearby);
  }

  const shown: (number | 'gap')[] = [];
  let previous = 0;
  for (const number of [...wanted].sort((left, right) => left - right)) {
    if (previous && number - previous > 1) shown.push('gap');
    shown.push(number);
    previous = number;
  }
  return shown;
}

function Pager({
  page,
  total,
  onPage,
}: {
  page: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(total / HISTORY_PAGE));
  if (pageCount < 2) return null;
  const first = (page - 1) * HISTORY_PAGE + 1;
  const last = Math.min(page * HISTORY_PAGE, total);

  return (
    <nav className="history-pager" aria-label="Pages">
      <p>
        {first.toLocaleString()}–{last.toLocaleString()} of {total.toLocaleString()}
      </p>
      <div>
        <button
          type="button"
          aria-label="Previous page"
          disabled={page === 1}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft size={15} />
        </button>
        {pageWindow(page, pageCount).map((number, index) =>
          number === 'gap' ? (
            <span key={`gap-${index}`} aria-hidden="true">…</span>
          ) : (
            <button
              key={number}
              type="button"
              className={number === page ? 'is-current' : undefined}
              aria-current={number === page ? 'page' : undefined}
              aria-label={`Page ${number}`}
              onClick={() => onPage(number)}
            >
              {number.toLocaleString()}
            </button>
          ),
        )}
        <button
          type="button"
          aria-label="Next page"
          disabled={page === pageCount}
          onClick={() => onPage(page + 1)}
        >
          <ChevronRight size={15} />
        </button>
      </div>
    </nav>
  );
}

/**
 * What dggJams played on QueUp, before it moved here. It reads differently from
 * the history here on purpose: the names are QueUp names with no profile behind
 * them, the votes were cast there, and it counts only where it's shown as
 * itself (this tab, the stats page, track and artist pages), never towards a
 * profile or a station's top jammers.
 *
 * Saving and requesting are the exceptions. The archive knows a provider and an
 * id and nothing else, so the first time anyone reaches for a track the
 * provider is asked what it is; from then on it is an ordinary track.
 */
function LegacyHistory({
  archive,
  library,
  onQueue,
  queueing,
  onSelectGenre,
  empty,
  moderation,
}: {
  /** Set for a site admin, who can hide an archived play. */
  moderation?: { apiUrl: string };
  archive: HistoryFeed<LegacyPlay>;
  library: PlaylistLibraryController;
  onQueue: (entry: LegacyPlay, next: boolean) => void;
  queueing: string | null;
  onSelectGenre: (genre: string) => void;
  empty: string;
}) {
  if (archive.error) {
    return <p className="community-error" role="alert">{archive.error}</p>;
  }
  if (archive.entries.length === 0) {
    return <p className="community-empty">{empty}</p>;
  }

  return (
    <>
      <div className="community-table-wrap">
        <table className="community-table history-table legacy-table">
          <thead>
            <tr>
              <th>Track</th>
              <th>Requested by</th>
              <th>Played</th>
              <th>Votes</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {archive.entries.map((entry) => (
              <tr key={entry.id}>
                <td>
                  <div className="history-track">
                    {entry.thumbnailUrl ? (
                      <img src={smallThumbnail(entry.thumbnailUrl)} alt="" loading="lazy" />
                    ) : (
                      <span className="history-art-empty"><ListMusic size={16} /></span>
                    )}
                    <div>
                      <span className="history-track-title">
                        <TrackLink
                          provider={entry.provider}
                          providerMediaId={entry.providerMediaId}
                          title={entry.title}
                        />
                        {library.signedIn && (
                          <>
                            <SaveToPlaylistButton
                              target={
                                entry.mediaId
                                  ? { kind: 'media', mediaId: entry.mediaId, title: entry.title }
                                  : { kind: 'legacy', sourceId: entry.id, title: entry.title }
                              }
                              library={library}
                              compact
                              onResolved={(mediaId) =>
                                archive.update((current) =>
                                  current.map((play) =>
                                    play.id === entry.id ? { ...play, mediaId } : play,
                                  ),
                                )
                              }
                            />
                            <QueueButton
                              title={entry.title}
                              busy={queueing === entry.id}
                              onQueue={(next) => onQueue(entry, next)}
                            />
                          </>
                        )}
                        {moderation && (
                          <PlayModerationButtons
                            apiUrl={moderation.apiUrl}
                            play={{ kind: 'archive', id: entry.id, title: entry.title }}
                            onChanged={archive.reload}
                          />
                        )}
                      </span>
                      <span>
                        <ProviderLink provider={entry.provider} url={entry.canonicalUrl} />
                        {' · '}{formatDuration(entry.durationSeconds)}
                        <GenreTags genres={entry.genres} onSelect={onSelectGenre} />
                      </span>
                    </div>
                  </div>
                </td>
                <td data-label="Requested by" className="legacy-requester">{entry.requesterName}</td>
                <td data-label="Played"><time dateTime={entry.playedAt}>{formatDate(entry.playedAt)}</time></td>
                <td data-label="Votes">
                  <span className="vote-up">+{entry.upvotes}</span> <span className="vote-down">-{entry.downvotes}</span>
                </td>
                <td data-label="Result" className={`history-status status-${entry.skipped ? 'skipped' : 'played'}`}>
                  {entry.skipped ? 'skipped' : 'played'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <GenreCredit shown={archive.entries.some((entry) => entry.genres)} />
    </>
  );
}

/**
 * Requesting a track from a list of ones already played, through the station's
 * ordinary path, with the answer as a notice. Shared by the history and the
 * QueUp page.
 */
function useRequestFromHistory(apiUrl: string, tuned: TunedStation) {
  const [queueing, setQueueing] = useState<string | null>(null);
  const toast = useToast();

  async function queue(id: string, title: string, next: boolean, request: { path: string; body?: unknown }) {
    setQueueing(id);
    try {
      const response = await fetch(`${apiUrl}${request.path}${next ? '?next=1' : ''}`, {
        method: 'POST',
        credentials: 'include',
        headers: request.body ? { 'Content-Type': 'application/json' } : undefined,
        body: request.body ? JSON.stringify(request.body) : undefined,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error((payload as ApiErrorBody | null)?.error.message ?? 'The station refused that track.');
      }
      toast(addedMessage(`"${title}"`, tuned, next), 'info');
    } catch (caught) {
      toast(caught instanceof Error ? caught.message : 'The station refused that track.');
    } finally {
      setQueueing(null);
    }
  }

  return { queueing, queue };
}

/** The search box over a history: typed text, submitted into the address. */
function HistorySearch({
  typed,
  search,
  onType,
  onSearch,
}: {
  typed: string;
  search: string;
  onType: (text: string) => void;
  onSearch: (search: string) => void;
}) {
  return (
    <form
      className="history-search"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(typed.trim());
      }}
    >
      <input
        value={typed}
        maxLength={80}
        placeholder="Search by track, artist, or who requested it"
        aria-label="Search the history"
        onChange={(event) => onType(event.currentTarget.value)}
      />
      <button type="submit"><Search size={15} /> Search</button>
      {search && (
        <button
          type="button"
          onClick={() => {
            onType('');
            onSearch('');
          }}
        >
          Clear
        </button>
      )}
    </form>
  );
}

function GenreFilter({ genre, onClear }: { genre: string; onClear: () => void }) {
  if (!genre) return null;
  return (
    <p className="history-genre-filter">
      Only <strong>{genre}</strong>
      <button type="button" aria-label={`Stop showing only ${genre}`} onClick={onClear}>
        <X size={13} />
      </button>
    </p>
  );
}

/** A shared link can name a page a later search no longer reaches: back to the last one, once the count is in. */
function useLastReachablePage(loading: boolean, total: number, page: number, go: (change: { page: number }) => void) {
  useEffect(() => {
    if (loading) return;
    const pageCount = Math.max(1, Math.ceil(total / HISTORY_PAGE));
    if (page > pageCount) go({ page: pageCount });
  }, [loading, total, page]);
}

function HistoryView({ apiUrl }: { apiUrl: string }) {
  const tuned = useTunedStation(apiUrl);
  const stations = useStations(apiUrl);
  const [state, setState] = useState<HistoryState>(START);
  // The address bar is only readable once this is running in a browser, and the
  // page is server-rendered before that.
  const [ready, setReady] = useState(false);
  const [typed, setTyped] = useState('');
  const { queueing, queue } = useRequestFromHistory(apiUrl, tuned);

  useEffect(() => {
    const fromUrl = () => {
      const read = readHistoryState();
      setState(read);
      setTyped(read.search);
      setReady(true);
    };
    fromUrl();
    // Back and forward move between pages and searches, as they would on any
    // other list somebody is reading.
    window.addEventListener('popstate', fromUrl);
    return () => window.removeEventListener('popstate', fromUrl);
  }, []);

  /** Every change to what is shown goes through here, and through the URL. */
  const go = (change: Partial<HistoryState>) => {
    setState((current) => {
      // A different search is a different list, so it starts at the top of it
      // rather than at whatever page number was left over.
      const next = { ...current, page: 1, ...change };
      window.history.pushState(null, '', historyQuery(next));
      return next;
    });
  };

  // The station the address names, every station, or yours once that's known.
  const shown = shownStation(state.station, tuned);
  const shownName = shown ? stationName(stations, shown, tuned) : null;
  const history = useHistoryFeed<HistoryEntry>(
    apiUrl,
    '/api/history',
    state.search,
    state.genre,
    state.page,
    'The history could not be read.',
    ready && shown !== undefined,
    shown ?? null,
  );
  const library = usePlaylistLibrary(apiUrl, history.entries.map(({ media }) => media.id));
  const narrowed = Boolean(state.search || state.genre);
  useLastReachablePage(history.loading, history.total, state.page, go);

  return (
    <>
      <header className="community-title">
        <h1>History</h1>
        <p>
          The latest completed and skipped tracks
          {shownName ? ` on ${shownName}` : shown === null ? ' on every station' : ''}, newest first.{' '}
          <a href={sitePath('/queup?section=history')}>Before, on QueUp</a>
        </p>
        <StationPicker stations={stations} value={shown} onChange={(next) => go({ station: next })} />
      </header>

      <HistorySearch typed={typed} search={state.search} onType={setTyped} onSearch={(search) => go({ search })} />
      <GenreFilter genre={state.genre} onClear={() => go({ genre: '' })} />

      {library.error && (
        <p className="community-error" role="alert">
          {library.error} Saving to a playlist is unavailable.
        </p>
      )}

      <section
        className={`community-section history-section${history.loading && history.entries.length === 0 ? ' is-loading' : ''}`}
      >
        {history.error ? (
          <p className="community-error" role="alert">{history.error}</p>
        ) : (
          <>
            <HistoryTable
              entries={history.entries}
              showRequester
              showStation={shown === null}
              library={library}
              queueing={queueing}
              onSelectGenre={(genre) => go({ genre })}
              moderation={{ apiUrl, tuned, onChanged: history.reload }}
              empty={narrowed ? `No track ${shown === null ? 'any station' : shownName ?? 'this station'} has played matches that.` : undefined}
              onQueue={(entry, next) =>
                void queue(entry.id, entry.media.title, next, {
                  path: `/api/stations/${tuned.station.slug}/queue`,
                  body: { url: entry.media.canonicalUrl },
                })
              }
            />
            <GenreCredit shown={history.entries.some((entry) => entry.genres)} />
          </>
        )}
      </section>

      <Pager page={state.page} total={history.total} onPage={(page) => go({ page })} />
    </>
  );
}

const ARCHIVE_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'tracks', label: 'Tracks' },
  { id: 'requesters', label: 'Requesters' },
  { id: 'genres', label: 'Genres' },
  { id: 'history', label: 'History' },
] as const;

type ArchiveSection = (typeof ARCHIVE_SECTIONS)[number]['id'];

/** The QueUp page's place, in the address so it can be sent: a section, a period, and the history's search and page. */
interface ArchiveState {
  section: ArchiveSection;
  year: number | null;
  month: number | null;
  search: string;
  genre: string;
  page: number;
}

const ARCHIVE_START: ArchiveState = { section: 'overview', year: null, month: null, search: '', genre: '', page: 1 };

function readArchiveState(): ArchiveState {
  const params = new URLSearchParams(window.location.search);
  const section = params.get('section');
  const year = Number(params.get('year'));
  const month = Number(params.get('month'));
  const page = Number(params.get('page'));
  return {
    section: ARCHIVE_SECTIONS.some((entry) => entry.id === section) ? (section as ArchiveSection) : 'overview',
    year: Number.isInteger(year) && year > 0 ? year : null,
    month: Number.isInteger(month) && month >= 1 && month <= 12 ? month : null,
    search: params.get('q')?.trim() ?? '',
    genre: params.get('genre')?.trim() ?? '',
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

function archiveQuery(state: ArchiveState): string {
  const params = new URLSearchParams();
  if (state.section !== 'overview') params.set('section', state.section);
  if (state.year) params.set('year', String(state.year));
  if (state.year && state.month) params.set('month', String(state.month));
  if (state.search) params.set('q', state.search);
  if (state.genre) params.set('genre', state.genre);
  if (state.page > 1) params.set('page', String(state.page));
  const query = params.toString();
  return query ? `?${query}` : window.location.pathname;
}

/**
 * dggJams' years on QueUp, on a page of their own rather than mixed into the
 * stats and history of the stations here: its requesters are QueUp names with
 * no account behind them and its votes were cast on QueUp, so its leaderboards
 * answer a different question. The period applies to the stats; the history is
 * searched and paged like the stations' own.
 */
function ArchiveView({ apiUrl }: { apiUrl: string }) {
  const tuned = useTunedStation(apiUrl);
  const stations = useStations(apiUrl);
  const [state, setState] = useState<ArchiveState>(ARCHIVE_START);
  const [ready, setReady] = useState(false);
  const [typed, setTyped] = useState('');
  const [stats, setStats] = useState<ArchiveStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { queueing, queue } = useRequestFromHistory(apiUrl, tuned);

  useEffect(() => {
    const fromUrl = () => {
      const read = readArchiveState();
      setState(read);
      setTyped(read.search);
      setReady(true);
    };
    fromUrl();
    window.addEventListener('popstate', fromUrl);
    return () => window.removeEventListener('popstate', fromUrl);
  }, []);

  const go = (change: Partial<ArchiveState>) => {
    setState((current) => {
      // A new search or genre starts the list at its top; a section or a period keeps it.
      const next = { ...current, ...('search' in change || 'genre' in change ? { page: 1 } : {}), ...change };
      window.history.pushState(null, '', archiveQuery(next));
      return next;
    });
  };

  const { year, month } = state;
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const query = new URLSearchParams();
    if (year) query.set('year', String(year));
    if (year && month) query.set('month', String(month));
    void fetch(`${apiUrl}/api/archive/stats?${query}`)
      .then((response) => {
        if (!response.ok) throw new Error('The QueUp archive could not be read.');
        return response.json() as Promise<ArchiveStats>;
      })
      .then((answer) => {
        if (cancelled) return;
        setStats(answer);
        setError(null);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught instanceof Error ? caught.message : 'The QueUp archive could not be read.');
      });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, ready, year, month]);

  const history = useHistoryFeed<LegacyPlay>(
    apiUrl,
    '/api/history/legacy',
    state.search,
    state.genre,
    state.page,
    'The QueUp archive could not be read.',
    ready && state.section === 'history',
  );
  const library = usePlaylistLibrary(apiUrl, history.entries.flatMap((entry) => (entry.mediaId ? [entry.mediaId] : [])));
  const narrowed = Boolean(state.search || state.genre);
  useLastReachablePage(history.loading || state.section !== 'history', history.total, state.page, go);
  const mainName = stationName(stations, MAIN_STATION_SLUG, tuned);
  useEffect(() => {
    if (stations) document.title = `${mainName} on QueUp · DGG Radio`;
  }, [stations, mainName]);

  return (
    <>
      <header className="community-title">
        <h1>{mainName} on QueUp</h1>
        <p>
          What {mainName} played on QueUp before it moved here
          {stats?.totals.since ? `, from ${dayFormatter.format(new Date(stats.totals.since))}` : ''}. The names are QueUp names, and
          the votes were cast there, so none of it counts in the stats or profiles here.
        </p>
      </header>

      {state.section !== 'history' &&
        (stats ? (
          <PeriodPicker periods={stats.periods} state={state} onPeriod={(period) => go(period)} />
        ) : (
          <PeriodPlaceholder state={state} />
        ))}

      <div className="history-tabs" role="tablist" aria-label="Which part">
        {ARCHIVE_SECTIONS.map((section) => (
          <button
            key={section.id}
            type="button"
            role="tab"
            id={`archive-tab-${section.id}`}
            aria-selected={state.section === section.id}
            aria-controls="archive-panel"
            className={state.section === section.id ? 'is-active' : undefined}
            onClick={() => go({ section: section.id })}
          >
            {section.label}
          </button>
        ))}
      </div>

      <div id="archive-panel" role="tabpanel" aria-labelledby={`archive-tab-${state.section}`}>
        {state.section === 'history' ? (
          <>
            <HistorySearch typed={typed} search={state.search} onType={setTyped} onSearch={(search) => go({ search })} />
            <GenreFilter genre={state.genre} onClear={() => go({ genre: '' })} />
            {library.error && (
              <p className="community-error" role="alert">
                {library.error} Saving to a playlist is unavailable.
              </p>
            )}
            <section
              className={`community-section history-section legacy-section${history.loading && history.entries.length === 0 ? ' is-loading' : ''}`}
            >
              <LegacyHistory
                archive={history}
                library={library}
                moderation={tuned.admin ? { apiUrl } : undefined}
                queueing={queueing}
                onSelectGenre={(genre) => go({ genre })}
                empty={narrowed ? 'No archived play matches that.' : 'Nothing has been imported from QueUp.'}
                onQueue={(entry, next) =>
                  void queue(entry.id, entry.title, next, {
                    path: `/api/stations/${tuned.station.slug}/queue/legacy/${encodeURIComponent(entry.id)}`,
                  })
                }
              />
            </section>
            <Pager page={state.page} total={history.total} onPage={(page) => go({ page })} />
          </>
        ) : error ? (
          <p className="community-error" role="alert">{error}</p>
        ) : !stats ? (
          <p className="community-loading">Loading...</p>
        ) : state.section === 'overview' ? (
          <dl className="stat-strip">
            <div><dt>Plays</dt><dd>{stats.totals.plays.toLocaleString()}</dd></div>
            <div><dt>Tracks</dt><dd>{stats.totals.tracks.toLocaleString()}</dd></div>
            <div><dt>Requesters</dt><dd>{stats.totals.people.toLocaleString()}</dd></div>
          </dl>
        ) : state.section === 'tracks' ? (
          <section className="community-section">
            <div className="community-section-heading">
              <h2>Top Played</h2>
              <span>Times a track played, then its score</span>
            </div>
            <LegacyTrackTable tracks={stats.tracks} />
          </section>
        ) : state.section === 'requesters' ? (
          <section className="community-section">
            <div className="community-section-heading">
              <h2>Top Requesters</h2>
              <span>QueUp names: score, then number of plays</span>
            </div>
            <LegacyJammerTable jammers={stats.jammers} />
          </section>
        ) : (
          <GenreSection
            genres={stats.genres}
            plays={(row) => row.archivePlays}
            historyHref={(genre) => sitePath(`/queup?section=history&genre=${encodeURIComponent(genre)}`)}
          />
        )}
      </div>
    </>
  );
}

export default function CommunityPage({ apiUrl, view }: CommunityPageProps) {
  const [data, setData] = useState<UserProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    // History and stats read themselves: each has filters of its own that
    // change what is fetched, so one request here would be the wrong one.
    if (view !== 'profile') return;
    let cancelled = false;
    const load = async () => {
      try {
        const username = decodeURIComponent(
          window.location.pathname.split('/').filter(Boolean).at(-1) ?? '',
        );
        if (!username || username.toLowerCase() === 'profile') {
          throw new Error('Choose a listener from stats or history.');
        }
        const endpoint = `/api/profiles/${encodeURIComponent(username)}`;

        const response = await fetch(`${apiUrl}${endpoint}`, { credentials: 'include' });
        if (!response.ok) {
          const body = await response.json().catch(() => null) as ApiErrorBody | null;
          throw new Error(body?.error.message ?? 'The page could not be loaded.');
        }
        const next = (await response.json()) as UserProfile;
        if (!cancelled) {
          setData(next);
          document.title = `${next.user.username} · DGG Radio`;
        }
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : 'The page could not be loaded.');
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [apiUrl, view, reloads]);

  return (
    <div className="community-app">
      <main className="community-main">
        {view === 'history' ? (
          <HistoryView apiUrl={apiUrl} />
        ) : view === 'queup' ? (
          <ArchiveView apiUrl={apiUrl} />
        ) : view === 'stats' ? (
          <StatsView apiUrl={apiUrl} />
        ) : error ? (
          <div className="community-error" role="alert">{error}</div>
        ) : !data ? (
          <p className="community-loading">Loading...</p>
        ) : (
          <ProfileView
            profile={data as UserProfile}
            apiUrl={apiUrl}
            onChanged={() => setReloads((count) => count + 1)}
          />
        )}
      </main>
      <footer className="community-footer">
        Vibed by StrawWaffle <img className="footer-charm" src={sitePath('/YeeCharm.gif')} alt="" />
      </footer>
    </div>
  );
}
