import { useEffect, useRef, type RefObject } from 'react';

/**
 * How far a pixel-mode wheel has to travel for one step. A mouse notch is about
 * 100 pixels in Chromium, so it makes one step; a trackpad's run of small
 * deltas adds up to one every so often instead of one per event.
 */
const PIXELS_PER_STEP = 40;

/** How far one step of the wheel over a volume slider moves it, out of 100. */
export const VOLUME_WHEEL_STEP = 10;

/**
 * Calls `onStep` with +1 when the wheel turns up over the element and -1 when
 * it turns down, and keeps the page from scrolling meanwhile. React's own
 * `onWheel` is passive and cannot cancel the scroll, so this listens directly.
 */
export function useWheelStep<Element extends HTMLElement>(
  ref: RefObject<Element | null>,
  onStep: (direction: 1 | -1) => void,
): void {
  const stepRef = useRef(onStep);
  stepRef.current = onStep;

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let travelled = 0;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      if (event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) {
        stepRef.current(event.deltaY < 0 ? 1 : -1);
        return;
      }
      // A turn the other way starts counting again.
      if (Math.sign(travelled) !== Math.sign(event.deltaY)) travelled = 0;
      travelled += event.deltaY;
      if (Math.abs(travelled) < PIXELS_PER_STEP) return;
      travelled = 0;
      stepRef.current(event.deltaY < 0 ? 1 : -1);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [ref]);
}
