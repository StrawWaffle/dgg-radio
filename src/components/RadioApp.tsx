import { RadioTower, Settings } from 'lucide-react';
import { Component, lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import {
  captureClientEvent,
  captureClientException,
  identifyClientUser,
  resetClientUser,
} from '../client/analytics';
import { AnalyticsPrompt, AnalyticsSetting } from './AnalyticsConsent';
import { showTeamFavicon } from '../client/favicon';
import { appPathname, sitePath } from '../client/paths';
import { lastStationSlug, rememberStation, stationPath } from '../client/station';
import { MAIN_STATION_SLUG } from '../shared/stationConnection';
import type { QueueJobProgress } from '../shared/contracts';
import { SessionContext } from './sessionContext';
import MediaPlayer, { nextYouTubeVideoId, type PlayerControl } from './MediaPlayer';
import { windowStatus, type PlayerReport } from './listenEmbedProtocol';
import { useOpenerRemote } from './useOpenerRemote';
import SiteHeader, { SiteHeaderAccount, SiteHeaderPresence } from './SiteHeader';
import SiteNav from './SiteNav';
import StationPage from './StationPage';
import { PreviewProvider } from './SearchTools';
import { ToastProvider, useToast } from './Toasts';
import { NavigateContext, useAppRouter } from './useAppRouter';
import { useShowListening } from './useShowListening';
import { useAnalyticsConsent } from './useAnalyticsConsent';
import { useStationConnection, type StationConnection } from './useStationConnection';
import { useStationLayout, VIDEO_SIZES, type StationLayout } from './useStationLayout';
import { routeFor, type AppRoute } from '../client/routes';
import './RadioStation.css';

// A page open from before a deploy asking for a page's code that's gone (the site keeps one build
// back): load the page again, once a minute at most, rather than leave it broken. In the browser only.
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    try {
      const last = Number(sessionStorage.getItem('radio:stale-reload'));
      if (last && Date.now() - last < 60_000) return;
      sessionStorage.setItem('radio:stale-reload', String(Date.now()));
    } catch {
      return;
    }
    event.preventDefault();
    location.reload();
  });
}

// The station page comes with the app; every other page loads when it is
// first opened, so the station doesn't wait on code it never shows.
// Each page takes its own props; the switch in AppView gives the right ones.
type PageProps = Record<string, unknown>;
type Page = ComponentType<PageProps> & { load: () => Promise<void> };
/**
 * A page loaded on demand (React.lazy), drawn directly once its code is here.
 * The page a visit opens on is loaded before the app hydrates (below): a lazy
 * page still loading during hydration made React swap the prerendered page for
 * "Loading…" and back.
 */
function page<P>(load: () => Promise<{ default: ComponentType<P> }>): Page {
    let ready: ComponentType<P> | null = null;
  const loaded = () => load().then((module) => {
    ready = module.default;
    return module;
  });
  const Lazy = lazy(loaded) as unknown as ComponentType<PageProps>;
    const Page = (props: PageProps) => {
    const Ready = ready as ComponentType<PageProps> | null;
    return Ready ? <Ready {...props} /> : <Lazy {...props} />;
  };
  return Object.assign(Page, { load: () => loaded().then(() => undefined) });
}
const CataloguePage = page(() => import('./CataloguePage'));
const CommunityPage = page(() => import('./CommunityPage'));
const GlorpPage = page(() => import('./GlorpPage'));
const PlaylistsPage = page(() => import('./PlaylistsPage'));
const ImportPage = page(() => import('./ImportPage'));
const StationsPage = page(() => import('./StationsPage'));

const PAGES: Partial<Record<AppRoute['view'], Page>> = {
  stations: StationsPage,
  playlists: PlaylistsPage,
  import: ImportPage,
  stats: CommunityPage,
  history: CommunityPage,
  profile: CommunityPage,
  track: CataloguePage,
  artist: CataloguePage,
  glorp: GlorpPage,
};

// In the browser, the opened page's code first (the station page has none of its own).
if (typeof window !== 'undefined') {
  try {
    const opening = routeFor(appPathname());
    const first = opening ? PAGES[opening.view] : undefined;
    if (first) await first.load().catch(() => undefined); // failed: the lazy page tries again
  } catch {
    // Not one of the app's pages: nothing to load first.
  }
}

interface RadioAppProps {
  apiUrl: string;
  /** The page's own path, which is all the server render has to go on. */
  pagePath: string;
  posthogKey?: string;
  posthogHost?: string;
}

/**
 * Every listener page is this one app. It holds the station connection and the
 * player for the whole visit and switches the view beneath them, so the music
 * carries on from the station to history and back.
 *
 * The player sits in one place in the tree whatever the view: first in the
 * layout grid, where the station page lays out around it, and a bar along the
 * bottom of the window everywhere else. Only its classes change between the
 * two. A provider's iframe that moves in the document reloads, and the track
 * would start over.
 */
