import { z } from 'zod';

/** A variable set to an empty string is unset, which is how hosts spell "no value". */
const optional = <Schema extends z.ZodType>(schema: Schema) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

/** Destiny.gg itself, which is the only provider a deployed station may use. */
export const DGG_ORIGIN = 'https://www.destiny.gg';

/**
 * The provider is two addresses rather than one because the local stand-in in
 * `dev/dgg-oauth` runs in its own container: the API calls it over the compose
 * network, while the browser is redirected to its published port. Both default
 * to Destiny, so a deployment that sets neither talks to the real site.
 */
const providerOrigin = z.preprocess(
  (value) => (value === '' || value === undefined ? DGG_ORIGIN : value),
  z.url(),
);

const envSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    APP_ORIGIN: z.url(),
    PORT: z.coerce.number().int().positive().default(8787),
    /**
     * The PostHog project token, the same `phc_` value the browser is built
     * with. Capture authenticates with the project token; a project secret or
     * personal key is for the REST API and belongs to a different endpoint.
     *
     * The prefix is checked because PostHog's capture endpoint answers `200 OK`
     * to any shape-valid key and drops the events downstream, so the wrong key
     * here costs every server event with nothing anywhere to show for it.
     */
    POSTHOG_PROJECT_KEY: optional(
      z
        .string()
        .min(1)
        .startsWith('phc_', 'POSTHOG_PROJECT_KEY must be the phc_ project token, not a phs_ or phx_ key.'),
    ),
    POSTHOG_HOST: optional(z.url()),
    DGG_CLIENT_ID: z.string().min(1),
    DGG_CLIENT_SECRET: z.string().min(1),
    DGG_REDIRECT_URI: z.url(),
    /** Where the API fetches the token and the user profile. */
    DGG_ORIGIN: providerOrigin,
    /** Where the browser is sent to authorize. */
    DGG_AUTHORIZE_ORIGIN: providerOrigin,
    /**
     * Root admins, as Destiny user ids (the `userId` of /api/userinfo, stored as
     * `users.dgg_user_id`), separated by commas. An id, never a username: a
     * name can be changed or given up and registered again by someone else.
     */
    ADMIN_DGG_USER_IDS: z.string().default(''),
    /**
     * The StrawWaffle chat archive's API, which counts each person's yee, pepe
     * and dancing emotes. The deployed API reaches it over the shared
     * dgg-archive-chat Docker network.
     */
    CHAT_ARCHIVE_URL: z.url().default('http://dgg-archive:8000'),
    // 'off' connects to destiny.gg directly.
    CHAT_RELAY_URL: z
      .preprocess((value) => (value === '' ? undefined : value), z.string().default('ws://dgg-archive-relay:8000/ws'))
      .transform((value) => (value === 'off' ? undefined : value)),
    /**
     * Sites whose embed tokens stop working, as origins separated by commas
     * (`https://example.com,https://other.example`). Any site may embed the
     * player card and ask listeners to let it act for them; this is how one
     * that abuses that is shut out, without waiting for every listener to
     * disconnect it.
     */
    EMBED_BLOCKED_SITES: z.string().default(''),
    YOUTUBE_API_KEY: z.string().min(1),
    /**
     * How YouTube is searched. `innertube` (the default) reads YouTube's own
     * web API through youtubei.js and spends no quota; `data-api` uses
     * search.list plus one videos.list, 101 units a search. A manual switch:
     * nothing changes over on its own when one of them fails.
     */
    YOUTUBE_SEARCH: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.enum(['innertube', 'data-api']).default('innertube'),
    ),
    /**
     * Discogs application credentials, sent as a pair. They only raise the
     * search limit from 25 requests a minute to 60, and the stored genres come
     * from the CC0 dump rather than the API, so the station runs without them.
     */
    DISCOGS_CONSUMER_KEY: optional(z.string().min(1)),
    DISCOGS_CONSUMER_SECRET: optional(z.string().min(1)),
  })
  .superRefine((env, context) => {
    // The stand-in signs anyone in as anyone, so a deployed station reaching one
    // would be an open door. A local station is served over http and a deployed
    // one over https, which is the only distinction the process can make on
    // its own, so it is the one that decides.
    if (!env.APP_ORIGIN.startsWith('https://')) return;
    for (const key of ['DGG_ORIGIN', 'DGG_AUTHORIZE_ORIGIN'] as const) {
      if (env[key] === DGG_ORIGIN) continue;
      context.addIssue({
        code: 'custom',
        path: [key],
        message: `${key} must be ${DGG_ORIGIN} when APP_ORIGIN is https. The local Destiny stand-in is for development only.`,
      });
    }
  });

export type ServerEnv = z.infer<typeof envSchema>;

let cachedEnv: ServerEnv | undefined;

export function parseEnv(source: Record<string, unknown>): ServerEnv {
  return envSchema.parse(source);
}

export function getEnv(): ServerEnv {
  cachedEnv ??= parseEnv(process.env);
  return cachedEnv;
}

export function getAdminUserIds(env: ServerEnv): Set<string> {
  return new Set(
    env.ADMIN_DGG_USER_IDS.split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

/**
 * What the startup log says about the root admin setting. Root admins were
 * named by username in ADMIN_DGG_USERNAMES, which is no longer read; a host
 * still carrying it has to move them to ADMIN_DGG_USER_IDS. Admins already in
 * the database keep their role either way, so nobody is signed out of admin
 * by the change, but until the ids are set nobody is a root admin.
 */
export function adminSettingWarnings(source: Record<string, unknown>, env: ServerEnv): string[] {
  const warnings: string[] = [];
  if (typeof source.ADMIN_DGG_USERNAMES === 'string' && source.ADMIN_DGG_USERNAMES.trim() !== '') {
    warnings.push(
      'ADMIN_DGG_USERNAMES is no longer read. Put the root admins\' Destiny user ids in ADMIN_DGG_USER_IDS ' +
        '(select username, dgg_user_id from users where role = \'admin\') and remove ADMIN_DGG_USERNAMES.',
    );
  }
  if (getAdminUserIds(env).size === 0) {
    warnings.push('ADMIN_DGG_USER_IDS is empty: there are no root admins.');
  }
  return warnings;
}

/** EMBED_BLOCKED_SITES as a set of origins. */
export function getEmbedBlockedSites(env: ServerEnv): Set<string> {
  return new Set(
    env.EMBED_BLOCKED_SITES.split(',')
      .map((site) => site.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  );
}
