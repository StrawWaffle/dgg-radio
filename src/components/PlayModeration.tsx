import { Ban, EyeOff } from 'lucide-react';
import { useState } from 'react';
import type { ApiErrorBody, PublicRule } from '../shared/contracts';
import { useToast } from './Toasts';

export interface BlockChoice {
  ruleIds: string[];
  entryType: 'track' | 'artist';
  note?: string;
  hidePlays?: boolean;
}

interface BlockDialogProps {
  subject: { title: string; artist: string };
  rules: PublicRule[];
  busy: boolean;
  /** Set where the track has already played: offers to take those plays out of the history too. */
  stationName?: string;
  onCancel: () => void;
  onConfirm: (choice: BlockChoice) => void;
}

/** Blocking a track or its artist under the station's blocklists, from a queue row, the player or the history. */
export function BlockDialog({ subject, rules, busy, stationName, onCancel, onConfirm }: BlockDialogProps) {
  const blocklists = rules.filter((rule) => rule.enforcement === 'blocklist');
  const [ruleIds, setRuleIds] = useState<string[]>([]);
  const [entryType, setEntryType] = useState<'track' | 'artist'>('track');
  const [note, setNote] = useState('');
  const [hidePlays, setHidePlays] = useState(true);

  function toggle(id: string) {
    setRuleIds((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );
  }

  return (
    <div className="dialog-backdrop" role="presentation" onClick={onCancel}>
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Block ${subject.title}`}
        onClick={(event) => event.stopPropagation()}
      >
        <h2>{stationName ? 'Block this track' : 'Block this request'}</h2>
        <p className="dialog-subject">
          <strong>{subject.title}</strong>
          <span>{subject.artist}</span>
        </p>

        <fieldset>
          <legend>What to block</legend>
          <label>
            <input type="radio" checked={entryType === 'track'} onChange={() => setEntryType('track')} />
            Just this track
          </label>
          <label>
            <input type="radio" checked={entryType === 'artist'} onChange={() => setEntryType('artist')} />
            Everything by {subject.artist}
          </label>
        </fieldset>

        <fieldset>
          <legend>Which rules does it break?</legend>
          {blocklists.length === 0 ? (
            <p className="dialog-empty">
              No blocklist rule here is one you can edit. Add one on the admin page first.
            </p>
          ) : (
            blocklists.map((rule) => (
              <label key={rule.id}>
                <input type="checkbox" checked={ruleIds.includes(rule.id)} onChange={() => toggle(rule.id)} />
                {rule.name}
              </label>
            ))
          )}
        </fieldset>

        {stationName && (
          <fieldset>
            <legend>History</legend>
            <label>
              <input type="checkbox" checked={hidePlays} onChange={(event) => setHidePlays(event.target.checked)} />
              Also hide {entryType === 'artist' ? 'every play by this artist' : 'every play of this track'} on {stationName}
            </label>
          </fieldset>
        )}

        <label className="dialog-note">
          Note (optional)
          <input
            type="text"
            value={note}
            maxLength={240}
            placeholder="Anything the next moderator should know"
            onChange={(event) => setNote(event.target.value)}
          />
        </label>

        <div className="dialog-actions">
          <button type="button" className="dialog-cancel" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || ruleIds.length === 0}
            onClick={() =>
              onConfirm({
                ruleIds,
                entryType,
                note: note.trim() || undefined,
                ...(stationName ? { hidePlays } : {}),
              })
            }
          >
            Block
          </button>
        </div>
      </div>
    </div>
  );
}

/** One play in a list somebody moderates: a station's play, or one in the QueUp archive (admins only). */
export type ModeratedPlay =
  | { kind: 'station'; id: string; title: string; artist: string; station: { slug: string; name: string } }
  | { kind: 'archive'; id: string; title: string };

async function call<T>(apiUrl: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'include',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error((payload as ApiErrorBody | null)?.error.message ?? 'That did not go through.');
  }
  return payload as T;
}

/**
 * Hide and Block on a play that has already happened, for whoever moderates the
 * station it played on. `onChanged` is told once plays have left the history, so
 * the list can drop the row or read itself again.
 */
export function PlayModerationButtons({
  apiUrl,
  play,
  onChanged,
}: {
  apiUrl: string;
  play: ModeratedPlay;
  onChanged: (hidden: 'this' | 'more' | 'none') => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [rules, setRules] = useState<PublicRule[] | null>(null);

  async function hide() {
    const reason = window.prompt(`Hide "${play.title}" from the history. Give a short reason (only mods see it):`)?.trim();
    if (!reason) return;
    if (reason.length < 3) {
      toast('The reason must be at least three characters.');
      return;
    }
    setBusy(true);
    try {
      const path = play.kind === 'station'
        ? `/api/queue/${play.id}/hide`
        : `/api/history/legacy/${encodeURIComponent(play.id)}/hide`;
      await call(apiUrl, path, { reason });
      toast(`Hid "${play.title}". Undo it from the mod log.`, 'info');
      onChanged('this');
    } catch (caught) {
      toast(caught instanceof Error ? caught.message : 'That play could not be hidden.');
    } finally {
      setBusy(false);
    }
  }

  async function openBlock() {
    if (play.kind !== 'station') return;
    setBusy(true);
    try {
      const { rules: editable } = await call<{ rules: PublicRule[] }>(
        apiUrl,
        `/api/stations/${encodeURIComponent(play.station.slug)}/block-rules`,
      );
      setRules(editable);
    } catch (caught) {
      toast(caught instanceof Error ? caught.message : 'The station rules could not be read.');
    } finally {
      setBusy(false);
    }
  }

  async function block(choice: BlockChoice) {
    if (play.kind !== 'station') return;
    setRules(null);
    setBusy(true);
    try {
      await call(apiUrl, `/api/queue/${play.id}/block`, choice);
      toast(`Blocked ${choice.entryType === 'artist' ? play.artist : `"${play.title}"`}.`, 'info');
      onChanged(choice.hidePlays ? 'more' : 'none');
    } catch (caught) {
      toast(caught instanceof Error ? caught.message : 'That could not be blocked.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="history-queue-button"
        title="Hide this play from the history and stats"
        aria-label={`Hide this play of ${play.title}`}
        disabled={busy}
        onClick={() => void hide()}
      >
        <EyeOff size={15} />
      </button>
      {play.kind === 'station' && (
        <button
          type="button"
          className="history-queue-button"
          title="Block this track or its artist"
          aria-label={`Block ${play.title}`}
          disabled={busy}
          onClick={() => void openBlock()}
        >
          <Ban size={15} />
        </button>
      )}
      {rules && play.kind === 'station' && (
        <BlockDialog
          subject={play}
          rules={rules}
          busy={busy}
          stationName={play.station.name}
          onCancel={() => setRules(null)}
          onConfirm={(choice) => void block(choice)}
        />
      )}
    </>
  );
}