export default function RadioApp({ apiUrl, pagePath, posthogKey, posthogHost }: RadioAppProps) {
  const { route, viewKey, navigate } = useAppRouter(pagePath);
  const onStation = route.view === 'station';

  // The station being listened to. Opening a station's page tunes the player
  // to it; every other page keeps whatever was playing, or on a first visit
  // the station this browser last opened. Unknown until mounted, because the
  // server render has no browser storage to ask.
  const [listenSlug, setListenSlug] = useState<string | null>(null);
  useEffect(() => {
    if (route.view === 'station') setListenSlug(route.slug);
    else setListenSlug((current) => current ?? lastStationSlug());
  }, [route]);
  const stationSlug = listenSlug === null ? null : route.view === 'station' ? route.slug : listenSlug;

  // Window mode and presence both read what the player says about itself.
  const [playerReport, setPlayerReport] = useState<PlayerReport>(INITIAL_PLAYER_REPORT);
  const [showListening, setShowListening] = useShowListening();
  const connection = useStationConnection(apiUrl, stationSlug, playerReport.listening && showListening);
  const { station } = connection;
  const layout = useStationLayout();
  // A search preview silences the station for this listener while it plays.
  const [previewing, setPreviewing] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const identifiedUserId = useRef<string | null>(null);

  const analytics = useAnalyticsConsent(posthogKey, posthogHost);

  // Only a station that answered is worth sending a later request to.
  const loadedSlug = station?.station.slug;
  useEffect(() => {
    if (loadedSlug) rememberStation(loadedSlug);
  }, [loadedSlug]);

  const team = station?.me?.team;
  useEffect(() => {
    if (station) showTeamFavicon(team);
  }, [station === null, team]);

  useEffect(() => {
    if (!station) return;
    if (station.me && identifiedUserId.current !== station.me.id) {
      identifyClientUser(station.me.id, { role: station.me.role, team: station.me.team });
      identifiedUserId.current = station.me.id;
    } else if (!station.me && identifiedUserId.current) {
      resetClientUser();
      identifiedUserId.current = null;
    }
  }, [station?.me]);

  const logout = async () => {
    setLoggingOut(true);
    setLogoutFailed(false);
    try {
      await connection.apiRequest('/api/auth/logout', { method: 'POST' });
      await connection.refresh();
    } catch {
      // Staying signed in without a word looks like the button did nothing.
      setLogoutFailed(true);
    } finally {
      setLoggingOut(false);
    }
  };

  // Owners and co-owners both manage the station's settings and rules.
  const owner = station?.myStationRole === 'owner' || station?.myStationRole === 'coowner';
  const playing = station?.current ?? null;

  // Window mode: the page that opened this tab may control the player: Glorp on
  // destiny.gg, or DGG Radio's player card embedded on another site.
  const playerControl = useRef<PlayerControl>(null);
  const remoteStatus = windowStatus(station, playerReport);
  const remote = useOpenerRemote({
    status: remoteStatus,
    trackId: playing?.id ?? null,
    onCommand: (command) => {
      if (command.type === 'dgg-radio:set-station') {
        void tuneTo(command.slug);
        return;
      }
      const control = playerControl.current;
      if (!control) return;
      if (command.type === 'dgg-radio:play') control.play();
      else if (command.type === 'dgg-radio:pause') control.pause();
      else if (command.type === 'dgg-radio:set-volume') control.setVolume(command.volume);
      else if (command.type === 'dgg-radio:snooze') control.snooze();
      else control.unsnooze();
    },
    // The page's own Skip my song asks first; here the opener has asked already.
    onSkipMine: async () => {
      if (!playing || !remoteStatus.canSkip) return 'Only your own request can be skipped.';
      try {
        await connection.apiRequest(`/api/queue/${playing.id}/skip`, { method: 'POST' });
        await connection.refresh();
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : 'The skip failed.';
      }
    },
  });
  /**
   * Window mode's set-station: the station page of a station that exists, by the
   * app's own navigation, so the player and its providers' players stay as they
   * are and the new station's track starts in them (also in a tab out of sight).
   * An unknown station is ignored; the next state message still names this one.
   */
  async function tuneTo(slug: string): Promise<void> {
    if (slug === stationSlug && onStation) return;
    try {
      const { stations } = await connection.apiRequest<{ stations: { slug: string }[] }>('/api/stations');
      if (stations.some((known) => known.slug === slug)) navigate(stationPath(slug));
    } catch {
      // Not reachable: the page stays where it is.
    }
  }
  const showsBar = !onStation && playing !== null;

  // The queue column turns into a bar above the player only when everything in
  // it is folded: "Up next", and the listener's own queue when they have one.
  const queueColumnFolded = layout.upNextCollapsed && (!station?.me || layout.myQueueCollapsed);

  return (
    <NavigateContext.Provider value={navigate}>
      <SessionContext.Provider value={!station ? 'unknown' : station.me ? 'signed-in' : 'signed-out'}>
      <ToastProvider>
      <PreviewProvider onChange={setPreviewing}>
      <QueueNoticeToast notice={station?.queueNotice ?? null} snapshot={station} />
      <div className={`radio-app${showsBar ? ' has-player-bar' : ''}`}>
        <SiteHeader link={station?.settings.headerLink ?? null} remoteFrom={remote.connected ? remote.from : null}>
          <SiteHeaderPresence
            connected={stationSlug === null ? undefined : connection.connected}
            listeners={station?.listeners ?? null}
            stationName={station?.station.name ?? 'the station'}
          />
          {logoutFailed && <span className="header-notice" role="alert">Sign out failed</span>}
          <SiteHeaderAccount
            apiUrl={apiUrl}
            me={station?.me ?? null}
            busy={loggingOut}
            onLogout={() => void logout()}
          />
        </SiteHeader>

        <SiteNav
          active={
            route.view === 'station' || route.view === 'stations' || route.view === 'stats' ||
            route.view === 'history' || route.view === 'playlists'
              ? route.view
              : route.view === 'import'
                ? 'playlists'
                : route.view === 'queup'
                  ? 'stats'
                  : undefined
          }
          listenHref={stationPath(listenSlug ?? MAIN_STATION_SLUG)}
        />

        <QueueJobStatus
          job={station?.addingJob ?? null}
          onDismiss={(jobId) => connection.apiRequest(`/api/queue/job/${jobId}`, { method: 'DELETE' })}
        />

        {onStation && station && station.station.slug !== MAIN_STATION_SLUG && (
          <div className="station-name">
            <h1>{station.station.name}</h1>
            {station.station.owner && (
              <span className="station-owner">
                by <a href={sitePath(`/profile/${encodeURIComponent(station.station.owner)}`)}>{station.station.owner}</a>
              </span>
            )}
            {owner && (
              <a href={sitePath(`/admin?station=${encodeURIComponent(station.station.slug)}`)}>
                <Settings size={14} /> Manage
              </a>
            )}
          </div>
        )}

        {onStation && connection.loadError && (
          <div className="notice" role="alert">{connection.loadError}</div>
        )}

        <div
          className={
            onStation
              ? `station-layout video-${layout.videoSize}${queueColumnFolded ? ' queue-collapsed' : ''}`
              : 'page-layout'
          }
          role={onStation ? 'main' : undefined}
          aria-busy={onStation ? connection.loading : undefined}
        >
          <MediaPlayer
            current={playing}
            genres={station?.currentGenres ?? null}
            serverTime={station?.serverTime ?? null}
            offAir={station?.onAir === false}
            compact={!onStation}
            silenced={previewing}
            controls={
              <div className="video-size" role="group" aria-label="Video size">
                {VIDEO_SIZES.map((size) => {
                  const name = `${size[0]!.toUpperCase()}${size.slice(1)} video`;
                  return (
                    <button
                      key={size}
                      type="button"
                      aria-pressed={layout.videoSize === size}
                      aria-label={name}
                      title={size === 'large' ? `${name}: full width, the panels below` : name}
                      onClick={() => layout.setVideoSize(size)}
                    >
                      <span aria-hidden="true">{size[0]!.toUpperCase()}</span>
                    </button>
                  );
                })}
              </div>
            }
            stationLink={
              station && (
                <a
                  className="player-station-link"
                  href={stationPath(station.station.slug)}
                  title={station.station.name}
                >
                  <RadioTower size={15} aria-hidden="true" />
                  <span>{station.station.name}</span>
                </a>
              )
            }
            warmUpVideoId={nextYouTubeVideoId(station?.queue)}
            control={playerControl}
            onReport={setPlayerReport}
            onListeningStarted={(provider) => captureClientEvent('listening_started', { provider })}
            onPlayerError={(message, provider, errorCode) =>
              captureClientException(new Error(message), {
                area: 'media_player',
                provider,
                error_code: errorCode,
              })
            }
          />
          <ViewBoundary key={viewKey}>
            <Suspense fallback={<p className="view-loading">Loading…</p>}>
              <View apiUrl={apiUrl} route={route} connection={connection} layout={layout} />
            </Suspense>
          </ViewBoundary>
        </div>

        {onStation && (
          <footer className="station-footer">
            <p className="station-elsewhere">
              In destiny.gg chat? Glorp, a community userscript not made by destiny.gg, adds a DGG Radio card to
              chat with the current track, votes, saving and your queue. It uses your sign-in here, and the music
              still plays on this page.{' '}
              <a href={sitePath('/glorp')}>How it works →</a>
            </p>
            {station?.me && (
              <label className="station-show-listening">
                <input
                  type="checkbox"
                  checked={showListening}
                  onChange={(event) => setShowListening(event.target.checked)}
                />
                Show me as listening
                <span>
                  Other people see your name as listening, here and in destiny.gg chat with the Glorp userscript.
                </span>
              </label>
            )}
            <AnalyticsSetting state={analytics} />
            Vibed by StrawWaffle <img className="footer-charm" src={sitePath('/YeeCharm.gif')} alt="" />
          </footer>
        )}
        <AnalyticsPrompt state={analytics} />
      </div>
      </PreviewProvider>
      </ToastProvider>
      </SessionContext.Provider>
    </NavigateContext.Provider>
  );
}

