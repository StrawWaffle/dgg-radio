// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  [...document.querySelectorAll<HTMLElement>('.queue-row-selected')].map((li) =>
    within(li).getByRole('link').textContent?.trim(),
  );

afterEach(cleanup);

function setUp() {
  const onWithdraw = vi.fn(async (_ids: string[]) => true);
  const onMove = vi.fn(async (_item: QueueItem, _to: number) => null);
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
    expect(onMove).toHaveBeenLastCalledWith(items[2], 3);
    fireEvent.click(screen.getByRole('button', { name: 'Move Song 3 to the top' }));
    expect(onMove).toHaveBeenLastCalledWith(items[2], 0);
    fireEvent.click(screen.getByRole('button', { name: 'Move Song 2 to the bottom' }));
    expect(onMove).toHaveBeenLastCalledWith(items[1], 4);
  });

  it('gives every track a drag handle that names it', () => {
    setUp();
    expect(screen.getAllByRole('button', { name: /^Move Song \d: drag/ })).toHaveLength(5);
  });
});
