import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, gt, isNotNull, isNull, lt, max, sql } from 'drizzle-orm';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Context } from 'hono';
import { z } from 'zod';
import type { StationUser, UserRole } from '../shared/contracts';
import { getDatabase, type Database } from './db/client';
import { refreshChatCounts } from './chat';
import { resolveFlair } from './flair';
import { oauthLoginTransactions, sessions, users } from './db/schema';
import { getAdminUserIds, getEnv, getEmbedBlockedSites, type ServerEnv } from './env';

const SESSION_COOKIE = 'dgg_radio_session';
/**
 * The login's state, kept by the browser that started it. The state in the DB
 * is one-use, but on its own it says nothing about whose browser hands it back:
 * someone could start a login, stop at Destiny's redirect, and send the link to
 * someone else, who would then be signed in as them. The callback takes the
 * state only from the browser holding this cookie.
 *
 * `SameSite=Lax` is enough: the cookie is set by the API's own page (the top-
 * level /api/auth/login) and read by a fetch from DGG Radio's page, and the API
 * and the site share a registrable domain (radio-api.strawwaffle.dev and
 * strawwaffle.dev; localhost locally), so that fetch is same-site.
 */
const LOGIN_COOKIE = 'dgg_radio_login';
const LOGIN_COOKIE_PATH = '/api/auth';
const LOGIN_TTL_MS = 5 * 60 * 1_000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1_000;

const dggTokenResponseSchema = z.object({ access_token: z.string().min(1) });

/**
 * Only the id and the name are needed to sign someone in. The rest may go
 * missing or change shape on destiny.gg's side without locking everyone out;
 * what an earlier sign-in stored is then kept.
 */
export const dggUserInfoSchema = z.object({
  username: z.string().min(1),
  userId: z.union([z.number(), z.string().min(1)]).transform(String),
  status: z.string().optional().catch(undefined),
  roles: z.array(z.string()).optional().catch(undefined),
  features: z.array(z.string()).optional().catch(undefined),
});

export type AuthenticatedUser = StationUser & {
  dggUserId: string;
  dggRoles: string[];
  dggFeatures: string[];
};

export class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

function buildDggCodeChallenge(codeVerifier: string, clientSecret: string): string {
  const secretHash = sha256Hex(clientSecret);
  const challengeDigestHex = sha256Hex(codeVerifier + secretHash);
  return Buffer.from(challengeDigestHex, 'utf8').toString('base64');
}

/**
 * Only ADMIN_DGG_USER_IDS grants a role at sign-in. Destiny's own ADMIN and
 * MODERATOR roles are deliberately not read: no login has yet arrived carrying
 * either, so the mapping was never confirmed against a real response and is off
 * until it can be. Every other role is granted on the admin page. The identity's
 * roles are still stored, so a future login by a real Destiny mod shows what the
 * array actually contains.
 */
export function radioRole(dggUserId: string, env: ServerEnv): UserRole {
  return getAdminUserIds(env).has(dggUserId) ? 'admin' : 'listener';
}

/** Starts a login: the URL to send the browser to, and the state its cookie keeps. */
export async function createAuthorizationUrl(
  db: Database = getDatabase(),
  env: ServerEnv = getEnv(),
): Promise<{ url: string; state: string }> {
  const state = randomBytes(32).toString('hex');
  const verifier = randomToken(48);
  const now = new Date();

  await db.delete(oauthLoginTransactions).where(lt(oauthLoginTransactions.expiresAt, now));
  await db.insert(oauthLoginTransactions).values({
    stateHash: sha256Hex(state),
    codeVerifier: verifier,
    expiresAt: new Date(now.getTime() + LOGIN_TTL_MS),
  });

  const authorizeUrl = new URL('/oauth/authorize', env.DGG_AUTHORIZE_ORIGIN);
  authorizeUrl.searchParams.set('response_type', 'code');
  authorizeUrl.searchParams.set('client_id', env.DGG_CLIENT_ID);
  authorizeUrl.searchParams.set('redirect_uri', env.DGG_REDIRECT_URI);
  authorizeUrl.searchParams.set('state', state);
  authorizeUrl.searchParams.set('code_challenge', buildDggCodeChallenge(verifier, env.DGG_CLIENT_SECRET));
  authorizeUrl.searchParams.set('code_challenge_method', 'S256');
  return { url: authorizeUrl.toString(), state };
}

export function setLoginCookie(context: Context, state: string, env: ServerEnv = getEnv()): void {
  setCookie(context, LOGIN_COOKIE, state, {
    maxAge: LOGIN_TTL_MS / 1_000,
    httpOnly: true,
    path: LOGIN_COOKIE_PATH,
    sameSite: 'Lax',
    secure: env.APP_ORIGIN.startsWith('https://'),
  });
}

/**
 * Whether the browser sending the callback is the one that started this
 * login. The cookie goes either way: a login is tried once.
 */