const INITIAL_PLAYER_REPORT: PlayerReport = {
  listening: false,
  snoozed: false,
  volume: 80,
  muted: false,
  error: null,
  blocked: false,
};

/**
 * A playlist being added in the background: how far it has got while it runs,
 * then what came of it until the listener dismisses it. The finish is a toast
 * as well, for anyone who has scrolled away. Dismissing tells the server, which
 * forgets the job, so it stays gone after a reload and on other devices; it is
 * hidden here at once rather than after the round trip.
 */
function QueueJobStatus({
  job,
  onDismiss,
}: {
  job: QueueJobProgress | null;
  onDismiss: (jobId: string) => Promise<unknown>;
}) {
  const toast = useToast();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const seenRunning = useRef(new Set<string>());
  const state = job?.state;
  useEffect(() => {
    if (!job) return;
    if (job.state === 'running') seenRunning.current.add(job.id);
    else if (seenRunning.current.delete(job.id) && job.message) {
      toast(job.message, job.state === 'done' ? 'info' : 'warning');
    }
  }, [job?.id, state]);

  if (!job || job.id === dismissed) return null;
  if (job.state === 'running') {
    return (
      <p className="queue-job" role="status">
        Adding {job.done} of {job.total} from {job.label} to your queue…
        <progress value={job.done} max={job.total} />
      </p>
    );
  }
  return (
    <div className="queue-job" role="status">
      <p>{job.message}</p>
      {job.skipped.length > 0 && (
        <ul>
          {job.skipped.map((item, index) => (
            <li key={index}>
              <strong>{item.title}</strong> {item.reason}
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="text-button"
        onClick={() => {
          setDismissed(job.id);
          onDismiss(job.id).catch(() => {
            setDismissed(null);
            toast('Dismissing that failed. Try again.', 'warning');
          });
        }}
      >
        Dismiss
      </button>
    </div>
  );
}

/**
 * What the station owes this listener word of, such as a moderator taking them
 * out of the queue. The server hands it over in one snapshot and clears it, so
 * it shows on whichever page they are on, once.
 */
function QueueNoticeToast({ notice, snapshot }: { notice: string | null; snapshot: unknown }) {
  const toast = useToast();
  useEffect(() => {
    if (notice) toast(notice);
  }, [notice, snapshot, toast]);
  return null;
}

/**
 * A page that throws takes only itself down. Without this the error would
 * unmount the whole app, and the player with it. Keyed by the view, so the
 * next navigation starts clean.
 */
class ViewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    captureClientException(error, { area: 'view' });
  }

  render() {
    return this.state.failed ? (
      <div className="notice" role="alert">This page failed to load. The station is still playing.</div>
    ) : (
      this.props.children
    );
  }
}

function View({
  apiUrl,
  route,
  connection,
  layout,
}: {
  apiUrl: string;
  route: AppRoute;
  connection: StationConnection;
  layout: StationLayout;
}) {
  switch (route.view) {
    case 'station':
      return <StationPage apiUrl={apiUrl} connection={connection} layout={layout} />;
    case 'stations':
      return <StationsPage apiUrl={apiUrl} />;
    case 'playlists':
      return <PlaylistsPage apiUrl={apiUrl} />;
    case 'import':
      return <ImportPage apiUrl={apiUrl} />;
    case 'stats':
    case 'history':
    case 'queup':
    case 'profile':
      return <CommunityPage apiUrl={apiUrl} view={route.view} />;
    case 'track':
    case 'artist':
      return <CataloguePage apiUrl={apiUrl} kind={route.view} />;
    case 'glorp':
      return <GlorpPage />;
  }
}
