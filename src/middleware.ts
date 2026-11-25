import { defineMiddleware } from 'astro:middleware';
import { appPathname, shellFor } from './client/paths';

/**
 * In production the 404 page sends a path behind a shell to that shell
 * (src/client/paths.ts). Astro's dev server never serves the 404 page for
 * these, so it rewrites them to their shell here, at the same URLs.
 */
export const onRequest = defineMiddleware((context, next) => {
  const shell = shellFor(appPathname(context.url.pathname));
  return shell ? context.rewrite(shell) : next();
});