export function takeLoginCookie(context: Context, state: string, env: ServerEnv = getEnv()): boolean {
  const kept = getCookie(context, LOGIN_COOKIE);
  deleteCookie(context, LOGIN_COOKIE, { path: LOGIN_COOKIE_PATH, secure: env.APP_ORIGIN.startsWith('https://') });
  if (!kept) return false;
  const a = Buffer.from(kept, 'utf8');
  const b = Buffer.from(state, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function exchangeAuthorizationCode(
  code: string,
  verifier: string,
  env: ServerEnv,
): Promise<string> {
  const tokenUrl = new URL('/oauth/token', env.DGG_ORIGIN);
  tokenUrl.searchParams.set('grant_type', 'authorization_code');
  tokenUrl.searchParams.set('code', code);
  tokenUrl.searchParams.set('client_id', env.DGG_CLIENT_ID);
  tokenUrl.searchParams.set('redirect_uri', env.DGG_REDIRECT_URI);
  tokenUrl.searchParams.set('code_verifier', verifier);

  const response = await fetch(tokenUrl, { signal: AbortSignal.timeout(8_000) });
  const body: unknown = await response.json().catch(() => null);
  const token = dggTokenResponseSchema.safeParse(body);
  if (!response.ok || !token.success) {
    throw new AuthenticationError('Destiny could not complete the login.');
  }
  return token.data.access_token;
}

async function fetchDggIdentity(accessToken: string, env: ServerEnv) {
  const userInfoUrl = new URL('/api/userinfo', env.DGG_ORIGIN);
  userInfoUrl.searchParams.set('token', accessToken);

  const response = await fetch(userInfoUrl, { signal: AbortSignal.timeout(8_000) });
  const body: unknown = await response.json().catch(() => null);
  const identity = dggUserInfoSchema.safeParse(body);
  if (!response.ok || !identity.success) {
    throw new AuthenticationError('Destiny returned an invalid user profile.');
  }
  return identity.data;
}

async function consumeLoginTransaction(
  state: string,
  db: Database,
): Promise<string> {
  const [transaction] = await db
    .delete(oauthLoginTransactions)
    .where(
      and(
        eq(oauthLoginTransactions.stateHash, sha256Hex(state)),
        gt(oauthLoginTransactions.expiresAt, new Date()),
      ),
    )
    .returning({ codeVerifier: oauthLoginTransactions.codeVerifier });

  if (!transaction) {
    throw new AuthenticationError('This login attempt expired or was already used.');
  }
  return transaction.codeVerifier;
}

export async function completeAuthorization(
  code: string,
  state: string,
  db: Database = getDatabase(),
  env: ServerEnv = getEnv(),
): Promise<{ sessionToken: string; expiresAt: Date; userId: string }> {
  const verifier = await consumeLoginTransaction(state, db);
  const accessToken = await exchangeAuthorizationCode(code, verifier, env);
  const identity = await fetchDggIdentity(accessToken, env);
  const role = radioRole(identity.userId, env);
  // Undefined leaves a column as it was (on a first sign-in, at its default).
  const flair = identity.features && resolveFlair(identity.features);

  const [user] = await db
    .insert(users)
    .values({
      dggUserId: identity.userId,
      username: identity.username,
      dggStatus: identity.status ?? '',
      dggRoles: identity.roles,
      dggFeatures: identity.features,
      flair,
      role,
    })
    .onConflictDoUpdate({
      target: users.dggUserId,
      set: {
        username: identity.username,
        dggStatus: identity.status,
        dggRoles: identity.roles,
        dggFeatures: identity.features,
        flair,
        // A configured root admin is re-asserted on every sign-in. Everyone
        // else keeps whatever the admin page granted them.
        role: role === 'admin' ? 'admin' : sql`${users.role}`,
        lastSeenAt: new Date(),
      },
    })
    .returning({ id: users.id, username: users.username, chatCheckedAt: users.chatCheckedAt });

  if (!user) throw new AuthenticationError('The local account could not be created.');

  // Someone signing in for the first time has no team or emote yet. The count
  // runs behind the login rather than in front of it: a slow or broken chat
  // archive must never be the reason nobody can sign in.
  if (!user.chatCheckedAt) {
    void refreshChatCounts({ id: user.id, username: user.username }, fetch, db).catch(() => undefined);
  }

  const sessionToken = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessions).values({
    tokenHash: sha256Hex(sessionToken),
    userId: user.id,
    expiresAt,
  });

  return { sessionToken, expiresAt, userId: user.id };
}

export function setSessionCookie(context: Context, token: string, expiresAt: Date): void {
  const env = getEnv();
  setCookie(context, SESSION_COOKIE, token, {
    expires: expiresAt,
    httpOnly: true,
    path: '/',
    sameSite: env.APP_ORIGIN.startsWith('https://') ? 'None' : 'Lax',
    secure: env.APP_ORIGIN.startsWith('https://'),
  });
}

/**
 * Signs out. With a bearer token (the player card on another site) only that
 * token ends; otherwise the listener's own sign-in, and its cookie goes.
 */
export async function clearSession(context: Context, db: Database = getDatabase()): Promise<void> {
  const bearer = readBearerToken(context);
  if (bearer !== null) {
    await db.delete(sessions).where(and(eq(sessions.tokenHash, sha256Hex(bearer)), isNotNull(sessions.site)));
    return;
  }
  const token = getCookie(context, SESSION_COOKIE);
  if (token) {
    await db.delete(sessions).where(and(eq(sessions.tokenHash, sha256Hex(token)), isNull(sessions.site)));
  }
  deleteCookie(context, SESSION_COOKIE, { path: '/' });
}

/** The token of an `Authorization: Bearer` header, or null when there's none. */
export function readBearerToken(context: Context): string | null {
  const header = context.req.header('Authorization');
  const match = header ? /^Bearer\s+([A-Za-z0-9_-]{20,200})$/.exec(header.trim()) : null;
  return match ? match[1]! : null;
}

/**
 * Who sent the request: by an embed token when it carries one (and then only
 * by that), else by the listener's own sign-in cookie. A request that sends a
 * bearer token is never also judged by its cookie.
 */
export async function getSessionUser(
  context: Context,
  db: Database = getDatabase(),
): Promise<AuthenticatedUser | null> {
  if (context.req.header('Authorization') !== undefined) {
    const bearer = readBearerToken(context);
    return bearer ? getEmbedUserByToken(bearer, db) : null;
  }
  const token = getCookie(context, SESSION_COOKIE);
  return token ? getSessionUserByToken(token, db) : null;
}

/** The listener's own sign-in (a cookie's token; never an embed token). */
export async function getSessionUserByToken(
  token: string,
  db: Database = getDatabase(),
): Promise<AuthenticatedUser | null> {
  return findSessionUser(token, null, db);
}

/** An embed token's listener, unless its site has been blocked since. */
export async function getEmbedUserByToken(
  token: string,
  db: Database = getDatabase(),
  env: ServerEnv = getEnv(),
): Promise<AuthenticatedUser | null> {
  return findSessionUser(token, getEmbedBlockedSites(env), db);
}

/** [blocked] null: the listener's own sign-in; a set: an embed token, from a site not in it. */
async function findSessionUser(
  token: string,
  blocked: Set<string> | null,
  db: Database,
): Promise<AuthenticatedUser | null> {
  const [result] = await db
    .select({
      id: users.id,
      dggUserId: users.dggUserId,
      username: users.username,
      avatarUrl: users.avatarUrl,
      role: users.role,
      team: users.team,
      flair: users.flair,
      topEmote: users.topEmote,
      dggRoles: users.dggRoles,
      dggFeatures: users.dggFeatures,
      site: sessions.site,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(
      and(
        eq(sessions.tokenHash, sha256Hex(token)),
        gt(sessions.expiresAt, new Date()),
        blocked === null ? isNull(sessions.site) : isNotNull(sessions.site),
      ),
    )
    .limit(1);

  if (!result) return null;
  const { site, ...user } = result;
  if (blocked !== null && (site === null || blocked.has(site))) return null;
  return user;
}

/**
 * A site that may ask for an embed token: an origin alone (scheme, host and
 * port, nothing after), on https, or on http for a local address while the API
 * itself runs on http. Returns it as the browser writes origins, or null.
 */
export function embedSiteOrigin(value: string, env: ServerEnv = getEnv()): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== value) return null;
  if (url.protocol === 'https:') return url.origin;
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  return url.protocol === 'http:' && local && !env.APP_ORIGIN.startsWith('https://') ? url.origin : null;
}

/**
 * An embed token for [site], made after the listener said yes on DGG Radio's
 * own page: a session of its own, tied to the site, kept as long as a sign-in.
 */
export async function createEmbedToken(
  userId: string,
  site: string,
  db: Database = getDatabase(),
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, new Date())));
  await db.insert(sessions).values({ tokenHash: sha256Hex(token), userId, expiresAt, site });
  return { token, expiresAt };
}

/** The sites a listener has connected and not disconnected, newest first. */
export async function listEmbedSites(
  userId: string,
  db: Database = getDatabase(),
): Promise<{ site: string; connectedAt: Date; expiresAt: Date }[]> {
  const rows = await db
    .select({ site: sessions.site, connectedAt: max(sessions.createdAt), expiresAt: max(sessions.expiresAt) })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), isNotNull(sessions.site), gt(sessions.expiresAt, new Date())))
    .groupBy(sessions.site)
    .orderBy(desc(max(sessions.createdAt)));
  return rows.flatMap((row) =>
    row.site && row.connectedAt && row.expiresAt ? [{ site: row.site, connectedAt: row.connectedAt, expiresAt: row.expiresAt }] : [],
  );
}

/** Ends every embed token a listener gave [site], in every browser. */
export async function revokeEmbedSite(userId: string, site: string, db: Database = getDatabase()): Promise<void> {
  await db.delete(sessions).where(and(eq(sessions.userId, userId), eq(sessions.site, site)));
}

export function readSessionTokenFromCookieHeader(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === SESSION_COOKIE) return decodeURIComponent(value.join('='));
  }
  return null;
}
