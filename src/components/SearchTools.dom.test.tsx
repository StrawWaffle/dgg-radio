// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchPath } from '../client/search';
import type { SearchResult } from '../shared/contracts';
import { PreviewButton, PreviewPlayer, PreviewProvider, previewSource } from './SearchTools';

const result = (id: string, provider: SearchResult['provider'] = 'youtube'): SearchResult => ({
  provider,
  url: provider === 'youtube' ? `https://www.youtube.com/watch?v=${id}` : `https://soundcloud.com/artist/${id}`,
  title: `Track ${id}`,
  artist: 'Artist',
  durationSeconds: 100,
  thumbnailUrl: null,
});

function Results({ results, onChange }: { results: SearchResult[]; onChange: (previewing: boolean) => void }) {
  return (
    <PreviewProvider onChange={onChange}>
      <ul>
        {results.map((entry) => (
          <li key={entry.url}>
            <PreviewButton result={entry} />
            <PreviewPlayer result={entry} />
          </li>
        ))}
      </ul>
    </PreviewProvider>
  );
}

afterEach(cleanup);

describe('search previews', () => {
  it('plays one preview at a time and silences the station only while one is open', () => {
    const onChange = vi.fn();
    const { rerender } = render(<Results results={[result('aaa'), result('bbb', 'soundcloud')]} onChange={onChange} />);
    expect(onChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole('button', { name: 'Preview Track aaa' }));
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(document.querySelectorAll('iframe')).toHaveLength(1);
    expect(document.querySelector('iframe')!.src).toContain('youtube-nocookie.com/embed/aaa');

    // Opening another closes the first.
    fireEvent.click(screen.getByRole('button', { name: 'Preview Track bbb' }));
    expect(document.querySelectorAll('iframe')).toHaveLength(1);
    expect(document.querySelector('iframe')!.src).toContain('w.soundcloud.com/player');
    expect(onChange).toHaveBeenLastCalledWith(true);

    fireEvent.click(screen.getByRole('button', { name: 'Close the preview of Track bbb' }));
    expect(document.querySelectorAll('iframe')).toHaveLength(0);
    expect(onChange).toHaveBeenLastCalledWith(false);

    // A new search that drops the open result closes its preview too.
    fireEvent.click(screen.getByRole('button', { name: 'Preview Track aaa' }));
    rerender(<Results results={[result('ccc')]} onChange={onChange} />);
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it('embeds what it can', () => {
    expect(previewSource(result('xyz'))).toBe('https://www.youtube-nocookie.com/embed/xyz?autoplay=1&rel=0');
    expect(previewSource({ ...result('x'), url: 'https://youtu.be/short1' })).toContain('/embed/short1');
  });
});

describe('the search route', () => {
  it('names a provider only when one was chosen', () => {
    expect(searchPath('boards of canada', 'all')).toBe('/api/search?q=boards+of+canada');
    expect(searchPath('boc', 'soundcloud')).toBe('/api/search?q=boc&provider=soundcloud');
  });
});
