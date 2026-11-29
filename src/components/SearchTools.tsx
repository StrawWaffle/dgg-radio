import { Play, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SearchProvider, SearchResult } from '../shared/contracts';
import './SearchTools.css';

/**
 * The search result being previewed, if any. One at a time across the app, and
 * while one is open the station's audio is silenced for this listener only:
 * the station keeps playing, in step, and comes back when the preview closes.
 */
interface PreviewState {
  previewUrl: string | null;
  setPreviewUrl: (url: string | null) => void;
  /** Closes this preview if it is still the open one. */
  closePreview: (url: string) => void;
}

const PreviewContext = createContext<PreviewState | null>(null);

/**
 * A result's quality mark: SD, HD, 4K or 8K for YouTube, the best bitrate for
 * SoundCloud. SD stands out, because it is the one worth avoiding.
 */
export function QualityMark({ result }: { result: SearchResult }) {
  if (!result.quality) return null;
  const low = result.provider === 'youtube' && result.quality.label === 'SD';
  return (
    <abbr className={`search-quality${low ? ' search-quality-low' : ''}`} title={result.quality.detail}>
      {result.quality.label}
    </abbr>
  );
}

export function PreviewProvider({ children, onChange }: { children: ReactNode; onChange: (previewing: boolean) => void }) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => onChange(previewUrl !== null), [onChange, previewUrl]);
  const closePreview = useCallback(
    (url: string) => setPreviewUrl((current) => (current === url ? null : current)),
    [],
  );
  const value = useMemo(() => ({ previewUrl, setPreviewUrl, closePreview }), [previewUrl, closePreview]);
  return <PreviewContext.Provider value={value}>{children}</PreviewContext.Provider>;
}

function usePreview(): PreviewState {
  const preview = useContext(PreviewContext);
  if (!preview) throw new Error('Search previews need a PreviewProvider above them');
  return preview;
}

const PROVIDER_LABELS: Record<SearchProvider, string> = {
  all: 'All',
  youtube: 'YouTube',
  soundcloud: 'SoundCloud',
};

/** All, or one provider's full page of results. */
export function ProviderFilter({
  value,
  onChange,
  disabled = false,
}: {
  value: SearchProvider;
  onChange: (provider: SearchProvider) => void;
  disabled?: boolean;
}) {
  return (
    <div className="provider-filter" role="group" aria-label="Search where">
      {(Object.keys(PROVIDER_LABELS) as SearchProvider[]).map((provider) => (
        <button
          key={provider}
          type="button"
          aria-pressed={value === provider}
          disabled={disabled}
          onClick={() => onChange(provider)}
        >
          {PROVIDER_LABELS[provider]}
        </button>
      ))}
    </div>
  );
}

export function PreviewButton({ result }: { result: SearchResult }) {
  const { previewUrl, setPreviewUrl } = usePreview();
  const open = previewUrl === result.url;
  return (
    <button
      type="button"
      className="preview-button"
      aria-pressed={open}
      aria-label={open ? `Close the preview of ${result.title}` : `Preview ${result.title}`}
      title={open ? 'Close the preview' : 'Preview here. The station is muted for you while it plays.'}
      onClick={() => setPreviewUrl(open ? null : result.url)}
    >
      {open ? <X size={15} /> : <Play size={15} />}
    </button>
  );
}

/** The provider's own embed for a result, or null when it is not a link we can embed. */
export function previewSource(result: SearchResult): string | null {
  if (result.provider === 'soundcloud') {
    return `https://w.soundcloud.com/player/?url=${encodeURIComponent(result.url)}&auto_play=true&visual=false&hide_related=true&show_comments=false&show_reposts=false`;
  }
  try {
    const url = new URL(result.url);
    const id = url.hostname === 'youtu.be' ? url.pathname.slice(1) : url.searchParams.get('v');
    return id ? `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0` : null;
  } catch {
    return null;
  }
}

/** The open preview, under its result. Unmounting it (a new search, another page) closes it. */
export function PreviewPlayer({ result }: { result: SearchResult }) {
  const { previewUrl, closePreview } = usePreview();
  const open = previewUrl === result.url;
  useEffect(() => {
    if (!open) return;
    return () => closePreview(result.url);
  }, [open, closePreview, result.url]);
  const source = open ? previewSource(result) : null;
  if (!source) return null;
  return (
    <div className={`search-preview search-preview-${result.provider}`}>
      <iframe
        src={source}
        title={`Preview of ${result.title}`}
        allow="autoplay; encrypted-media"
        loading="lazy"
      />
    </div>
  );
}
