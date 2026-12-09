import { BASE_PATH, appPathname } from './paths';
import { stationSlugFromPath } from './station';

/**
 * The listener-facing pages, which one app shell (RadioApp) serves so the
 * player keeps going between them. Each still has its own prerendered page, so
 * a deep link or a reload lands on the same view. Admin, the embeds and the
 * sign-in callback are not here: a link to them is an ordinary page load.
 */
export type AppRoute =
  | { view: 'station'; slug: string }
  | { view: 'stations' | 'stats' | 'history' | 'queup' | 'playlists' | 'import' | 'profile' | 'track' | 'artist' | 'glorp' };

export type AppView = AppRoute['view'];

const EXACT: Record<string, AppView> = {
  '/': 'station',
  '/player': 'station',
  '/s': 'station',
  '/stations': 'stations',
  '/stats': 'stats',
  '/history': 'history',
  '/queup': 'queup',
  '/playlists': 'playlists',
  '/playlists/import': 'import',
  '/glorp': 'glorp',
  // The bare shells, which say themselves that they need an id.
  '/profile': 'profile',
  '/track': 'track',
  '/artist': 'artist',
};

const PATTERNS: ReadonlyArray<{ path: RegExp; view: AppView }> = [
  { path: /^\/s\/[^/]+$/, view: 'station' },
  { path: /^\/profile\/[^/]+$/, view: 'profile' },
  { path: /^\/track\/[^/]+\/[^/]+$/, view: 'track' },
  { path: /^\/artist\/[^/]+\/[^/]+$/, view: 'artist' },
];

/** The view an app path (see `appPathname`) shows, or null when the shell does not serve it. */
export function routeFor(appPath: string): AppRoute | null {
  const path = appPath.replace(/\/+$/, '') || '/';
  const view = EXACT[path] ?? PATTERNS.find((entry) => entry.path.test(path))?.view;
  if (!view) return null;
  return view === 'station' ? { view, slug: stationSlugFromPath(path) } : { view };
}

/**
 * The app path of a URL the shell could show without a page load: same origin
 * and under the site's base path. Null for anything else.
 */
export function appPathOf(url: URL, origin: string = window.location.origin): string | null {
  if (url.origin !== origin) return null;
  if (BASE_PATH && url.pathname !== BASE_PATH && !url.pathname.startsWith(`${BASE_PATH}/`)) return null;
  return appPathname(url.pathname);
}

const TITLES: Record<AppView, string> = {
  station: 'DGG Radio',
  stations: 'Stations · DGG Radio',
  stats: 'Stats · DGG Radio',
  history: 'History · DGG Radio',
  // Names the station once it has loaded, as the three below do.
  queup: 'On QueUp · DGG Radio',
  playlists: 'Playlists · DGG Radio',
  import: 'Import playlists · DGG Radio',
  glorp: 'In destiny.gg chat · DGG Radio',
  // These three name what they show once it has loaded.
  profile: 'Listener profile · DGG Radio',
  track: 'Track · DGG Radio',
  artist: 'Artist · DGG Radio',
};

export function routeTitle(route: AppRoute): string {
  return TITLES[route.view];
}

/** Whether a click on a link is one the browser should handle itself: a new tab, a download, a modifier. */
export function isPlainClick(event: MouseEvent, anchor: HTMLAnchorElement): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  if (anchor.target && anchor.target !== '_self') return false;
  return !anchor.hasAttribute('download');
}
