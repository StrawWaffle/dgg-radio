import { describe, expect, it } from 'vitest';
import { DGG_ORIGIN, type ServerEnv } from './env';
import { dggUserInfoSchema, embedSiteOrigin, radioRole } from './auth';
import { getEmbedBlockedSites } from './env';

const env: ServerEnv = {
  DATABASE_URL: 'postgresql://unused',
  APP_ORIGIN: 'http://localhost:4321',
  PORT: 8787,
  DGG_CLIENT_ID: 'test-client',
  DGG_CLIENT_SECRET: 'test-secret',
  DGG_REDIRECT_URI: 'http://localhost:4321/auth/callback',
  DGG_ORIGIN,
  DGG_AUTHORIZE_ORIGIN: DGG_ORIGIN,
  ADMIN_DGG_USER_IDS: '1001, 1002',
  CHAT_ARCHIVE_URL: 'http://archive.test',
  CHAT_RELAY_URL: undefined,
  EMBED_BLOCKED_SITES: '',
  YOUTUBE_API_KEY: 'test-key',
  YOUTUBE_SEARCH: 'innertube',
};

describe("destiny.gg's profile", () => {
  const full = { userId: 7, username: 'Viewer', status: 'Active', roles: ['USER'], features: ['flair13'] };

  it('reads a full profile, with the id as text', () => {
    expect(dggUserInfoSchema.parse(full)).toEqual({ ...full, userId: '7' });
  });

  it('signs in with only an id and a name, or when the rest changed shape', () => {
    expect(dggUserInfoSchema.parse({ userId: '7', username: 'Viewer' })).toEqual({ userId: '7', username: 'Viewer' });
    const odd = dggUserInfoSchema.parse({ ...full, status: 1, roles: 'USER', features: [{ name: 'flair13' }] });
    expect(odd).toEqual({ userId: '7', username: 'Viewer' });
  });

  it('refuses a profile without an id or a name', () => {
    expect(dggUserInfoSchema.safeParse({ username: 'Viewer' }).success).toBe(false);
    expect(dggUserInfoSchema.safeParse({ userId: 7, username: '' }).success).toBe(false);
  });
});

describe('radio roles', () => {
  it('grants admin only to a configured root admin, by Destiny user id', () => {
    expect(radioRole('1001', env)).toBe('admin');
    expect(radioRole('1002', env)).toBe('admin');
    expect(radioRole('1003', env)).toBe('listener');
  });
});

describe('sites that may connect the player card', () => {
  const live: ServerEnv = { ...env, APP_ORIGIN: 'https://strawwaffle.dev' };

  it('takes an https origin alone, as the browser writes it', () => {
    expect(embedSiteOrigin('https://play.dggtrivia.workers.dev', live)).toBe('https://play.dggtrivia.workers.dev');
    expect(embedSiteOrigin('https://example.com:8443', live)).toBe('https://example.com:8443');
  });

  it('refuses anything more or less than an origin, and http on a live station', () => {
    for (const value of [
      'https://example.com/',
      'https://example.com/puzzle',
      'https://example.com?x=1',
      'https://EXAMPLE.com',
      'example.com',
      'http://example.com',
      'http://localhost:4321',
      'javascript:alert(1)',
      'null',
      '',
    ]) {
      expect(embedSiteOrigin(value, live), value).toBeNull();
    }
  });

  it('takes a local http page while the station itself runs locally', () => {
    expect(embedSiteOrigin('http://localhost:4321', env)).toBe('http://localhost:4321');
    expect(embedSiteOrigin('http://127.0.0.1:8080', env)).toBe('http://127.0.0.1:8080');
    expect(embedSiteOrigin('http://example.com', env)).toBeNull();
  });

  it('reads the blocked sites as origins, ignoring spaces and a trailing slash', () => {
    const blocked = getEmbedBlockedSites({ ...env, EMBED_BLOCKED_SITES: ' https://bad.example/ ,https://worse.example,' });
    expect([...blocked]).toEqual(['https://bad.example', 'https://worse.example']);
    expect(getEmbedBlockedSites(env).size).toBe(0);
  });
});
