import { useCallback, useEffect, useState } from 'react';

/**
 * "Show me as listening": whether this listener's name is listed as listening
 * while they play a station, on the API's public listeners list that Glorp
 * shows in destiny.gg chat. On unless turned off. Kept in this browser, like
 * the page's other choices, since listeners have no stored settings.
 */
export const SHOW_LISTENING_KEY = 'dgg-radio:show-listening';

export function readShowListening(storage: Pick<Storage, 'getItem'> = window.localStorage): boolean {
  try {
    return storage.getItem(SHOW_LISTENING_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function writeShowListening(show: boolean, storage: Pick<Storage, 'setItem'> = window.localStorage): void {
  try {
    storage.setItem(SHOW_LISTENING_KEY, show ? 'on' : 'off');
  } catch {
    // A browser that will not store it starts from on next time.
  }
}

/** Read after mount, so the prerendered page and the first render agree. */
export function useShowListening(): [boolean, (show: boolean) => void] {
  const [show, setShow] = useState(true);
  useEffect(() => setShow(readShowListening()), []);
  const change = useCallback((next: boolean) => {
    writeShowListening(next);
    setShow(next);
  }, []);
  return [show, change];
}
