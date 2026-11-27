import { RadioTower, Settings } from 'lucide-react';
import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  captureClientEvent,
  captureClientException,
  identifyClientUser,
  initClientAnalytics,
  resetClientUser,
} from '../client/analytics';
import { sitePath } from '../client/paths';
import { lastStationSlug, rememberStation, stationPath } from '../client/station';
import { MAIN_STATION_SLUG } from '../shared/stationConnection';
import CataloguePage from './CataloguePage';
import CommunityPage from './CommunityPage';
import MediaPlayer from './MediaPlayer';
import PlaylistsPage from './PlaylistsPage';
import SiteHeader, { SiteHeaderAccount, SiteHeaderPresence } from './SiteHeader';
import SiteNav from './SiteNav';
import StationPage from './StationPage';
import StationsPage from './StationsPage';
import { ToastProvider } from './Toasts';
import { NavigateContext, useAppRouter } from './useAppRouter';
import { useStationConnection, type StationConnection } from './useStationConnection';
import type { AppRoute } from '../client/routes';
import './RadioStation.css';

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

  const connection = useStationConnection(apiUrl, stationSlug);
  const { station } = connection;
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutFailed, setLogoutFailed] = useState(false);
  const identifiedUserId = useRef<string | null>(null);

  useEffect(() => {
    initClientAnalytics(posthogKey, posthogHost);
  }, [posthogHost, posthogKey]);

  // Only a station that answered is worth sending a later request to.
  const loadedSlug = station?.station.slug;
  useEffect(() => {
    if (loadedSlug) rememberStation(loadedSlug);
  }, [loadedSlug]);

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

  const owner = station?.myStationRole === 'owner';
  // Off every station there is nothing shared to play, and the player stops.
  const playing = connection.live ? station?.current ?? null : null;
  const offStation = Boolean(station?.me) && station?.tunedStation === null;
  const showsBar = !onStation && (playing !== null || offStation);

  return (
    <NavigateContext.Provider value={navigate}>
      <ToastProvider>
      <div className={`radio-app${showsBar ? ' has-player-bar' : ''}`}>
        <SiteHeader>
          <SiteHeaderPresence
            connected={connection.live ? connection.connected : undefined}
            listenerCount={station?.listenerCount ?? 0}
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
              : undefined
          }
          listenHref={stationPath(listenSlug ?? MAIN_STATION_SLUG)}
        />

        {onStation && station && station.station.slug !== MAIN_STATION_SLUG && (
          <div className="station-name">
            <h1>{station.station.name}</h1>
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
          className={onStation ? 'station-layout' : 'page-layout'}
          role={onStation ? 'main' : undefined}
          aria-busy={onStation ? connection.loading : undefined}
        >
          <MediaPlayer
            current={playing}
            genres={station?.currentGenres ?? null}
            serverTime={station?.serverTime ?? null}
            offAir={station?.onAir === false}
            notOnStation={offStation}
            compact={!onStation}
            stationLink={
              station && (
                <a className="player-station-link" href={stationPath(station.station.slug)}>
                  <RadioTower size={15} aria-hidden="true" />
                  <span>{station.station.name}</span>
                </a>
              )
            }
            onListeningStarted={(provider) => captureClientEvent('listening_started', { provider })}
            onPlayerError={(message, provider, errorCode) =>
              captureClientException(new Error(message), {
                area: 'media_player',
                provider,
                error_code: errorCode,
              })
            }
          />
          {!onStation && offStation && station && (
            <p className="off-station-bar">
              <span>You are not on a station. Your queue is kept until you join one.</span>
              <a href={stationPath(station.station.slug)}>Back to {station.station.name}</a>
              <a href={sitePath('/stations')}>Stations</a>
            </p>
          )}
          <ViewBoundary key={viewKey}>
            <View apiUrl={apiUrl} route={route} connection={connection} />
          </ViewBoundary>
        </div>

        {onStation && (
          <footer className="station-footer">
            Vibed by StrawWaffle <img className="footer-charm" src={sitePath('/YeeCharm.gif')} alt="" />
          </footer>
        )}
      </div>
      </ToastProvider>
    </NavigateContext.Provider>
  );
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
}: {
  apiUrl: string;
  route: AppRoute;
  connection: StationConnection;
}) {
  switch (route.view) {
    case 'station':
      return <StationPage apiUrl={apiUrl} connection={connection} />;
    case 'stations':
      return <StationsPage apiUrl={apiUrl} />;
    case 'playlists':
      return <PlaylistsPage apiUrl={apiUrl} />;
    case 'stats':
    case 'history':
    case 'profile':
      return <CommunityPage apiUrl={apiUrl} view={route.view} />;
    case 'track':
    case 'artist':
      return <CataloguePage apiUrl={apiUrl} kind={route.view} />;
  }
}
