import { describe, expect, it } from 'vitest';
import { stationLinkSchema, stationSettingsSchema } from './contracts';

const link = (url: string, label = 'Community Puzzle') => stationLinkSchema.safeParse({ label, url });

describe('a station header link', () => {
  it('takes an https or http address to a named host, normalised', () => {
    expect(link('https://puzzle.example.dev').data).toEqual({
      label: 'Community Puzzle',
      url: 'https://puzzle.example.dev/',
    });
    expect(link('  http://EXAMPLE.com/a b?q=1#x  ').data?.url).toBe('http://example.com/a%20b?q=1#x');
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(document.cookie)',
    'javascript://example.com/%0aalert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'ftp://example.com/',
    'mailto:someone@example.com',
    '//example.com/',
    '/relative/path',
    'example.com',
    'https://localhost/',
    'https://127.0.0.1/',
    'https://user:secret@example.com/',
    '',
  ])('refuses %j', (url) => {
    expect(link(url).success).toBe(false);
  });

  it('refuses an address too long to be a link', () => {
    expect(link(`https://example.com/${'a'.repeat(2_100)}`).success).toBe(false);
  });

  it('keeps the label short, present and on one line', () => {
    expect(link('https://example.com/', '  Puzzle  ').data?.label).toBe('Puzzle');
    expect(link('https://example.com/', 'x'.repeat(40)).success).toBe(true);
    expect(link('https://example.com/', 'x'.repeat(41)).success).toBe(false);
    expect(link('https://example.com/', '   ').success).toBe(false);
    expect(link('https://example.com/', 'two\nlines').success).toBe(false);
  });

  it('is cleared with null as a station setting, and left alone when absent', () => {
    expect(stationSettingsSchema.parse({ headerLink: null })).toEqual({ headerLink: null });
    expect(stationSettingsSchema.parse({ description: 'x' })).toEqual({ description: 'x' });
    expect(stationSettingsSchema.safeParse({ headerLink: { label: 'x', url: 'javascript:alert(1)' } }).success).toBe(false);
  });
});
