import { useEffect, type RefObject } from 'react';

/** The gap the sticky queue column keeps from the window's edges (its `top` in CSS). */
const EDGE = 20;
/** Below this the column stops shrinking with the window and runs on below it. */
const MIN_ROOM = 240;

/**
 * Keeps `--room` on the element at the height from its top, or the top it
 * sticks at, down to the window's bottom edge. A column no taller than that
 * ends inside the window wherever the page is scrolled, so the end of a list
 * scrolling inside it can always be reached. CSS decides where it applies.
 */
export function useRoomBelow(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const top = Math.max(element.getBoundingClientRect().top, EDGE);
      element.style.setProperty('--room', `${Math.max(window.innerHeight - top - EDGE, MIN_ROOM)}px`);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    // The player changing size, or a message above it, moves the column without a scroll.
    const observer = new ResizeObserver(schedule);
    observer.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer.disconnect();
    };
  }, [ref]);
}
