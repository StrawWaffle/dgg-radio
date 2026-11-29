import { describe, expect, it } from 'vitest';
import type { QueueItem } from '../shared/contracts';
import { dropBlock, moveItem } from './reorder';

function item(id: string): QueueItem {
  return {
    id,
    media: {
      id: `media-${id}`,
      provider: 'youtube',
      providerMediaId: id,
      providerArtistId: `channel-${id}`,
      canonicalUrl: `https://www.youtube.com/watch?v=${id}`,
      title: `Track ${id}`,
      artist: 'Artist',
      durationSeconds: 120,
      thumbnailUrl: null,
    },
    requestedBy: null,
    status: 'queued',
    requestedAt: new Date(0).toISOString(),
    startedAt: null,
    upvotes: 0,
    downvotes: 0,
    myVote: 0,
  };
}

describe('queue movement controls', () => {
  const queue = [item('a'), item('b'), item('c')];

  it('moves a track one step or straight to an edge', () => {
    expect(moveItem(queue, 'c', 'up')).toEqual(['a', 'c', 'b']);
    expect(moveItem(queue, 'c', 'top')).toEqual(['c', 'a', 'b']);
    expect(moveItem(queue, 'a', 'down')).toEqual(['b', 'a', 'c']);
    expect(moveItem(queue, 'a', 'bottom')).toEqual(['b', 'c', 'a']);
  });

  it("keeps the current DJ's next turn locked at the bottom", () => {
    expect(moveItem(queue, 'a', 'bottom', 'c')).toEqual(['b', 'a', 'c']);
    expect(moveItem(queue, 'c', 'top', 'c')).toBeNull();
  });
});

describe('dropping a block of rows', () => {
  const order = ['a', 'b', 'c', 'd', 'e', 'f'];

  it('moves one row the way a single drag does', () => {
    expect(dropBlock(order, ['b'], 'b', 'e')).toEqual({ to: 4, order: ['a', 'c', 'd', 'e', 'b', 'f'] });
    expect(dropBlock(order, ['e'], 'e', 'b')).toEqual({ to: 1, order: ['a', 'e', 'b', 'c', 'd', 'f'] });
    // Without a selection, only the dragged row is the block.
    expect(dropBlock(order, [], 'a', 'c')).toEqual({ to: 2, order: ['b', 'c', 'a', 'd', 'e', 'f'] });
  });

  it('takes the rest of the selection along, in list order, whichever row was dragged', () => {
    // b and d dragged down onto e: they land after e, together.
    expect(dropBlock(order, ['b', 'd'], 'b', 'e')).toEqual({ to: 3, order: ['a', 'c', 'e', 'b', 'd', 'f'] });
    expect(dropBlock(order, ['b', 'd'], 'd', 'e')).toEqual({ to: 3, order: ['a', 'c', 'e', 'b', 'd', 'f'] });
    // Dragged up onto a, they land before it.
    expect(dropBlock(order, ['d', 'f', 'b'], 'f', 'a')).toEqual({ to: 0, order: ['b', 'd', 'f', 'a', 'c', 'e'] });
    // To the very end.
    expect(dropBlock(order, ['a', 'c'], 'a', 'f')).toEqual({ to: 4, order: ['b', 'd', 'e', 'f', 'a', 'c'] });
  });

  it('closes up a selection dropped on one of its own rows', () => {
    expect(dropBlock(order, ['a', 'c'], 'a', 'c')).toEqual({ to: 1, order: ['b', 'a', 'c', 'd', 'e', 'f'] });
  });

  it('answers null when nothing would move', () => {
    expect(dropBlock(order, ['b'], 'b', 'b')).toBeNull();
    expect(dropBlock(order, ['b', 'c'], 'b', 'c')).toBeNull();
    expect(dropBlock(order, ['b'], 'b', 'z')).toBeNull();
  });
});
