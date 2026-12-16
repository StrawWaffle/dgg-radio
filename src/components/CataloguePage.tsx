import { ListMusic } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  ApiErrorBody,
  ArtistDetail,
  MediaProvider,
  TrackDetail,
  TrackPlay,
  TrackSummary,
} from '../shared/contracts';
import { userClass } from './flair';
import SaveToPlaylistButton from './SaveToPlaylistButton';
import GenreTags, { GenreCredit } from './TrackGenres';
import { ArtistLink, ProviderLink, providerName, trackPath } from './TrackLinks';
import { usePlaylistLibrary } from './usePlaylistLibrary';
import { PlayModerationButtons } from './PlayModeration';
import { canModerate, useTunedStation, type TunedStation } from './useTunedStation';
import { stationPath } from '../client/station';
// The page frame, the tables and the stat strip are the community pages' own,
// and these are two more of them. Only what is particular to a track or an
// artist lives in the stylesheet below.
import './CommunityPage.css';
import './CataloguePage.css';
import { appPathname, sitePath } from '../client/paths';
import { smallThumbnail } from '../client/thumbnails';

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

const dayFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds % 60).toString().padStart(2, '0')}`;
}

function profileUrl(username: string): string {
  return sitePath(`/profile/${encodeURIComponent(username)}`);
}

/**
 * The provider and its id, out of the address bar.
 *
 * These pages are prerendered and served for any path under them, the same way
 * `/profile` is, so the path is what carries which track or artist is wanted.
 */
function fromPath(): { provider: MediaProvider; id: string } | null {
  const parts = appPathname().split('/').filter(Boolean);
  const [, provider, id] = parts;
  if ((provider !== 'youtube' && provider !== 'soundcloud') || !id) return null;
  return { provider, id: decodeURIComponent(id) };
}

/** One history's worth of plays. The two are never merged; see `catalogue.ts`. */
function PlayTable({
  plays,
  title,
  note,
  moderation,
}: {
  plays: TrackPlay[];
  title: string;
  note: string;
  /** Hide and Block on plays the viewer moderates: a station's mods, or an admin for the archive. */
  moderation: { apiUrl: string; tuned: TunedStation; track: { title: string; artist: string }; onChanged: () => void };
}) {
  if (plays.length === 0) return null;
  const { tuned } = moderation;
  const moderates = (play: TrackPlay) => (play.station ? canModerate(tuned, play.station.slug) : tuned.admin);
  const anyModerated = plays.some(moderates);
  // Which station each played on, once they're from more than one.
  const showStation = new Set(plays.map((play) => play.station?.slug ?? null)).size > 1;
  return (
    <section className="catalogue-section">
      <div className="community-section-heading">
        <h2>{title}</h2>
        <span>{note}</span>
      </div>
      <div className="community-table-wrap">
        <table className="community-table history-table">
          <thead>
            <tr><th>Requested by</th>{showStation && <th>Station</th>}<th>Played</th><th>Votes</th><th>Result</th>{anyModerated && <th aria-label="Moderate" />}</tr>
          </thead>
          <tbody>
            {plays.map((play) => (
              <tr key={play.id}>
                <td>
                  {play.requester ? (
                    <a
                      className={userClass(play.requester, 'profile-link')}
                      href={profileUrl(play.requester.username)}
                    >
                      {play.requester.username}
                    </a>
                  ) : (
                    <span className="legacy-requester">{play.requesterName}</span>
                  )}
                </td>
                {showStation && (
                  <td data-label="Station">
                    {play.station && <a href={stationPath(play.station.slug)}>{play.station.name}</a>}
                  </td>
                )}
                <td data-label="Played">
                  <time dateTime={play.playedAt}>{dateFormatter.format(new Date(play.playedAt))}</time>
                </td>
                <td data-label="Votes">
                  <span className="vote-up">+{play.upvotes}</span>{' '}
                  <span className="vote-down">-{play.downvotes}</span>
                </td>
                <td data-label="Result" className={`history-status status-${play.status}`}>
                  {play.status}
                </td>
                {anyModerated && (
                  <td>
                    {moderates(play) && (
                      <PlayModerationButtons
                        apiUrl={moderation.apiUrl}
                        play={
                          play.station
                            ? { kind: 'station', id: play.id, ...moderation.track, station: play.station }
                            : { kind: 'archive', id: play.id, title: moderation.track.title }
                        }
                        onChanged={(hidden) => {
                          if (hidden !== 'none') moderation.onChanged();
                        }}
                      />
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function TrackGrid({
  tracks,
  title,
  note,
}: {
  tracks: TrackSummary[];
  title: string;
  note: string;
}) {
  if (tracks.length === 0) return null;
  return (
    <section className="catalogue-section">
      <div className="community-section-heading">
        <h2>{title}</h2>
        <span>{note}</span>
      </div>
      <ul className="catalogue-grid">
        {tracks.map((track) => (
          <li key={`${track.provider}:${track.providerMediaId}`}>
            <a href={trackPath(track.provider, track.providerMediaId)}>
              {track.thumbnailUrl ? (
                <img src={smallThumbnail(track.thumbnailUrl)} alt="" loading="lazy" />
              ) : (
                <span className="catalogue-art"><ListMusic size={18} /></span>
              )}
              <span className="catalogue-grid-title">{track.title}</span>
            </a>
            <span className="catalogue-grid-plays">
              {track.plays.toLocaleString()} {track.plays === 1 ? 'play' : 'plays'}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TrackView({ track, apiUrl, onChanged }: { track: TrackDetail; apiUrl: string; onChanged: () => void }) {
  const library = usePlaylistLibrary(apiUrl, track.mediaId ? [track.mediaId] : []);
  const tuned = useTunedStation(apiUrl);
  const moderation = { apiUrl, tuned, track: { title: track.title, artist: track.artist ?? '' }, onChanged };
  const { totals } = track;
  const plays = totals.stationPlays + totals.archivePlays;

  return (
    <>
      <header className="catalogue-heading">
        {track.thumbnailUrl ? (
          <img src={track.thumbnailUrl} alt="" />
        ) : (
          <span className="catalogue-art catalogue-art-large"><ListMusic size={28} /></span>
        )}
        <div>
          <h1>{track.title}</h1>
          <p>
            <ProviderLink provider={track.provider} url={track.canonicalUrl} />
            {track.artist && (
              <>
                {' · '}
                <ArtistLink
                  provider={track.provider}
                  providerArtistId={track.providerArtistId}
                  artist={track.artist}
                />
              </>
            )}
            {track.durationSeconds !== null && <>{' · '}{formatDuration(track.durationSeconds)}</>}
          </p>
          {track.genres && (
            <p className="catalogue-genres">
              <GenreTags genres={track.genres} />
            </p>
          )}
          {library.signedIn && track.mediaId && (
            <div className="catalogue-actions">
              <SaveToPlaylistButton
                target={{ kind: 'media', mediaId: track.mediaId, title: track.title }}
                library={library}
              />
            </div>
          )}
        </div>
      </header>

      <dl className="stat-strip catalogue-stats">
        <div><dt>Plays</dt><dd>{plays.toLocaleString()}</dd></div>
        <div><dt>On DGG Radio</dt><dd>{totals.stationPlays.toLocaleString()}</dd></div>
        <div><dt>On QueUp</dt><dd>{totals.archivePlays.toLocaleString()}</dd></div>
        <div><dt>Votes</dt><dd>+{totals.upvotes} / -{totals.downvotes}</dd></div>
      </dl>

      {totals.firstPlayed && (
        <p className="catalogue-span">
          First played {dayFormatter.format(new Date(totals.firstPlayed))}
          {totals.lastPlayed && totals.lastPlayed !== totals.firstPlayed && (
            <>, most recently {dayFormatter.format(new Date(totals.lastPlayed))}</>
          )}
          .
        </p>
      )}

      <PlayTable
        moderation={moderation}
        plays={track.stationPlays}
        title="On DGG Radio"
        note={
          totals.stationPlays > track.stationPlays.length
            ? `The last ${track.stationPlays.length} of ${totals.stationPlays.toLocaleString()}`
            : 'Newest first'
        }
      />
      <PlayTable
        moderation={moderation}
        plays={track.archivePlays}
        title="On QueUp"
        note={
          totals.archivePlays > track.archivePlays.length
            ? `The last ${track.archivePlays.length} of ${totals.archivePlays.toLocaleString()} · names are QueUp names`
            : 'Names are QueUp names'
        }
      />

      <TrackGrid
        tracks={track.related.byArtist}
        title={`More from this ${track.provider === 'youtube' ? 'channel' : 'account'}`}
        note="By plays across both histories"
      />
      <TrackGrid
        tracks={track.related.byGenre}
        title="More like this"
        note="Sharing a genre, from either history"
      />
      <GenreCredit shown={Boolean(track.genres)} />
    </>
  );
}

function ArtistView({ artist }: { artist: ArtistDetail }) {
  const { totals } = artist;
  return (
    <>
      <header className="catalogue-heading">
        <div>
          <h1>{artist.name}</h1>
          <p>
            {providerName(artist.provider)}
            {artist.genres.length > 0 && (
              <>
                {' · '}
                {artist.genres.slice(0, 4).map((genre) => genre.name).join(', ')}
              </>
            )}
          </p>
        </div>
      </header>

      <dl className="stat-strip">
        <div><dt>Tracks</dt><dd>{totals.tracks.toLocaleString()}</dd></div>
        <div><dt>Plays on DGG Radio</dt><dd>{totals.stationPlays.toLocaleString()}</dd></div>
        <div><dt>Plays on QueUp</dt><dd>{totals.archivePlays.toLocaleString()}</dd></div>
      </dl>

      <p className="catalogue-span">
        Only tracks DGG Radio has a row for can be attributed to anyone: the QueUp archive
        recorded who requested a play and never who made the track.
      </p>

      <section className="catalogue-section">
        <div className="community-section-heading">
          <h2>Tracks</h2>
          <span>Most played first, both histories counted</span>
        </div>
        <div className="community-table-wrap">
          <table className="community-table track-table">
            <thead>
              <tr><th>#</th><th>Track</th><th>DGG Radio</th><th>QueUp</th></tr>
            </thead>
            <tbody>
              {artist.tracks.map((track, index) => (
                <tr key={track.providerMediaId}>
                  <td>{index + 1}</td>
                  <td>
                    <div className="history-track">
                      {track.thumbnailUrl ? (
                        <img src={smallThumbnail(track.thumbnailUrl)} alt="" loading="lazy" />
                      ) : (
                        <span className="history-art-empty"><ListMusic size={16} /></span>
                      )}
                      <div>
                        <a href={trackPath(track.provider, track.providerMediaId)}>{track.title}</a>
                      </div>
                    </div>
                  </td>
                  <td data-label="DGG Radio">{track.stationPlays}</td>
                  <td data-label="QueUp">{track.archivePlays}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

export default function CataloguePage({
  apiUrl,
  kind,
}: {
  apiUrl: string;
  kind: 'track' | 'artist';
}) {
  const [track, setTrack] = useState<TrackDetail | null>(null);
  const [artist, setArtist] = useState<ArtistDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const wanted = fromPath();
      if (!wanted) {
        setError('That address does not name a track.');
        return;
      }
      const path =
        kind === 'track'
          ? `/api/tracks/${wanted.provider}/${encodeURIComponent(wanted.id)}`
          : `/api/artists/${wanted.provider}/${encodeURIComponent(wanted.id)}`;
      try {
        const response = await fetch(`${apiUrl}${path}`, { credentials: 'include' });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
          throw new Error(body?.error.message ?? 'That page could not be loaded.');
        }
        const answer = await response.json();
        if (cancelled) return;
        if (kind === 'track') {
          setTrack(answer as TrackDetail);
          document.title = `${(answer as TrackDetail).title} · DGG Radio`;
        } else {
          setArtist(answer as ArtistDetail);
          document.title = `${(answer as ArtistDetail).name} · DGG Radio`;
        }
      } catch (caught) {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : 'That page could not be loaded.');
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [apiUrl, kind, reloads]);

  return (
    <div className="community-app">
      <main className="community-main">
        {error ? (
          <div className="community-error" role="alert">{error}</div>
        ) : track ? (
          <TrackView track={track} apiUrl={apiUrl} onChanged={() => setReloads((count) => count + 1)} />
        ) : artist ? (
          <ArtistView artist={artist} />
        ) : (
          <p className="community-loading">Loading...</p>
        )}
      </main>
      <footer className="community-footer">
        Vibed by StrawWaffle <img className="footer-charm" src={sitePath('/YeeCharm.gif')} alt="" />
      </footer>
    </div>
  );
}
