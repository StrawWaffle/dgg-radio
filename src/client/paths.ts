/**
 * The site is served under a base path (`base` in astro.config.mjs), on GitHub
 * Pages at https://strawwaffle.dev/dgg-radio/. Every link inside the site goes
 * through `sitePath`, and every read of the address bar through `appPathname`,
 * so the rest of the code can keep thinking in paths like `/s/late-night`.
 *
 * Vite sets BASE_URL from that config; tests run without it and get `/`.
 */
export const BASE_PATH = import.meta.env.BASE_URL.replace(/\/+$/, '');

/** `/history` → `/dgg-radio/history`. */
export function sitePath(path: string): string {
  return `${BASE_PATH}${path.startsWith('/') ? path : `/${path}`}`;
}

/** `/dgg-radio/s/late-night` → `/s/late-night`. */
export function appPathname(pathname: string = window.location.pathname): string {
  if (!BASE_PATH) return pathname;
  if (pathname === BASE_PATH) return '/';
  return pathname.startsWith(`${BASE_PATH}/`) ? pathname.slice(BASE_PATH.length) : pathname;
}

/**
 * Pages that stand behind a path segment: one prerendered shell serves every id
 * under it, because the ids (a listener's name, a track, a station) are not
 * knowable at build time. GitHub Pages has no rewrites, so the 404 page sends
 * these paths to their shell with the real path in `?route=`, and BaseLayout
 * puts the real path back in the address bar before anything reads it. The
 * dev server does the same through src/middleware.ts.
 */
export const SHELLS: ReadonlyArray<{ path: RegExp; shell: string }> = [
  { path: /^\/profile\/[^/]+\/?$/, shell: '/profile/' },
  { path: /^\/track\/[^/]+\/[^/]+\/?$/, shell: '/track/' },
  { path: /^\/artist\/[^/]+\/[^/]+\/?$/, shell: '/artist/' },
  { path: /^\/s\/[^/]+\/?$/, shell: '/s/' },
];

/** The shell that serves an app path, if one does. */
export function shellFor(appPath: string): string | null {
  return SHELLS.find(({ path }) => path.test(appPath))?.shell ?? null;
}
