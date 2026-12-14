import { useEffect, type RefObject } from 'react';

/** The smallest a list is given, as in the CSS: one row stays in view. */
const MIN_LIST = 72;

/**
 * How the room left for the two queue lists is shared. Each gets up to half;
 * one that needs less than half keeps what it needs and the other gets the
 * rest. A list that is not showing (its card folded, or nothing in it) wants
 * nothing, so the other gets all of it. Neither goes below one row: if even
 * that does not fit, the column scrolls as a whole.
 */
export function splitRoom(room: number, upNext: number, mine: number): [number, number] {
  const half = room / 2;
  let split: [number, number];
  if (upNext <= half) split = [upNext, room - upNext];
  else if (mine <= half) split = [room - mine, mine];
  else split = [half, half];
  return [Math.max(Math.floor(split[0]), MIN_LIST), Math.max(Math.floor(split[1]), MIN_LIST)];
}

/**
 * Keeps `--list-room` on the queue column's two lists (Up next, then the
 * listener's own) at their share of the column's height. Applies only while
 * the column has a max height (beside the player; CSS decides): otherwise the
 * lists are left at their full length.
 */
export function useQueueSplit(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const column = ref.current;
    if (!column) return;
    let frame = 0;
    const listOf = (card: Element | undefined) => card?.querySelector<HTMLElement>('.queue-panel-body:not([hidden]) .queue-list') ?? null;

    const measure = () => {
      frame = 0;
      const cards = [...column.querySelectorAll<HTMLElement>(':scope > .queue-card')];
      const lists = [listOf(cards.find((card) => card.classList.contains('up-next-card'))), listOf(cards.find((card) => !card.classList.contains('up-next-card')))];
      const maxHeight = parseFloat(getComputedStyle(column).maxHeight);
      if (Number.isNaN(maxHeight)) {
        for (const list of lists) list?.style.removeProperty('--list-room');
        return;
      }
      // What the column holds besides the lists: headings, bars, notes and gaps.
      const shown = lists.reduce((sum, list) => sum + (list?.getBoundingClientRect().height ?? 0), 0);
      const chrome = column.scrollHeight - shown;
      const wants = lists.map((list) => list?.scrollHeight ?? 0);
      const shares = splitRoom(Math.max(maxHeight - chrome, 0), wants[0], wants[1]);
      lists.forEach((list, index) => {
        const value = `${shares[index]}px`;
        if (list && list.style.getPropertyValue('--list-room') !== value) list.style.setProperty('--list-room', value);
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };

    measure();
    window.addEventListener('resize', schedule);
    // --room follows scrolling and the player's size, and rows come and go.
    const resized = new ResizeObserver(schedule);
    resized.observe(column);
    const changed = new MutationObserver(schedule);
    changed.observe(column, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'style'] });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      resized.disconnect();
      changed.disconnect();
    };
  }, [ref]);
}
