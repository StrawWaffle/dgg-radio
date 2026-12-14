// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem } from '../shared/contracts';
import MyQueue from './MyQueue';

function item(n: number): QueueItem {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    media: {
      id: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      provider: 'youtube',
      providerMediaId: `video${n}`,
      providerArtistId: null,
      canonicalUrl: `https://www.youtube.com/watch?v=video${n}`,
      title: `Song ${n}`,
      artist: 'Made-up Band',
      durationSeconds: 180,
      thumbnailUrl: null,
    },
    requestedBy: null,
    status: 'queued',
    requestedAt: new Date().toISOString(),
    startedAt: null,
    upvotes: 0,
    downvotes: 0,
    myVote: 0,
  } as unknown as QueueItem;
}

const items = [1, 2, 3, 4, 5].map(item);
const row = (title: string) => screen.getByText(title).closest('li')!;
const selected = () =>
  [...document.querySelectorAll<HTMLElement>('.row-selected')].map((li) =>
    within(li).getByRole('link').textContent?.trim(),
  );

afterEach(cleanup);

function setUp() {
  const onWithdraw = vi.fn(async (_ids: string[]) => true);
  const onMove = vi.fn(async (_ids: string[], _to: number) => null);
  const view = render(<MyQueue items={items} busy={false} onMove={onMove} onWithdraw={onWithdraw} />);
  return { onWithdraw, onMove, view };
}

