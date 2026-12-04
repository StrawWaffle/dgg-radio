import { useEffect, useState, type CSSProperties, type RefObject } from 'react';
import './VolumeBubble.css';

/** How long the percentage stays up after the slider last moved. */
const LINGER_MS = 900;

/**
 * The slider's position as a percentage, shown above its thumb while the
 * slider is dragged, stepped with the keys or turned with the wheel. It sits
 * in the slider's wrapper, which `.volume-bubble-anchor` positions.
 */
export default function VolumeBubble({ slider, value }: { slider: RefObject<HTMLInputElement | null>; value: number }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const element = slider.current;
    if (!element) return;
    let held = false;
    let timer: number | undefined;
    const linger = () => {
      window.clearTimeout(timer);
      setShown(true);
      if (!held) timer = window.setTimeout(() => setShown(false), LINGER_MS);
    };
    const press = () => {
      held = true;
      window.clearTimeout(timer);
      setShown(true);
    };
    const release = () => {
      if (!held) return;
      held = false;
      linger();
    };
    element.addEventListener('pointerdown', press);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    element.addEventListener('input', linger);
    element.addEventListener('wheel', linger, { passive: true });
    return () => {
      window.clearTimeout(timer);
      element.removeEventListener('pointerdown', press);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      element.removeEventListener('input', linger);
      element.removeEventListener('wheel', linger);
    };
  }, [slider]);
  return (
    <span className="volume-bubble" hidden={!shown} aria-hidden="true" style={{ '--volume': value } as CSSProperties}>
      {value}%
    </span>
  );
}
