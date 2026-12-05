/**
 * Apps that may sign in to DGG Radio with a token of their own, by the name
 * they ask with (`POST /api/auth/app-token { app }`), and what the listener is
 * shown. An app's tokens are kept as `sessions.site` = `app:<name>`, beside the
 * sites' origins (docs/player-card.md, "Signing in from an app").
 */
export const APPS = {
  glorp: 'Glorp app',
} as const;

export type AppName = keyof typeof APPS;

export const APP_NAMES = Object.keys(APPS) as [AppName, ...AppName[]];

/** The `sessions.site` an app's tokens are kept under. */
export function appSite(app: AppName): string {
  return `app:${app}`;
}

/** What a connection is called on the profile: an app's name, or a site's host. */
export function connectionLabel(site: string): string {
  const app = site.startsWith('app:') ? site.slice(4) : null;
  if (app !== null && app in APPS) return APPS[app as AppName];
  return site.replace(/^https:\/\//, '');
}
