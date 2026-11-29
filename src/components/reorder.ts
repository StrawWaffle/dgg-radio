export type MoveDestination = 'up' | 'down' | 'top' | 'bottom';

/** Where a move button sends an item, as a place in a list of `length`. */
export function placeFor(destination: MoveDestination, from: number, length: number): number {
  if (destination === 'top') return 0;
  if (destination === 'bottom') return length - 1;
  return destination === 'up' ? from - 1 : from + 1;
}

/**
 * Reorders a list by moving one item, and returns the resulting ids. Used for
 * both queues and the rule list, so it works on anything carrying an id.
 * `lockedLastId` pins an item to the bottom: it never moves and nothing can be
 * placed after it.
 */
export function moveItem<T extends { id: string }>(
  items: T[],
  itemId: string,
  destination: MoveDestination,
  lockedLastId?: string,
): string[] | null {
  if (itemId === lockedLastId) return null;
  const movable = lockedLastId ? items.filter(({ id }) => id !== lockedLastId) : [...items];
  const from = movable.findIndex(({ id }) => id === itemId);
  if (from < 0) return null;
  const to =
    destination === 'top'
      ? 0
      : destination === 'bottom'
        ? movable.length - 1
        : from + (destination === 'up' ? -1 : 1);
  if (to < 0 || to >= movable.length || to === from) return null;
  const [moved] = movable.splice(from, 1);
  movable.splice(to, 0, moved!);
  const orderedIds = movable.map(({ id }) => id);
  if (lockedLastId) orderedIds.push(lockedLastId);
  return orderedIds;
}

/**
 * Where a drag puts a block of rows. `activeId` is the row whose handle was
 * dragged and `overId` the row it was dropped on; the rest of `block` goes
 * with it, in list order, closing up behind it. Answers the block's place,
 * counted in the list without it (what the servers take), and the whole list
 * after the move, or null when nothing would move.
 */
export function dropBlock(
  order: readonly string[],
  block: readonly string[],
  activeId: string,
  overId: string,
): { to: number; order: string[] } | null {
  const from = order.indexOf(activeId);
  const over = order.indexOf(overId);
  if (from < 0 || over < 0 || from === over) return null;
  const moving = new Set([...block, activeId]);
  // Where the dragged row itself landed, as a single row's drag would put it.
  const landed = order.filter((id) => id !== activeId);
  landed.splice(over, 0, activeId);
  const to = landed.slice(0, landed.indexOf(activeId)).filter((id) => !moving.has(id)).length;
  const next = order.filter((id) => !moving.has(id));
  next.splice(to, 0, ...order.filter((id) => moving.has(id)));
  if (next.every((id, index) => id === order[index])) return null;
  return { to, order: next };
}
