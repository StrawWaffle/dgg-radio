import { useCallback, useEffect, useState } from 'react';

export const VIDEO_SIZES = ['small', 'medium', 'large'] as const;
export type VideoSize = (typeof VIDEO_SIZES)[number];

export interface StationLayout {
  /** How big the video is on the station page. Large is theatre: full width, the panels below. */
  videoSize: VideoSize;
  setVideoSize: (size: VideoSize) => void;
  /** The station's "Up next" folded down to its heading. */
  upNextCollapsed: boolean;
  setUpNextCollapsed: (collapsed: boolean) => void;
  /** The listener's own queue folded down to its heading, apart from "Up next". */
  myQueueCollapsed: boolean;
  setMyQueueCollapsed: (collapsed: boolean) => void;
}

const STORAGE_KEY = 'dgg-radio:station-layout';

interface Stored {
  videoSize: VideoSize;
  upNextCollapsed: boolean;
  myQueueCollapsed: boolean;
}

const DEFAULTS: Stored = { videoSize: 'medium', upNextCollapsed: false, myQueueCollapsed: false };

function read(): Stored {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (typeof parsed !== 'object' || parsed === null) return DEFAULTS;
    const { videoSize, upNextCollapsed, myQueueCollapsed } = parsed as Partial<Stored>;
    return {
      videoSize: VIDEO_SIZES.includes(videoSize as VideoSize) ? (videoSize as VideoSize) : DEFAULTS.videoSize,
      upNextCollapsed: upNextCollapsed === true,
      myQueueCollapsed: myQueueCollapsed === true,
    };
  } catch {
    return DEFAULTS;
  }
}

function write(stored: Stored): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // A browser that will not store it starts from the defaults next time.
  }
}

/**
 * The listener's own arrangement of the station page, kept in this browser.
 * Read after mount, so the prerendered page and the first render agree, and
 * applied with CSS alone: the player's iframe never moves in the document.
 */
export function useStationLayout(): StationLayout {
  const [stored, setStored] = useState<Stored>(DEFAULTS);
  useEffect(() => setStored(read()), []);

  const update = useCallback((change: Partial<Stored>) => {
    setStored((current) => {
      const next = { ...current, ...change };
      write(next);
      return next;
    });
  }, []);

  return {
    videoSize: stored.videoSize,
    setVideoSize: useCallback((videoSize: VideoSize) => update({ videoSize }), [update]),
    upNextCollapsed: stored.upNextCollapsed,
    setUpNextCollapsed: useCallback((upNextCollapsed: boolean) => update({ upNextCollapsed }), [update]),
    myQueueCollapsed: stored.myQueueCollapsed,
    setMyQueueCollapsed: useCallback((myQueueCollapsed: boolean) => update({ myQueueCollapsed }), [update]),
  };
}
