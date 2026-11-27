import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { appPathname } from '../client/paths';
import { appPathOf, isPlainClick, routeFor, routeTitle, type AppRoute } from '../client/routes';
import { MAIN_STATION_SLUG } from '../shared/stationConnection';

interface RouterState {
  route: AppRoute;
  /** The app path being shown, without a trailing slash. */
  path: string;
  /** Changes whenever the view should start over, as it would on a page load. */
  key: number;
  /** Changes on every navigation, including one that keeps the view. */
  nav: number;
  /** Where to scroll once the navigation has rendered; null leaves it alone. */
  scroll: number | null;
  hash: string;
}

function normalise(path: string): string {
  return path.replace(/\/+$/, '') || '/';
}

function storedScroll(state: unknown): number | null {
  const scroll = (state as { scroll?: unknown } | null)?.scroll;
  return typeof scroll === 'number' ? scroll : null;
}

/** Remembers the scroll position in the current history entry, for Back and reloads. */
function saveScroll(): void {
  try {
    const state = window.history.state as Record<string, unknown> | null;
    window.history.replaceState({ ...state, scroll: window.scrollY }, '');
  } catch {
    // A browser throttling history writes loses the position, nothing else.
  }
}

/**
 * Scrolls to `top` once the page is tall enough to get there. A view that has
 * just mounted is still loading what it shows, so this keeps trying for a
 * moment, and gives up as soon as the listener scrolls on their own.
 */
function restoreScroll(top: number): () => void {
  let frame = 0;
  const deadline = performance.now() + 2_000;
  const stop = () => {
    window.cancelAnimationFrame(frame);
    window.removeEventListener('wheel', stop);
    window.removeEventListener('touchstart', stop);
    window.removeEventListener('keydown', stop);
  };
  const step = () => {
    window.scrollTo(0, top);
    if (Math.abs(window.scrollY - top) < 2 || performance.now() > deadline) {
      stop();
      return;
    }
    frame = window.requestAnimationFrame(step);
  };
  window.addEventListener('wheel', stop, { passive: true });
  window.addEventListener('touchstart', stop, { passive: true });
  window.addEventListener('keydown', stop);
  step();
  return stop;
}

/** Shows a URL in the shell, or loads it as a page when the shell does not serve it. */
export type Navigate = (href: string) => void;

/** Outside the shell a navigation is a page load. */
export const NavigateContext = createContext<Navigate>((href) => window.location.assign(href));

export function useNavigate(): Navigate {
  return useContext(NavigateContext);
}

/**
 * Client-side routing for the shell: links to another listener page push a
 * history entry instead of loading a page, and Back and Forward switch views.
 * The server render starts from the page's own path; the browser starts from
 * the address bar, which BaseLayout has already restored from `?route=`.
 */
export function useAppRouter(pagePath: string): { route: AppRoute; viewKey: number; navigate: Navigate } {
  const [state, setState] = useState<RouterState>(() => {
    const path = normalise(typeof window === 'undefined' ? pagePath : appPathname());
    return {
      route: routeFor(path) ?? { view: 'station', slug: MAIN_STATION_SLUG },
      path,
      key: 0,
      nav: 0,
      scroll: typeof window === 'undefined' ? null : storedScroll(window.history.state),
      hash: '',
    };
  });
  const currentPath = useRef(state.path);
  currentPath.current = state.path;

  const navigate = useCallback<Navigate>((href) => {
    const url = new URL(href, window.location.href);
    const appPath = appPathOf(url);
    const route = appPath === null ? null : routeFor(appPath);
    if (!route || appPath === null) {
      window.location.assign(url.href);
      return;
    }
    saveScroll();
    // Set before the entry exists, so whatever records the navigation sees the new title.
    document.title = routeTitle(route);
    if (url.href === window.location.href) window.history.replaceState({ scroll: 0 }, '', url);
    else window.history.pushState({ scroll: 0 }, '', url);
    setState((current) => ({
      route,
      path: normalise(appPath),
      key: current.key + 1,
      nav: current.nav + 1,
      scroll: url.hash ? null : 0,
      hash: url.hash,
    }));
  }, []);

  useEffect(() => {
    window.history.scrollRestoration = 'manual';

    const onPopState = (event: PopStateEvent) => {
      const path = normalise(appPathname());
      const route = routeFor(path);
      if (!route) {
        window.location.reload();
        return;
      }
      // Within one view (a page of history, a stats filter) the view follows
      // the address itself; only a different path starts a view over.
      const samePath = path === currentPath.current;
      if (!samePath) document.title = routeTitle(route);
      setState((current) => ({
        route,
        path,
        key: samePath ? current.key : current.key + 1,
        nav: current.nav + 1,
        scroll: storedScroll(event.state) ?? 0,
        hash: '',
      }));
    };

    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target?.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement) || !isPlainClick(event, anchor)) return;
      const url = new URL(anchor.href);
      const appPath = appPathOf(url);
      if (appPath === null || !routeFor(appPath)) return;
      // A link to a place on this page is the browser's to scroll to.
      if (url.hash && url.pathname === window.location.pathname && url.search === window.location.search) return;
      event.preventDefault();
      navigate(url.href);
    };

    let scrollTimer: number | undefined;
    const onScroll = () => {
      window.clearTimeout(scrollTimer);
      scrollTimer = window.setTimeout(saveScroll, 150);
    };

    window.addEventListener('popstate', onPopState);
    document.addEventListener('click', onClick);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('popstate', onPopState);
      document.removeEventListener('click', onClick);
      window.removeEventListener('scroll', onScroll);
      window.clearTimeout(scrollTimer);
    };
  }, [navigate]);

  const { nav, scroll, hash } = state;
  useEffect(() => {
    if (hash) {
      document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
      return;
    }
    if (scroll === null) return;
    return restoreScroll(scroll);
  }, [nav, scroll, hash]);

  return { route: state.route, viewKey: state.key, navigate };
}