describe("selecting in the listener's own queue", () => {
  it('selects by clicking the empty part of rows, with Ctrl, Cmd and Shift for more', () => {
    setUp();
    expect(screen.queryByRole('toolbar', { name: 'Selected tracks' })).toBeNull();

    fireEvent.click(row('Song 2'));
    expect(selected()).toEqual(['Song 2']);
    fireEvent.click(row('Song 4'), { shiftKey: true });
    expect(selected()).toEqual(['Song 2', 'Song 3', 'Song 4']);
    fireEvent.click(row('Song 3'), { ctrlKey: true });
    expect(selected()).toEqual(['Song 2', 'Song 4']);
    fireEvent.click(row('Song 5'), { metaKey: true });
    expect(selected()).toEqual(['Song 2', 'Song 4', 'Song 5']);
    expect(screen.getByRole('toolbar', { name: 'Selected tracks' }).textContent).toContain('3 selected');
  });

  it("leaves clicks on the row's links and buttons to them", () => {
    const { onWithdraw } = setUp();
    fireEvent.click(screen.getByRole('link', { name: /Song 1/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Take Song 1 out of your queue' }));
    expect(selected()).toEqual([]);
    expect(onWithdraw).toHaveBeenCalledWith([items[0]!.id]);
  });

  it('removes the selection in queue order once confirmed, then forgets it', async () => {
    const { onWithdraw } = setUp();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(row('Song 4'));
    fireEvent.click(row('Song 1'), { ctrlKey: true });

    fireEvent.click(screen.getByRole('button', { name: 'Remove selected' }));
    expect(confirm).toHaveBeenCalledWith('Take 2 tracks out of your queue?');
    await vi.waitFor(() => expect(onWithdraw).toHaveBeenCalledWith([items[0]!.id, items[3]!.id]));
    await vi.waitFor(() => expect(selected()).toEqual([]));
    confirm.mockRestore();
  });

  it('keeps the selection when the removal is not confirmed', () => {
    const { onWithdraw } = setUp();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(row('Song 1'));
    fireEvent.click(row('Song 2'), { shiftKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Remove selected' }));
    expect(onWithdraw).not.toHaveBeenCalled();
    expect(selected()).toEqual(['Song 1', 'Song 2']);
    confirm.mockRestore();
  });

  it('clears the selection with its button or Escape, and selects from the keyboard', () => {
    setUp();
    fireEvent.click(row('Song 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(selected()).toEqual([]);

    const box = screen.getByRole('checkbox', { name: 'Select Song 3' });
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Song 5' }), { shiftKey: true });
    expect(selected()).toEqual(['Song 3', 'Song 4', 'Song 5']);
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(selected()).toEqual([]);
  });

  it('keeps focus in the list after a click, so Escape clears what the mouse selected', () => {
    setUp();
    fireEvent.click(row('Song 2'));
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Select Song 2' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(selected()).toEqual([]);
  });

  it('forgets selected tracks that leave the queue', () => {
    const { onWithdraw, onMove, view } = setUp();
    fireEvent.click(row('Song 2'));
    fireEvent.click(row('Song 3'), { shiftKey: true });
    view.rerender(
      <MyQueue items={items.filter((entry) => entry.media.title !== 'Song 2')} busy={false} onMove={onMove} onWithdraw={onWithdraw} />,
    );
    expect(selected()).toEqual(['Song 3']);
  });
});

describe('moving a track in your own queue', () => {
  it('sends the move buttons as a place in the list', () => {
    const { onMove } = setUp();
    fireEvent.click(screen.getByRole('button', { name: 'Move Song 3 down' }));
    expect(onMove).toHaveBeenLastCalledWith([items[2]!.id], 3);
    fireEvent.click(screen.getByRole('button', { name: 'Move Song 3 to the top' }));
    expect(onMove).toHaveBeenLastCalledWith([items[2]!.id], 0);
    fireEvent.click(screen.getByRole('button', { name: 'Move Song 2 to the bottom' }));
    expect(onMove).toHaveBeenLastCalledWith([items[1]!.id], 4);
  });

  it('sends the selection to the top or bottom as one block in queue order, and keeps it selected', async () => {
    const { onMove, view } = setUp();
    fireEvent.click(row('Song 4'));
    fireEvent.click(row('Song 2'), { ctrlKey: true });

    fireEvent.click(screen.getByRole('button', { name: 'Move to top' }));
    expect(onMove).toHaveBeenLastCalledWith([items[1]!.id, items[3]!.id], 0);
    // The queue comes back in its new order, with the same two still selected.
    const moved = [items[1]!, items[3]!, items[0]!, items[2]!, items[4]!];
    view.rerender(<MyQueue items={moved} busy={false} onMove={onMove} onWithdraw={vi.fn(async () => true)} />);
    await vi.waitFor(() => expect(selected()).toEqual(['Song 2', 'Song 4']));

    // To the bottom: after the three tracks that are not moving.
    fireEvent.click(screen.getByRole('button', { name: 'Move to bottom' }));
    expect(onMove).toHaveBeenLastCalledWith([items[1]!.id, items[3]!.id], 3);
    expect(selected()).toEqual(['Song 2', 'Song 4']);
  });

  it('gives every track a drag handle that names it', () => {
    setUp();
    expect(screen.getAllByRole('button', { name: /^Move Song \d: drag/ })).toHaveLength(5);
  });

  describe('by keyboard, with the handle', () => {
    // jsdom lays nothing out, so each row gets a 60px slot by its place in the list.
    let rects: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const li = this.closest('li');
        const index = li ? [...li.parentElement!.children].indexOf(li) : 0;
        return DOMRect.fromRect({ x: 0, y: index * 60, width: 300, height: 60 });
      });
    });
    afterEach(() => rects.mockRestore());

    const drag = async (title: string, steps: number) => {
      const handle = screen.getByRole('button', { name: new RegExp(`^Move ${title}: drag`) });
      handle.focus();
      await act(async () => fireEvent.keyDown(handle, { code: 'Space', key: ' ' }));
      for (let step = 0; step < steps; step += 1) {
        await act(async () => fireEvent.keyDown(document, { code: 'ArrowDown', key: 'ArrowDown' }));
      }
      return handle;
    };

    it('moves the whole selection with any selected row, in queue order, and shows the count', async () => {
      const { onMove } = setUp();
      fireEvent.click(row('Song 1'));
      fireEvent.click(row('Song 3'), { ctrlKey: true });

      const handle = await drag('Song 3', 2);
      expect(row('Song 3').dataset.carrying).toBe('2 tracks');
      expect(row('Song 1').className).toContain('row-carried');
      expect(row('Song 2').className).not.toContain('row-carried');
      await act(async () => fireEvent.keyDown(handle, { code: 'Space', key: ' ' }));

      // Both go, Song 1 first as in the queue, to one place in the rest of it.
      expect(onMove).toHaveBeenCalledWith([items[0]!.id, items[2]!.id], 2);
      expect(document.querySelectorAll('.row-carried')).toHaveLength(0);
    });

    it('moves only the dragged row when it is not in the selection', async () => {
      const { onMove } = setUp();
      fireEvent.click(row('Song 4'));
      const handle = await drag('Song 1', 2);
      expect(row('Song 1').dataset.carrying).toBeUndefined();
      await act(async () => fireEvent.keyDown(handle, { code: 'Space', key: ' ' }));
      expect(onMove).toHaveBeenCalledWith([items[0]!.id], 2);
    });
  });
});

describe('tracks over the limit while the queue is busy', () => {
  it('marks only the tracks longer than the limit for now as waiting', () => {
    const long = { ...item(6), media: { ...item(6).media, title: 'Long Song', durationSeconds: 600 } } as QueueItem;
    render(
      <MyQueue
        items={[items[0]!, long]}
        busy={false}
        busyLimit={{ seconds: 300, people: 4 }}
        onMove={vi.fn(async () => null)}
        onWithdraw={vi.fn(async () => true)}
      />,
    );
    expect(within(row('Long Song')).getByText(/waits, over 5:00 for now/).getAttribute('title')).toBe(
      'Longer than the 5:00 limit while 4 people are in the queue, so it waits until the queue is smaller. Shorter tracks in the same queue play first.',
    );
    expect(within(row('Song 1')).queryByText(/waits/)).toBeNull();
  });
});

describe("searching the listener's own queue", () => {
  const scrolled: string[] = [];
  beforeEach(() => {
    scrolled.length = 0;
    // jsdom has no layout, so it has no scrollIntoView either.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.textContent ?? '');
    };
  });

  const songs = [
    { ...item(1), media: { ...item(1).media, title: 'Halo', artist: 'Beyoncé' } },
    { ...item(2), media: { ...item(2).media, title: 'Something else', artist: 'Nobody' } },
    { ...item(3), media: { ...item(3).media, title: 'Crazy in Love', artist: 'Beyonce' } },
  ] as QueueItem[];
  const found = () => [...document.querySelectorAll('.queue-row-found')].map((li) => within(li as HTMLElement).getByRole('link').textContent?.trim());

  it('steps through title and artist matches, ignoring accents, and keeps the list whole', () => {
    const onCloseSearch = vi.fn();
    render(<MyQueue items={songs} busy={false} onMove={vi.fn()} onWithdraw={vi.fn()} searching onCloseSearch={onCloseSearch} />);
    const box = screen.getByRole('searchbox', { name: 'Search your queue' });

    fireEvent.change(box, { target: { value: 'beyonce' } });
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(found()).toEqual(['Halo']);
    expect(document.querySelectorAll('.queue-row-match')).toHaveLength(2);
    expect(document.querySelectorAll('.queue-row')).toHaveLength(3);

    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByText('2 of 2')).toBeTruthy();
    expect(found()).toEqual(['Crazy in Love']);
    expect(scrolled.at(-1)).toContain('Crazy in Love');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(found()).toEqual(['Halo']);
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(found()).toEqual(['Crazy in Love']);

    fireEvent.change(box, { target: { value: 'nothing like it' } });
    expect(screen.getByText('None')).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(onCloseSearch).toHaveBeenCalled();
  });

  it('shows a revealed track for a moment', () => {
    vi.useFakeTimers();
    try {
      render(<MyQueue items={songs} busy={false} onMove={vi.fn()} onWithdraw={vi.fn()} reveal={{ id: songs[2].id, at: 1 }} />);
      expect(found()).toEqual(['Crazy in Love']);
      expect(scrolled.at(-1)).toContain('Crazy in Love');
      act(() => vi.advanceTimersByTime(3_000));
      expect(found()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
