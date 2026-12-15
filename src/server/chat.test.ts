import { describe, expect, it, vi } from 'vitest';

process.env.DATABASE_URL ??= 'postgresql://unused';
process.env.APP_ORIGIN ??= 'http://localhost:4321';
process.env.DGG_CLIENT_ID ??= 'test-client';
process.env.DGG_CLIENT_SECRET ??= 'test-secret';
process.env.DGG_REDIRECT_URI ??= 'http://localhost:4321/auth/callback';
process.env.YOUTUBE_API_KEY ??= 'test-youtube-key';

const { ChatLookupError, DANCING_EMOTES, countChatTerms, teamFromCounts, topEmoteFromCounts } =
  await import('./chat');

const ARCHIVE = 'http://archive.test';

/**
 * Answers like the archive's /counts: every term it counts, zero when unsaid,
 * in each window. The all-time and 12-month windows get other numbers, so a
 * test reading the wrong window fails.
 */
function stubChat(counts: Record<string, number>, terms: readonly string[] = ['yee', 'pepe', ...DANCING_EMOTES]): typeof fetch {
  const window = (scale: number) => Object.fromEntries(terms.map((term) => [term, (counts[term] ?? 0) * scale]));
  return vi.fn(async () =>
    new Response(JSON.stringify({ nick: 'x', windows: { all: window(10), '24m': window(1), '12m': window(0) } }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  ) as unknown as typeof fetch;
}

describe('teamFromCounts', () => {
  it('needs three quarters of the mentions to take a side', () => {
    expect(teamFromCounts(143, 5)).toBe('yee');
    expect(teamFromCounts(5, 143)).toBe('pepe');
    expect(teamFromCounts(75, 25)).toBe('yee');
    expect(teamFromCounts(74, 26)).toBeNull();
    expect(teamFromCounts(50, 50)).toBeNull();
  });

  it('leaves someone who has said neither word unassigned', () => {
    expect(teamFromCounts(0, 0)).toBeNull();
  });

  it('takes a side on a single mention, because no minimum was wanted', () => {
    expect(teamFromCounts(1, 0)).toBe('yee');
    expect(teamFromCounts(0, 1)).toBe('pepe');
  });
});

describe('topEmoteFromCounts', () => {
  it('picks the most used dancing emote', () => {
    expect(topEmoteFromCounts({ Listening: 215, AlienPls: 127, catJAM: 107 })).toBe('Listening');
  });

  it('has nobody to pick when every count is zero', () => {
    expect(topEmoteFromCounts(Object.fromEntries(DANCING_EMOTES.map((e) => [e, 0])))).toBeNull();
  });

  it('ignores terms that are not dancing emotes', () => {
    expect(topEmoteFromCounts({ yee: 900, catJAM: 3 })).toBe('catJAM');
  });

  it('breaks a tie the same way every time', () => {
    const first = topEmoteFromCounts({ catJAM: 9, AlienPls: 9 });
    expect(first).toBe('AlienPls');
    expect(topEmoteFromCounts({ AlienPls: 9, catJAM: 9 })).toBe(first);
  });
});

describe('countChatTerms', () => {
  it('asks the archive once for every term and reads the last 24 months', async () => {
    const fetcher = stubChat({ yee: 143, pepe: 5, Listening: 215 });

    const counts = await countChatTerms('strawwaffle', fetcher, ARCHIVE);

    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(vi.mocked(fetcher).mock.calls[0]![0])).toBe(`${ARCHIVE}/counts/strawwaffle`);
    expect(counts.yee).toBe(143);
    expect(counts.Listening).toBe(215);
    expect(counts.pepeJAM).toBe(0);
  });

  it('refuses an answer missing a term rather than reading it as zero', async () => {
    const fetcher = stubChat({ yee: 1 }, ['yee', 'pepe']);

    await expect(countChatTerms('strawwaffle', fetcher, ARCHIVE)).rejects.toMatchObject({
      code: 'CHAT_LOOKUP_FAILED',
    });
  });

  it('reports a refusal rather than reading it as silence', async () => {
    const fetcher = vi.fn(async () => new Response('no', { status: 503 })) as unknown as typeof fetch;

    await expect(countChatTerms('strawwaffle', fetcher, ARCHIVE)).rejects.toBeInstanceOf(ChatLookupError);
  });

  it('reports an unreachable archive as a lookup failure', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;

    await expect(countChatTerms('strawwaffle', fetcher, ARCHIVE)).rejects.toBeInstanceOf(ChatLookupError);
  });

  it('treats an unknown username as saying nothing, since the archive answers zero', async () => {
    const counts = await countChatTerms('nobody', stubChat({}), ARCHIVE);

    expect(teamFromCounts(counts.yee!, counts.pepe!)).toBeNull();
    expect(topEmoteFromCounts(counts)).toBeNull();
  });
});
