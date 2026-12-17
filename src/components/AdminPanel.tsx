import {
  Activity,
  Gauge,
  ArrowDownToLine,
  ArrowUpToLine,
  Ban,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Eye,
  ListMusic,
  RadioTower,
  Loader2,
  MonitorPlay,
  ScrollText,
  Shield,
  Pencil,
  RefreshCw,
  SlidersHorizontal,
  ToggleLeft,
  ToggleRight,
  Trash2,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useState, type SubmitEvent } from 'react';
import type {
  LookupQuotaReport,
  StreamWatchStatus,
  WatchPlatform,
  StationMember,
  StationListing,
  StationModerator,
  StationSnapshot,
  RuleChange,
  RuleEditor,
  RuleEntrySummary,
  RuleSummary,
  SharedRule,
  PlaybackRegion,
  ModerationEntry,
  ModerationLog,
  OperationsSnapshot,
  SearchResult,
  UserRole,
  WatcherEmbedSettings,
  WatcherLayout,
} from '../shared/contracts';
import {
  STATION_LINK_LABEL_MAX,
  QUEUE_TIMER_MAX_MINUTES,
  TRACK_LENGTH_LIMIT_MAX_SECONDS,
  stationLinkSchema,
  WATCHER_INSET_RANGE,
  WATCHER_ROAM_RANGE,
  WATCHER_SIZE_RANGE,
  WATCHER_SPEED_RANGE,
  watcherColors,
  watcherEntrances,
  watcherLayouts,
  watcherMotions,
  watcherNames,
  watcherShows,
  watchPlatforms,
  type ActiveConnection,
} from '../shared/contracts';
import { moveItem, type MoveDestination } from './reorder';
import { stationPath, stationSlugFromSearch } from '../client/station';
import { MAIN_STATION_SLUG, type ConnectionKind } from '../shared/stationConnection';
import './AdminPanel.css';
import { BASE_PATH, sitePath } from '../client/paths';
import { smallThumbnail } from '../client/thumbnails';

interface AdminPanelProps {
  apiUrl: string;
}

type Settings = StationSnapshot['settings'];

const REGION_HINT = 'The country the YouTube availability checks run against.';

const TABS = [
  { id: 'station', label: 'Station', icon: SlidersHorizontal },
  { id: 'people', label: 'People', icon: Users },
  { id: 'log', label: 'Log', icon: ScrollText },
  { id: 'server', label: 'Server', icon: Activity },
  { id: 'stations', label: 'Stations', icon: RadioTower },
  { id: 'obs', label: 'OBS', icon: MonitorPlay },
] as const;

export type AdminTab = (typeof TABS)[number]['id'];

/**
 * What a station's own settings page shows. The rest is the site's, so only a
 * site admin sees it, and only on `/admin`, never under another station's name.
 */
const STATION_TABS = new Set<AdminTab>(['station', 'obs', 'log']);

/** A station's mods (not its owner) see its log and nothing else. */
const MOD_TABS = new Set<AdminTab>(['log']);

/** The open tab lives in the URL hash, so a reload or a shared link reopens it. */
export function tabFromHash(hash: string): AdminTab {
  const id = hash.replace(/^#/, '');
  return TABS.some((tab) => tab.id === id) ? (id as AdminTab) : 'station';
}

type CooldownUnit = 'minutes' | 'hours' | 'days';

const COOLDOWN_UNIT_SECONDS: Record<CooldownUnit, number> = {
  minutes: 60,
  hours: 3_600,
  days: 86_400,
};

export function cooldownParts(seconds: number): { amount: number; unit: CooldownUnit } {
  if (seconds % COOLDOWN_UNIT_SECONDS.days === 0) {
    return { amount: seconds / COOLDOWN_UNIT_SECONDS.days, unit: 'days' };
  }
  if (seconds % COOLDOWN_UNIT_SECONDS.hours === 0) {
    return { amount: seconds / COOLDOWN_UNIT_SECONDS.hours, unit: 'hours' };
  }
  return { amount: seconds / COOLDOWN_UNIT_SECONDS.minutes, unit: 'minutes' };
}

export function cooldownSeconds(amount: number, unit: CooldownUnit): number {
  return Math.round(amount * COOLDOWN_UNIT_SECONDS[unit]);
}

const BYTE_UNITS = ['bytes', 'kB', 'MB', 'GB', 'TB'] as const;

/** PostgreSQL's own 1024-based units, so the figures match `pg_size_pretty`. */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${value} ${value === 1 ? 'byte' : 'bytes'}`;
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${BYTE_UNITS[unit]}`;
}

export function formatShare(share: number): string {
  const percent = share * 100;
  if (percent > 0 && percent < 0.1) return '<0.1%';
  return `${percent.toFixed(1)}%`;
}

export function elapsedTime(from: string, to: string): string {
  const seconds = Math.max(0, Math.floor((new Date(to).getTime() - new Date(from).getTime()) / 1_000));
  if (seconds < 60) return `${seconds}s`;

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${seconds % 60 ? ` ${seconds % 60}s` : ''}`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`;

  const days = Math.floor(hours / 24);
  return `${days}d${hours % 24 ? ` ${hours % 24}h` : ''}`;
}

export default function AdminPanel({ apiUrl }: AdminPanelProps) {
  // `/admin?station=<slug>` manages that station; plain `/admin` is the main station.
  const [station] = useState(() =>
    typeof window === 'undefined' ? MAIN_STATION_SLUG : stationSlugFromSearch(window.location.search),
  );
  const [me, setMe] = useState<StationSnapshot['me']>(null);
  const [stationName, setStationName] = useState<string | null>(null);
  const [stationOwner, setStationOwner] = useState<string | null>(null);
  const [stationRole, setStationRole] = useState<StationSnapshot['myStationRole']>(null);
  const [loaded, setLoaded] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [rules, setRules] = useState<RuleSummary[]>([]);
  const [members, setMembers] = useState<StationMember[]>([]);
  const [moderators, setModerators] = useState<StationModerator[]>([]);
  const [regions, setRegions] = useState<PlaybackRegion[]>([]);
  const [operations, setOperations] = useState<OperationsSnapshot | null>(null);
  const [operationsBusy, setOperationsBusy] = useState(false);
  const [moderation, setModeration] = useState<ModerationLog | null>(null);
  const [moderationBusy, setModerationBusy] = useState(false);
  const [tab, setTab] = useState<AdminTab>('station');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(
    async (path: string, method = 'GET', body?: unknown) => {
      const response = await fetch(`${apiUrl}${path}`, {
        method,
        credentials: 'include',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error?.message ?? 'That request did not go through.');
      }
      return payload;
    },
    [apiUrl],
  );

  const refresh = useCallback(async () => {
    const snapshot: StationSnapshot = await call(`/api/stations/${station}`);
    setMe(snapshot.me);
    setStationName(snapshot.station.name);
    setStationOwner(snapshot.station.owner);
    setStationRole(snapshot.myStationRole);
    setSettings(snapshot.settings);
    // Co-owners run the rules too; only an owner sees and changes who is in charge.
    const role = snapshot.myStationRole;
    if (role !== 'owner' && role !== 'coowner') return;
    const [ruleList, moderatorList] = await Promise.all([
      call(`/api/stations/${station}/rules`),
      role === 'owner' ? call(`/api/stations/${station}/moderators`) : Promise.resolve({ moderators: [] }),
    ]);
    setRules(ruleList.rules);
    setModerators(moderatorList.moderators);
    // The people list is the site's, so only a site admin reads it.
    if (snapshot.me?.role !== 'admin') return;
    const memberList = await call(`/api/users${search ? `?search=${encodeURIComponent(search)}` : ''}`);
    setMembers(memberList.users);
  }, [call, station, search]);

  const refreshOperations = useCallback(async () => {
    setOperationsBusy(true);
    try {
      setOperations(await call('/api/operations'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Server activity could not be loaded.');
    } finally {
      setOperationsBusy(false);
    }
  }, [call]);

  useEffect(() => {
    void refresh()
      .catch((cause: Error) => setError(cause.message))
      .finally(() => setLoaded(true));
  }, [refresh]);

  // A region list YouTube would not hand over leaves the field as free text
  // rather than blocking the rest of the panel.
  useEffect(() => {
    if (stationRole !== 'owner' && stationRole !== 'coowner') return;
    void call(`/api/stations/${station}/regions`)
      .then((payload) => setRegions(payload.regions))
      .catch(() => setRegions([]));
  }, [call, station, stationRole]);

  // The pages are prerendered, so the hash is only readable once this runs in a
  // browser.
  useEffect(() => {
    const sync = () => setTab(tabFromHash(window.location.hash));
    sync();
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  // The snapshot is fetched when the Server tab first opens, so the other tabs
  // never pay for it.
  useEffect(() => {
    if (me?.role === 'admin' && tab === 'server' && !operations) void refreshOperations();
  }, [me?.role, tab, operations, refreshOperations]);

  // The site's whole log on `/admin` for a site admin; one station's anywhere else.
  const siteLog = me?.role === 'admin' && station === MAIN_STATION_SLUG;
  const refreshModeration = useCallback(async () => {
    setModerationBusy(true);
    try {
      setModeration(await call(siteLog ? '/api/moderation' : `/api/stations/${station}/moderation`));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The moderation log could not be loaded.');
    } finally {
      setModerationBusy(false);
    }
  }, [call, siteLog, station]);

  useEffect(() => {
    if (stationRole !== null && tab === 'log' && !moderation) void refreshModeration();
  }, [stationRole, tab, moderation, refreshModeration]);

  const unhide = useCallback(
    async (entryId: string) => {
      setModerationBusy(true);
      setError(null);
      setNotice(null);
      try {
        const { restored } = await call(`/api/moderation/${entryId}/unhide`, 'POST');
        setNotice(`${restored} ${restored === 1 ? 'play is' : 'plays are'} back in the history.`);
        setModeration(await call(siteLog ? '/api/moderation' : `/api/stations/${station}/moderation`));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'That could not be undone.');
      } finally {
        setModerationBusy(false);
      }
    },
    [call, siteLog, station],
  );

  const act = useCallback(
    async (work: () => Promise<unknown>, message: string) => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        await work();
        await refresh();
        setNotice(message);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Something went wrong.');
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  if (!loaded) {
    return (
      <main className="admin admin-centred">
        <Loader2 className="spin" size={22} /> <span>Loading the admin panel…</span>
      </main>
    );
  }

  if (!me) {
    return (
      <main className="admin admin-centred">
        <p>Sign in with Destiny to reach the admin panel.</p>
        <a className="admin-link" href={`${apiUrl}/api/auth/login`}>
          Sign in
        </a>
      </main>
    );
  }

  if (stationRole === null) {
    return (
      <main className="admin admin-centred">
        <p>Only the people who run this station can open this page.</p>
        <a className="admin-link" href={stationPath(station)}>
          Back to the station
        </a>
      </main>
    );
  }

  // `/admin` is the site's panel and the main station's settings. Any other
  // station's page is that station's settings alone, for a site admin as well.
  const siteAdmin = me.role === 'admin';
  const main = station === MAIN_STATION_SLUG;
  const modOnly = stationRole === 'mod';
  // Site admins come back as owners. A co-owner gets the station's tabs without its people.
  const owner = stationRole === 'owner';
  const tabs = TABS.filter(({ id }) =>
    modOnly ? MOD_TABS.has(id) : (siteAdmin && main) || STATION_TABS.has(id),
  );
  const openTab = tabs.some(({ id }) => id === tab) ? tab : tabs[0]!.id;

  return (
    <main className="admin">
      <header className="admin-header">
        <div>
          {main ? (
            <>
              <h1>{siteAdmin ? 'Site admin' : modOnly ? 'Mod log' : 'Station admin'}</h1>
              <p>
                {siteAdmin ? 'The main station and the site · ' : ''}Signed in as {me.username}
              </p>
            </>
          ) : (
            <>
              <h1>{stationName}</h1>
              <p>
                Station settings for /s/{station}
                {stationOwner ? ` · owned by ${stationOwner}` : ''} · signed in as {me.username}
                {siteAdmin && stationOwner !== me.username ? ' (site admin)' : ''}
              </p>
            </>
          )}
        </div>
        <div className="admin-header-links">
          {siteAdmin && !main && (
            <a className="admin-link" href={sitePath('/admin#stations')}>
              Site admin
            </a>
          )}
          <a
            className="admin-link"
            href="https://github.com/StrawWaffle/dgg-radio"
            target="_blank"
            rel="noreferrer"
          >
            Source on GitHub <ExternalLink size={13} />
          </a>
          <a className="admin-link" href={stationPath(station)}>
            Back to the station
          </a>
        </div>
      </header>

      <nav className="admin-tabs" aria-label="Admin sections">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={id === openTab ? 'admin-tab admin-tab-open' : 'admin-tab'}
            aria-current={id === openTab ? 'page' : undefined}
            onClick={() => {
              window.location.hash = id;
              setTab(id);
            }}
          >
            <Icon size={15} /> {label}
          </button>
        ))}
      </nav>

      {error && <p className="admin-error">{error}</p>}
      {notice && <p className="admin-notice">{notice}</p>}

      {openTab === 'station' && settings && (
        <SettingsSection settings={settings} regions={regions} busy={busy} act={act} call={call} station={station} />
      )}
      {openTab === 'station' && (
        <RulesSection rules={rules} canShare={owner} busy={busy} act={act} call={call} station={station} />
      )}
      {openTab === 'station' && owner && (
        <SharedRulesSection busy={busy} act={act} call={call} station={station} />
      )}
      {openTab === 'station' && owner && (
        <ModeratorsSection
          moderators={moderators}
          siteAdmin={siteAdmin}
          busy={busy}
          act={act}
          call={call}
          station={station}
        />
      )}
      {openTab === 'station' && owner && !main && stationName && (
        <DeleteStationSection station={station} name={stationName} call={call} />
      )}

      {openTab === 'stations' && <StationsSection call={call} />}

      {openTab === 'people' && (
        <PeopleSection
          members={members}
          search={search}
          onSearch={setSearch}
          busy={busy}
          act={act}
          call={call}
          station={station}
        />
      )}

      {openTab === 'log' && (
        <ModerationSection
          log={moderation}
          busy={moderationBusy}
          showStation={siteLog}
          onRefresh={() => void refreshModeration()}
          onUnhide={(entryId) => void unhide(entryId)}
        />
      )}

      {openTab === 'server' && (
        <>
          <OperationsSection
            snapshot={operations}
            busy={operationsBusy}
            onRefresh={() => void refreshOperations()}
          />
          <QuotaSection call={call} />
          <ExportsSection apiUrl={apiUrl} />
        </>
      )}

      {openTab === 'obs' && <StreamWatchSection busy={busy} act={act} call={call} station={station} />}
      {openTab === 'obs' && <ObsSources busy={busy} act={act} call={call} station={station} />}
    </main>
  );
}

/** What can be taken out of the station, and what is in each of them. */
const EXPORT_GROUPS = [
  {
    title: 'What DGG Radio holds',
    datasets: [
      {
        id: 'history',
        label: 'Play history',
        description: 'Every track every station has played or skipped, with its station, who requested it and its votes.',
      },
      {
        id: 'archive',
        label: 'QueUp archive',
        description: 'The main station’s plays from QueUp, before it moved here, as they were imported.',
      },
      {
        id: 'tracks',
        label: 'Track catalogue',
        description: 'Every track DGG Radio has a row for, with what each source says it is.',
      },
      {
        id: 'lookups',
        label: 'Provider cache',
        description: 'What YouTube and SoundCloud last said about each track, including refusals.',
      },
    ],
  },
  {
    title: 'Stats, in full rather than the page\u2019s top of each',
    datasets: [
      {
        id: 'stats-tracks',
        label: 'Tracks',
        description: 'Every track by plays and votes on every station, not only the hundred the stats page shows.',
      },
      {
        id: 'stats-jammers',
        label: 'Jammers',
        description: 'Every listener by plays and the votes their requests drew, on every station.',
      },
      {
        id: 'stats-genres',
        label: 'Genres',
        description: 'Every genre by plays, every station and the QueUp archive counted apart.',
      },
    ],
  },
] as const;

/**
 * Copies of the station's data, as CSV.
 *
 * Plain links rather than buttons that fetch: the browser is being asked to
 * save a file, and a top-level navigation carries the session cookie and hands
 * the download to the browser without any of it passing through here. The
 * archive is the big one, tens of thousands of rows, so it is worth saying that
 * it takes a moment rather than looking broken while it does.
 */
function ExportsSection({ apiUrl }: { apiUrl: string }) {
  return (
    <section className="admin-card">
      <div className="admin-section-heading">
        <h2>
          <Download size={18} /> Export data
        </h2>
      </div>
      <p className="admin-export-note">
        A copy of what the station knows, as CSV. Everything but the provider cache opens in a
        spreadsheet as it is; the cache keeps each provider's stored answer as JSON in its own
        column. A large export takes a few seconds to build before the download starts.
      </p>
      {EXPORT_GROUPS.map((group) => (
        <div key={group.title} className="admin-export-group">
          <h3>{group.title}</h3>
          <ul className="admin-exports">
            {group.datasets.map((dataset) => (
              <li key={dataset.id}>
                <a href={`${apiUrl}/api/exports/${dataset.id}`}>
                  <Download size={14} /> {dataset.label}
                </a>
                <span>{dataset.description}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function RulesSection({
  rules,
  canShare,
  station,
  busy,
  act,
  call,
}: SectionProps & { rules: RuleSummary[]; /** Owners decide who else edits a list; co-owners only see its changes. */ canShare: boolean }) {
  const [entries, setEntries] = useState<Record<string, RuleEntrySummary[]>>({});

  function moveRule(rule: RuleSummary, destination: MoveDestination) {
    const orderedIds = moveItem(rules, rule.id, destination);
    if (!orderedIds) return;
    void act(() => call(`/api/stations/${station}/rules/order`, 'PATCH', { orderedIds }), `Moved "${rule.name}".`);
  }

  async function toggleEntries(ruleId: string) {
    if (entries[ruleId]) {
      setEntries(({ [ruleId]: _removed, ...rest }) => rest);
      return;
    }
    const payload = await call(`/api/rules/${ruleId}/entries`);
    setEntries((current) => ({ ...current, [ruleId]: payload.entries }));
  }

  return (
    <section className="admin-card">
      <h2>
        <Ban size={18} /> Rules
      </h2>
      <p className="admin-help">
        A blocklist rule collects the tracks and artists that broke it, so blocking a song under it
        teaches the station. An advisory rule is only shown to listeners. Switching a rule off hides it
        from the player and stops it being enforced, but keeps its list for later.
      </p>

      <NewRuleForm busy={busy} act={act} call={call} station={station} />

      {rules.length === 0 ? (
        <p className="admin-empty">No rules yet.</p>
      ) : (
        <ul className="admin-list">
          {rules.map((rule, index) => (
            <RuleRow
              key={rule.id}
              rule={rule}
              canShare={canShare}
              busy={busy}
              act={act}
              call={call}
              station={station}
              entries={entries[rule.id]}
              index={index}
              total={rules.length}
              onMove={(destination) => moveRule(rule, destination)}
              onToggleEntries={() => void toggleEntries(rule.id)}
              onEntryRemoved={() =>
                setEntries(({ [rule.id]: _removed, ...rest }) => rest)
              }
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function PeopleSection({
  members,
  search,
  onSearch,
  busy,
  act,
  call,
}: SectionProps & { members: StationMember[]; search: string; onSearch: (value: string) => void }) {
  return (
    <section className="admin-card">
      <h2>
        <Users size={18} /> People
      </h2>
      <input
        type="search"
        value={search}
        placeholder="Search by username"
        onChange={(event) => onSearch(event.currentTarget.value)}
        aria-label="Search people"
      />
      <ul className="admin-list">
        {members.map((member) => (
          <li key={member.id}>
            <div className="admin-row">
              <div>
                <strong>{member.username}</strong>
                {member.role !== 'listener' && (
                  <span className="admin-meta">
                    <Shield size={13} /> {member.isRoot ? 'root admin' : member.role}
                  </span>
                )}
                {member.role === 'listener' && member.mainStationRole && (
                  <span className="admin-meta">
                    <Shield size={13} /> main station {member.mainStationRole === 'coowner' ? 'co-owner' : member.mainStationRole}
                  </span>
                )}
                {member.queuedCount > 0 && (
                  <span className="admin-meta">
                    <ListMusic size={13} /> {member.queuedCount} queued
                  </span>
                )}
              </div>
              <div className="admin-row-actions">
                {member.queuedCount > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const reason = window.prompt(`Clear ${member.username}'s queue. Reason?`);
                      if (reason) {
                        void act(
                          () => call(`/api/users/${member.id}/clear-queue`, 'POST', { reason }),
                          `Cleared ${member.username}'s queue.`,
                        );
                      }
                    }}
                  >
                    Clear queue
                  </button>
                )}
                <select
                  aria-label={`Role for ${member.username}`}
                  value={member.role}
                  disabled={busy || member.isRoot}
                  title={member.isRoot ? 'Root admins are set in the environment' : undefined}
                  onChange={(event) => {
                    const role = event.currentTarget.value as UserRole;
                    void act(
                      () => call(`/api/users/${member.id}/role`, 'PATCH', { role }),
                      `${member.username} is now ${role === 'listener' ? 'a listener' : `a ${role}`}.`,
                    );
                  }}
                >
                  <option value="listener">Listener</option>
                  <option value="admin">Admin</option>
                </select>
                <label className="admin-check">
                  <input
                    type="checkbox"
                    checked={member.canCreateStations}
                    disabled={busy}
                    onChange={(event) => {
                      const canCreateStations = event.currentTarget.checked;
                      void act(
                        () =>
                          call(`/api/users/${member.id}/station-creator`, 'PATCH', { canCreateStations }),
                        canCreateStations
                          ? `${member.username} can create a station.`
                          : `${member.username} can no longer create a station.`,
                      );
                    }}
                  />
                  Can create a station
                </label>
              </div>
            </div>
          </li>
        ))}
        {members.length === 0 && <li className="admin-empty">Nobody matches that.</li>}
      </ul>
    </section>
  );
}

/**
 * Everything the station writes to the log. An action it does not know is still
 * shown, spelled as it was stored, because a log that hides what it cannot
 * caption is worse than one that reads awkwardly.
 */
const MODERATION_VERBS: Record<string, string> = {
  skip: 'skipped',
  remove: 'removed',
  block_track: 'blocked the track',
  block_artist: 'blocked the artist',
  clear_queue: 'cleared the queue of',
  reorder_station_queue: 'reordered the station queue',
  update_settings: 'changed station settings',
  go_off_air: 'took the station off air',
  go_on_air: 'put the station back on air',
  hide_play: 'hid a play of',
  hide_archive_play: 'hid a QueUp play of',
  unhide_plays: 'brought back hidden plays',
  add_station_owner: 'made a station owner:',
  remove_station_owner: 'took station ownership from',
};

/** The parts of a record worth reading when it carries no reason of its own. */
export function moderationSummary(entry: ModerationEntry): string | null {
  if (entry.action === 'update_settings') {
    const changed = Object.keys(entry.details);
    return changed.length ? `Changed ${changed.join(', ')}.` : null;
  }
  if (entry.action === 'clear_queue') {
    const removed = entry.details.removed;
    return typeof removed === 'number'
      ? `${removed} ${removed === 1 ? 'track' : 'tracks'} dropped.`
      : null;
  }
  if (entry.action === 'reorder_station_queue') {
    const order = entry.details.orderedIds;
    return Array.isArray(order) ? `${order.length} tracks put in a new order.` : null;
  }
  if (entry.action === 'unhide_plays') {
    const restored = entry.details.restored;
    return typeof restored === 'number' ? `${restored} ${restored === 1 ? 'play' : 'plays'} back in the history.` : null;
  }
  const hid = entry.details.hiddenPlayIds;
  if (Array.isArray(hid) && hid.length > 0) {
    return `Hid ${hid.length} past ${hid.length === 1 ? 'play' : 'plays'} with it.`;
  }
  return null;
}

function ModerationSection({
  log,
  busy,
  showStation,
  onRefresh,
  onUnhide,
}: {
  log: ModerationLog | null;
  busy: boolean;
  /** The site-wide log names the station each action was taken in. */
  showStation: boolean;
  onRefresh: () => void;
  onUnhide: (entryId: string) => void;
}) {
  return (
    <section className="admin-card">
      <div className="admin-section-heading">
        <h2>
          <ScrollText size={18} /> Moderation log
        </h2>
        <button className="admin-refresh" type="button" disabled={busy} onClick={onRefresh}>
          <RefreshCw className={busy ? 'spin' : undefined} size={14} /> Refresh
        </button>
      </div>
      <p className="admin-help">
        Every skip, removal, block, hidden play and settings change the station has recorded, newest
        first. It is written as each action happens and nothing here can be edited. A hidden play comes
        back with Unhide.
      </p>

      {!log ? (
        <p className="admin-empty">Loading the moderation log…</p>
      ) : log.entries.length === 0 ? (
        <p className="admin-empty">Nothing has been moderated yet.</p>
      ) : (
        <ul className="admin-log-list">
          {log.entries.map((entry) => {
            const summary = moderationSummary(entry);
            return (
              <li key={entry.id}>
                <div className="admin-log-head">
                  <p>
                    <strong>{entry.actor}</strong> {MODERATION_VERBS[entry.action] ?? entry.action}
                    {entry.target && <> <strong>{entry.target}</strong></>}
                    {entry.track && (
                      <>
                        {' '}
                        <span className="admin-log-track">
                          {entry.track.title}
                          {entry.track.artist && ` · ${entry.track.artist}`}
                        </span>
                      </>
                    )}
                  </p>
                  <time dateTime={entry.createdAt} title={new Date(entry.createdAt).toLocaleString()}>
                    {elapsedTime(entry.createdAt, log.capturedAt)} ago
                  </time>
                </div>
                {entry.reason && <p className="admin-log-reason">“{entry.reason}”</p>}
                {summary && <p className="admin-log-reason">{summary}</p>}
                {showStation && entry.station && <p className="admin-log-reason">On {entry.station.name}</p>}
                {entry.hiddenPlays > 0 && (
                  <button type="button" disabled={busy} onClick={() => onUnhide(entry.id)}>
                    <Eye size={14} /> Unhide{entry.hiddenPlays > 1 ? ` ${entry.hiddenPlays} plays` : ''}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const CONNECTION_LABELS = {
  station: 'Station page',
  'embed-player': 'Synchronized video player',
  'embed-playing': 'Now-playing overlay',
  'embed-progress': 'Progress bar',
  'embed-queue': 'Upcoming queue',
  'embed-watchers': 'Who is watching',
  'embed-listen': 'Listen embed on another site',
} as const;

/**
 * Provider lookups against YouTube's daily Data API budget: today's estimated
 * units, who spent them, and the days before. The figures are estimates
 * counted as lookups happen (lookup-usage.ts), not YouTube's own console.
 */
function QuotaSection({ call }: { call: SectionProps['call'] }) {
  const [report, setReport] = useState<LookupQuotaReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setFailed(false);
    try {
      setReport(await call('/api/quota'));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }, [call]);
  useEffect(() => void load(), [load]);

  const share = report ? Math.min(100, (report.today.youtubeUnits / report.budget) * 100) : 0;
  return (
    <section className="admin-card">
      <div className="admin-section-heading">
        <h2>
          <Gauge size={18} /> YouTube quota
        </h2>
        <button className="admin-refresh" type="button" disabled={busy} onClick={() => void load()}>
          <RefreshCw className={busy ? 'spin' : undefined} size={14} /> Refresh
        </button>
      </div>
      {failed ? (
        <p className="admin-help">The quota report could not be loaded.</p>
      ) : !report ? (
        <p className="admin-help">Loading...</p>
      ) : (
        <>
          <p className="admin-help">
            Today ({report.today.day}, Pacific time, when YouTube's day turns over): about{' '}
            <strong>{report.today.youtubeUnits.toLocaleString()}</strong> of {report.budget.toLocaleString()} units,
            from {report.today.checks.toLocaleString()} new track checks.
          </p>
          <progress className="admin-quota-bar" value={share} max={100} aria-label="Share of today's YouTube budget used" />
          <div className="admin-quota-tables">
            <table>
              <caption>Top today</caption>
              <thead>
                <tr><th>Listener</th><th>Checks</th><th>Units</th></tr>
              </thead>
              <tbody>
                {report.topUsers.length === 0 ? (
                  <tr><td colSpan={3}>Nobody yet.</td></tr>
                ) : (
                  report.topUsers.map((row) => (
                    <tr key={row.username}>
                      <td>{row.username}</td>
                      <td>{row.checks.toLocaleString()}</td>
                      <td>{row.youtubeUnits.toLocaleString()}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            <table>
              <caption>Recent days</caption>
              <thead>
                <tr><th>Day</th><th>Checks</th><th>Units</th></tr>
              </thead>
              <tbody>
                {report.days.map((row) => (
                  <tr key={row.day}>
                    <td>{row.day}</td>
                    <td>{row.checks.toLocaleString()}</td>
                    <td>{row.youtubeUnits.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** The sockets of people: the station page and the listen embed. The rest are OBS sources. */
const PERSON_KINDS: readonly ConnectionKind[] = ['station', 'embed-listen'];

function ConnectionList({
  connections,
  capturedAt,
  empty,
}: {
  connections: ActiveConnection[];
  capturedAt: string;
  empty: string;
}) {
  if (connections.length === 0) return <p className="admin-empty">{empty}</p>;
  return (
    <ul className="admin-connection-list">
      {connections.map((connection, index) => (
        <li key={`${connection.connectedAt}-${connection.kind}-${connection.username ?? 'anonymous'}-${index}`}>
          <div>
            <strong>
              {PERSON_KINDS.includes(connection.kind)
                ? connection.username ?? 'Signed-out visitor'
                : CONNECTION_LABELS[connection.kind]}
            </strong>
            <span>
              {PERSON_KINDS.includes(connection.kind)
                ? `${CONNECTION_LABELS[connection.kind]}${connection.listening ? ', playing' : ''}`
                : 'OBS browser source'}
            </span>
          </div>
          <time dateTime={connection.connectedAt}>
            Connected for {elapsedTime(connection.connectedAt, capturedAt)}
          </time>
        </li>
      ))}
    </ul>
  );
}

function OperationsSection({
  snapshot,
  busy,
  onRefresh,
}: {
  snapshot: OperationsSnapshot | null;
  busy: boolean;
  onRefresh: () => void;
}) {
  const connections = snapshot?.connections ?? [];
  const people = connections.filter((connection) => PERSON_KINDS.includes(connection.kind));
  const obsSources = connections.filter((connection) => !PERSON_KINDS.includes(connection.kind));
  return (
    <section className="admin-card">
      <div className="admin-section-heading">
        <h2>
          <Activity size={18} /> Server activity
        </h2>
        <button className="admin-refresh" type="button" disabled={busy} onClick={onRefresh}>
          <RefreshCw className={busy ? 'spin' : undefined} size={14} /> Refresh
        </button>
      </div>

      {!snapshot ? (
        <p className="admin-empty">Loading server activity…</p>
      ) : (
        <>
          <dl className="admin-operation-counts">
            <div>
              <dt>People on the site</dt>
              <dd>{snapshot.listenerCount}</dd>
            </div>
            <div>
              <dt>Signed in (can vote)</dt>
              <dd>{snapshot.eligibleVoterCount}</dd>
            </div>
            <div>
              <dt>OBS sources</dt>
              <dd>{obsSources.length}</dd>
            </div>
          </dl>
          <p className="admin-help">
            People on the site counts each person once, however many tabs they have open, across
            every station; OBS sources are streamers' scenes and count for nobody. The stations'
            own counts add the chatters watching their stream (Stream watch below). {snapshot.socketCount}{' '}
            {snapshot.socketCount === 1 ? 'connection' : 'connections'} in all.
          </p>

          <p className="admin-operation-clock">
            The API has been up for {elapsedTime(snapshot.processStartedAt, snapshot.capturedAt)}. The
            station clock checked {snapshot.clock.checks.toLocaleString()}{' '}
            {snapshot.clock.checks === 1 ? 'time' : 'times'} and advanced playback{' '}
            {snapshot.clock.advances.toLocaleString()}{' '}
            {snapshot.clock.advances === 1 ? 'time' : 'times'}.
            {snapshot.clock.lastAdvancedAt
              ? ` Its last advance was ${elapsedTime(snapshot.clock.lastAdvancedAt, snapshot.capturedAt)} before this snapshot.`
              : ' It has not advanced playback since this API process started.'}
          </p>

          <div className="admin-section-subheading">
            <h3>On the site</h3>
            <span>{new Date(snapshot.capturedAt).toLocaleString()}</span>
          </div>
          <ConnectionList connections={people} capturedAt={snapshot.capturedAt} empty="Nobody has a station open." />

          <div className="admin-section-subheading">
            <h3>OBS sources</h3>
          </div>
          <ConnectionList connections={obsSources} capturedAt={snapshot.capturedAt} empty="No OBS sources are connected." />

          <div className="admin-section-subheading">
            <h3>Database storage</h3>
            <span>{formatBytes(snapshot.storage.databaseBytes)}</span>
          </div>
          <p className="admin-help">
            What PostgreSQL reports for its own tables and indexes. Nothing else on the volume is in
            this figure: the write-ahead log, PostgreSQL's fixed files and container logs sit outside
            it, it says nothing about free disk, and there is no backup job behind it. Sizes are
            exact; row counts are PostgreSQL's own estimate, because an exact one means reading
            every row and this page is here to show what is growing, not to be counted on.
          </p>
          <ul className="admin-storage-list">
            {snapshot.storage.groups.map((group) => (
              <li key={group.name}>
                <div className="admin-storage-head">
                  <strong>{group.name}</strong>
                  <span>
                    {formatBytes(group.totalBytes)} · {formatShare(group.share)}
                  </span>
                </div>
                <div className="admin-storage-bar">
                  <span style={{ width: `${Math.min(group.share * 100, 100)}%` }} />
                </div>
                <dl className="admin-storage-figures">
                  <div>
                    <dt>Rows (approx.)</dt>
                    <dd>{group.rowCount.toLocaleString()}</dd>
                  </div>
                  <div>
                    <dt>Table</dt>
                    <dd>{formatBytes(group.tableBytes)}</dd>
                  </div>
                  <div>
                    <dt>Indexes</dt>
                    <dd>{formatBytes(group.indexBytes)}</dd>
                  </div>
                </dl>
                <p className="admin-meta">{group.tables.join(', ')}</p>
              </li>
            ))}
          </ul>
          <p className="admin-help">
            Every table the station has is in one of these groups, and they hold{' '}
            {formatShare(measuredShare(snapshot.storage))} of the database. The rest is PostgreSQL's
            own catalogues and the station it keeps inside its files — a fixed few megabytes rather
            than a share of the data, so it shrinks as a proportion as the station fills up.
          </p>
        </>
      )}
    </section>
  );
}

/** How much of the database the named groups account for, catalogues aside. */
function measuredShare(storage: OperationsSnapshot['storage']): number {
  return storage.groups.reduce((total, group) => total + group.share, 0);
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 1_500);
    return () => window.clearTimeout(timer);
  }, [state]);

  return (
    <button
      className="admin-copy"
      type="button"
      aria-label={`Copy the ${label} URL`}
      onClick={() => {
        void copyText(value).then(
          () => setState('copied'),
          () => setState('failed'),
        );
      }}
    >
      {state === 'copied' ? <Check size={13} /> : <Copy size={13} />}
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Blocked' : 'Copy'}
    </button>
  );
}

export async function copyText(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
    return;
  }

  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.append(textarea);
  textarea.select();

  try {
    // The Clipboard API requires HTTPS. execCommand remains the browser fallback
    // for the documented HTTP setup on another machine in the local network.
    const legacyDocument = document as unknown as {
      execCommand(commandId: 'copy'): boolean;
    };
    if (!legacyDocument.execCommand('copy')) {
      throw new Error('The browser refused to copy the URL.');
    }
  } finally {
    textarea.remove();
  }
}

/**
 * One thing an operator can set on a browser source. A default is never written
 * into the URL, so a source with everything left alone still copies as the bare
 * path it was before any of this existed.
 */
type SourceOption =
  | { kind: 'toggle'; name: string; label: string; on: string; hint?: string }
  | {
      kind: 'choice';
      name: string;
      label: string;
      values: readonly string[];
      fallback: string;
      labels?: Record<string, string>;
    }
  | { kind: 'number'; name: string; label: string; fallback: number; hint?: string }
  | { kind: 'text'; name: string; label: string; placeholder: string; hint?: string };

function optionDefault(option: SourceOption): string {
  if (option.kind === 'toggle' || option.kind === 'text') return '';
  if (option.kind === 'choice') return option.fallback;
  return String(option.fallback);
}

/**
 * The path, carrying the station when it is not the main one, and whatever has
 * been changed from its default and nothing else.
 */
export function buildSourcePath(
  path: string,
  options: SourceOption[],
  chosen: Record<string, string>,
  station: string = MAIN_STATION_SLUG,
): string {
  const params = new URLSearchParams();
  if (station !== MAIN_STATION_SLUG) params.set('station', station);
  for (const option of options) {
    const value = chosen[option.name] ?? optionDefault(option);
    if (value === '' || value === optionDefault(option)) continue;
    params.set(option.name, value);
  }
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

interface EmbedSourceProps {
  origin: string;
  station: string;
  path: string;
  name: string;
  size: string;
  note?: string;
  options?: SourceOption[];
  /** Shows the source itself under its options, this many pixels high. */
  preview?: number;
}

/**
 * A browser source and its settings, as controls over one URL rather than a
 * list of prebuilt variants. One option makes two variants and five make
 * thirty-two, which is not a list anybody reads.
 */
function EmbedSource({ origin, station, path, name, size, note, options = [], preview }: EmbedSourceProps) {
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const sourcePath = buildSourcePath(path, options, chosen, station);
  const url = `${origin}${sourcePath}`;
  const set = (option: string, value: string) =>
    setChosen((current) => ({ ...current, [option]: value }));

  return (
    <li>
      <div className="admin-embed-head">
        <a className="admin-link" href={`${BASE_PATH}${sourcePath}`} target="_blank" rel="noreferrer">
          {name} <ExternalLink size={13} />
        </a>
        <span className="admin-embed-detail">{size}</span>
      </div>

      {options.length > 0 && (
        <div className="admin-embed-options">
          {options.map((option) => {
            const value = chosen[option.name] ?? optionDefault(option);
            if (option.kind === 'toggle') {
              return (
                <label key={option.name} className="admin-check" title={option.hint}>
                  <input
                    type="checkbox"
                    checked={value === option.on}
                    onChange={(event) =>
                      set(option.name, event.currentTarget.checked ? option.on : '')
                    }
                  />
                  {option.label}
                </label>
              );
            }
            if (option.kind === 'choice') {
              return (
                <label key={option.name}>
                  {option.label}
                  <select
                    value={value}
                    onChange={(event) => set(option.name, event.currentTarget.value)}
                  >
                    {option.values.map((allowed) => (
                      <option key={allowed} value={allowed}>
                        {option.labels?.[allowed] ?? allowed}
                      </option>
                    ))}
                  </select>
                </label>
              );
            }
            if (option.kind === 'text') {
              return (
                <label key={option.name} title={option.hint}>
                  {option.label}
                  <input
                    type="text"
                    value={value}
                    placeholder={option.placeholder}
                    onChange={(event) => set(option.name, event.currentTarget.value.trim())}
                  />
                </label>
              );
            }
            return (
              <label key={option.name} title={option.hint}>
                {option.label}
                <input
                  type="number"
                  min={1}
                  value={value}
                  onChange={(event) => set(option.name, event.currentTarget.value)}
                />
              </label>
            );
          })}
        </div>
      )}

      {preview !== undefined && (
        // Only once the origin is known, so it never loads the path without the site's base.
        origin && <iframe className="admin-embed-preview" src={url} title={`${name} preview`} style={{ height: preview }} />
      )}

      <div className="admin-embed-url">
        <code>{url}</code>
        <CopyButton value={url} label={name} />
      </div>
      {note && <p className="admin-embed-note">{note}</p>}
    </li>
  );
}

interface StreamWatchDraft {
  enabled: boolean;
  platform: WatchPlatform;
  channel: string;
}

/**
 * Watching a destiny.gg embed, so the station knows who is on its own stream.
 *
 * The two counts are meant to disagree a little. The site counts embeds open;
 * chat counts people in chat with that embed selected, and only the second one
 * has names behind it. Neither is stored; mitchdev.net/dgg/embeds keeps the
 * site's history of every embed.
 */
function StreamWatchSection({ station, busy, act, call }: SectionProps) {
  const [status, setStatus] = useState<StreamWatchStatus | null>(null);
  const [draft, setDraft] = useState<StreamWatchDraft | null>(null);

  const load = useCallback(async () => {
    const next: StreamWatchStatus = await call(`/api/stations/${station}/stream-watch`);
    setStatus(next);
    // The form is only filled once, so a poll never overwrites what is being
    // typed into it.
    setDraft((current) => current ?? { ...next.settings });
  }, [call]);

  useEffect(() => {
    void load().catch(() => undefined);
    const timer = window.setInterval(() => void load().catch(() => undefined), 10_000);
    return () => window.clearInterval(timer);
  }, [load]);

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!draft) return;
    void act(
      async () => setStatus(await call(`/api/stations/${station}/stream-watch`, 'PATCH', draft)),
      draft.enabled ? `Watching ${draft.platform}/${draft.channel.trim().toLowerCase()}.` : 'Stream watch is off.',
    );
  }

  const snapshot = status?.snapshot;

  return (
    <section className="admin-card">
      <h2>Stream watch</h2>
      <p className="admin-help">
        Which destiny.gg embed the overlay draws. Every embed on the site is recorded either way —
        that is the Embeds tab, and it runs on its own. What following a channel adds is its chat
        roster, which is the only part with names in it.
      </p>

      {draft && (
        <form className="admin-form admin-form-inline" onSubmit={submit}>
          <label>
            Platform
            <select
              value={draft.platform}
              onChange={(event) =>
                setDraft({ ...draft, platform: event.currentTarget.value as WatchPlatform })
              }
            >
              {watchPlatforms.map((platform) => (
                <option key={platform} value={platform}>
                  {platform}
                </option>
              ))}
            </select>
          </label>

          <label>
            Channel
            <input
              type="text"
              value={draft.channel}
              placeholder="dggJams"
              onChange={(event) => setDraft({ ...draft, channel: event.currentTarget.value })}
            />
            <small>As it appears after the platform in a bigscreen link. Case does not matter.</small>
          </label>

          <label className="admin-check">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(event) => setDraft({ ...draft, enabled: event.currentTarget.checked })}
            />
            Follow this channel
            <small>
              The chat socket is only held while this is on.
            </small>
          </label>

          <button type="submit" disabled={busy}>
            <Check size={16} /> Save
          </button>
        </form>
      )}

      {snapshot && (
        <>
          <dl className="admin-operation-counts">
            <div>
              <dt>Embeds open</dt>
              <dd>{snapshot.siteCount ?? '—'}</dd>
            </div>
            <div>
              <dt>Chatters watching</dt>
              <dd>{snapshot.chatCount}</dd>
            </div>
            <div>
              <dt>Chat socket</dt>
              <dd>{status?.sockets.chat.connected ? 'connected' : 'down'}</dd>
            </div>
          </dl>

          <p className="admin-help">
            Two counts of different people, so they never match exactly.{' '}
            <strong>Embeds open</strong> is destiny.gg's own figure for how many have this embed
            open, refreshed about every 30 seconds. <strong>Chatters watching</strong> is how many
            people in Destiny chat have it selected — the number with names behind it, and the one
            the overlay will draw. Somebody watching without being in chat is only in the first;
            somebody who switched away without saying anything stays in the second until they speak
            or leave. Neither is kept: for how an embed has done over time, see{' '}
            <a href="https://mitchdev.net/dgg/embeds/" target="_blank" rel="noreferrer">
              mitchdev.net/dgg/embeds
            </a>
            .
          </p>

          <p className="admin-operation-clock">
            {snapshot.channel === null
              ? 'No channel is being followed.'
              : snapshot.live
                ? `destiny.gg is listing ${snapshot.channel.platform}/${snapshot.channel.id}.`
                : `destiny.gg is not listing ${snapshot.channel.platform}/${snapshot.channel.id}, which means nobody has that embed open. The chat socket stays down until somebody does.`}
          </p>

          {snapshot.watchers.length > 0 && (
            <p className="admin-watcher-list">
              {snapshot.watchers.slice(0, 30).map((watcher) => (
                <span
                  key={watcher.nick}
                  className={watcher.flair ? `flair-${watcher.flair}` : undefined}
                >
                  {watcher.nick}
                </span>
              ))}
            </p>
          )}

        </>
      )}
    </section>
  );
}

const WATCHER_LAYOUT_LABELS: Record<WatcherLayout, string> = {
  float: 'Free float',
  safe: 'Safe frame',
  rail: 'Bottom wander',
  column: 'Side climb',
  sides: 'Twin sides',
  climb: 'Twin-side climb',
  bump: 'Bumper cars',
};

const WATCHER_SHOW_LABELS: Record<string, string> = {
  speakers: 'Recent speakers',
  all: 'Everyone',
  members: 'Station members',
};

const WATCHER_NAME_LABELS: Record<string, string> = {
  under: 'Under emote',
  beside: 'Beside emote',
  off: 'Hidden',
};

const WATCHER_COLOR_LABELS: Record<string, string> = {
  flair: 'Chat flair colours',
  white: 'Plain white',
};

const WATCHER_MOTION_LABELS: Record<string, string> = {
  drift: 'Wander',
  bob: 'Bob up and down',
  orbit: 'Small circles',
  sway: 'Sway side to side',
};

const WATCHER_ENTRANCE_LABELS: Record<string, string> = {
  fade: 'Fade',
  spin: 'Spin',
  slide: 'Slide',
  random: 'Mixed',
};

/**
 * Every option the watchers overlay reads from a URL. One list, because the
 * fixed browser source is built from it and so is the frozen copy of a saved
 * source's settings — two lists would drift the moment an option was added.
 */
const WATCHER_SOURCE_OPTIONS: SourceOption[] = [
  {
    kind: 'choice',
    name: 'show',
    label: 'Draw',
    values: watcherShows,
    fallback: 'speakers',
    labels: WATCHER_SHOW_LABELS,
  },
  {
    kind: 'number',
    name: 'window',
    label: 'Minutes',
    fallback: 10,
    hint: 'How recently somebody must have spoken, for “speakers”.',
  },
  {
    kind: 'number',
    name: 'max',
    label: 'At most',
    fallback: 12,
    hint: 'Twelve is a useful starting point for a 1920 × 1080 source.',
  },
  {
    kind: 'choice',
    name: 'layout',
    label: 'Arrange',
    values: watcherLayouts,
    fallback: 'float',
    labels: WATCHER_LAYOUT_LABELS,
  },
  {
    kind: 'choice',
    name: 'names',
    label: 'Names',
    values: watcherNames,
    fallback: 'under',
    labels: WATCHER_NAME_LABELS,
  },
  {
    kind: 'choice',
    name: 'enter',
    label: 'Arrive',
    values: watcherEntrances,
    fallback: 'fade',
    labels: WATCHER_ENTRANCE_LABELS,
  },
  {
    kind: 'choice',
    name: 'motion',
    label: 'Move',
    values: watcherMotions,
    fallback: 'drift',
    labels: WATCHER_MOTION_LABELS,
  },
  {
    kind: 'choice',
    name: 'color',
    label: 'Name colour',
    values: watcherColors,
    fallback: 'flair',
    labels: WATCHER_COLOR_LABELS,
  },
  {
    kind: 'number',
    name: 'size',
    label: 'Size',
    fallback: 100,
    hint: 'Percent of the size this arrangement draws at, emote and name together.',
  },
  {
    kind: 'number',
    name: 'speed',
    label: 'Speed',
    fallback: 100,
    hint: 'Percent of the standard pace. 200 is twice as quick, 25 a crawl.',
  },
  {
    kind: 'number',
    name: 'roam',
    label: 'Roam',
    fallback: 100,
    hint: 'Percent of the standard distance travelled. 0 holds everybody still.',
  },
  {
    kind: 'number',
    name: 'inset',
    label: 'Edge inset',
    fallback: 4,
    hint: 'Percent of the frame kept clear at every edge, so nothing is cropped.',
  },
];

function PersonalWatcherSource({
  origin,
  station,
  busy,
  act,
  call,
}: SectionProps & { origin: string }) {
  const [saved, setSaved] = useState<WatcherEmbedSettings | null>(null);
  const [draft, setDraft] = useState<WatcherEmbedSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void call(`/api/stations/${station}/watcher-embed`)
      .then((settings: WatcherEmbedSettings) => {
        setSaved(settings);
        setDraft(settings);
        setError(null);
      })
      // An API that does not answer this leaves the section here for good, so
      // say so. An older API without the route is exactly what that looks like.
      .catch((cause: Error) =>
        setError(`Your watcher source could not be loaded. ${cause.message}`),
      );
  }, [call]);

  if (error) return <p className="admin-empty">{error}</p>;
  if (!draft || !saved) {
    return <p className="admin-empty">Loading your watcher source…</p>;
  }

  const sourcePath = `/embed/watchers?profile=${saved.ownerId}${
    station === MAIN_STATION_SLUG ? '' : `&station=${station}`
  }`;
  const url = `${origin}${sourcePath}`;
  // The same settings written out rather than looked up: a source that will not
  // change again until somebody edits the URL, and the thing to paste into an
  // OBS on another machine that must keep working if this station is unreachable.
  const fixedPath = buildSourcePath('/embed/watchers', WATCHER_SOURCE_OPTIONS, {
    show: saved.show,
    window: String(saved.window),
    max: String(saved.max),
    layout: saved.layout,
    names: saved.names,
    enter: saved.enter,
    motion: saved.motion,
    color: saved.color,
    speed: String(saved.speed),
    size: String(saved.size),
    roam: String(saved.roam),
    inset: String(saved.inset),
  }, station);
  const fixedUrl = `${origin}${fixedPath}`;

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!draft) return;
    const current = draft;
    void act(async () => {
      const next: WatcherEmbedSettings = await call(`/api/stations/${station}/watcher-embed`, 'PATCH', {
        show: current.show,
        window: current.window,
        max: current.max,
        layout: current.layout,
        names: current.names,
        enter: current.enter,
        motion: current.motion,
        color: current.color,
        speed: current.speed,
        size: current.size,
        roam: current.roam,
        inset: current.inset,
      });
      setSaved(next);
      setDraft(next);
    }, 'Watcher source saved. Open sources pick it up within about a second.');
  }

  return (
    <div className="admin-personal-watcher">
      <div className="admin-embed-head">
        <h3>Your watcher source</h3>
        <a className="admin-link" href={`${BASE_PATH}${sourcePath}`} target="_blank" rel="noreferrer">
          Open <ExternalLink size={13} />
        </a>
      </div>
      <p className="admin-help">
        This URL stays the same. Save here and a running browser source updates without a reload.
      </p>

      <form className="admin-form admin-form-inline admin-watcher-form" onSubmit={submit}>
        <label>
          Draw
          <select
            value={draft.show}
            onChange={(event) =>
              setDraft({ ...draft, show: event.currentTarget.value as typeof draft.show })
            }
          >
            {watcherShows.map((value) => (
              <option key={value} value={value}>{WATCHER_SHOW_LABELS[value]}</option>
            ))}
          </select>
        </label>
        <label>
          Minutes
          <input
            type="number"
            min={1}
            max={1_440}
            disabled={draft.show !== 'speakers'}
            value={draft.window}
            onChange={(event) => setDraft({ ...draft, window: Number(event.currentTarget.value) })}
          />
        </label>
        <label>
          At most
          <input
            type="number"
            min={1}
            max={100}
            value={draft.max}
            onChange={(event) => setDraft({ ...draft, max: Number(event.currentTarget.value) })}
          />
        </label>
        <label>
          Arrange
          <select
            value={draft.layout}
            onChange={(event) =>
              setDraft({ ...draft, layout: event.currentTarget.value as WatcherLayout })
            }
          >
            {watcherLayouts.map((value) => (
              <option key={value} value={value}>{WATCHER_LAYOUT_LABELS[value]}</option>
            ))}
          </select>
        </label>
        <label>
          Names
          <select
            value={draft.names}
            onChange={(event) =>
              setDraft({ ...draft, names: event.currentTarget.value as typeof draft.names })
            }
          >
            {watcherNames.map((value) => (
              <option key={value} value={value}>{WATCHER_NAME_LABELS[value]}</option>
            ))}
          </select>
        </label>
        <label>
          Arrive
          <select
            value={draft.enter}
            onChange={(event) =>
              setDraft({ ...draft, enter: event.currentTarget.value as typeof draft.enter })
            }
          >
            {watcherEntrances.map((value) => (
              <option key={value} value={value}>{WATCHER_ENTRANCE_LABELS[value]}</option>
            ))}
          </select>
        </label>
        <label>
          Name colour
          <select
            value={draft.color}
            disabled={draft.names === 'off'}
            onChange={(event) =>
              setDraft({ ...draft, color: event.currentTarget.value as typeof draft.color })
            }
          >
            {watcherColors.map((value) => (
              <option key={value} value={value}>{WATCHER_COLOR_LABELS[value]}</option>
            ))}
          </select>
        </label>
        <label>
          Size %
          <input
            type="number"
            min={WATCHER_SIZE_RANGE.min}
            max={WATCHER_SIZE_RANGE.max}
            value={draft.size}
            onChange={(event) => setDraft({ ...draft, size: Number(event.currentTarget.value) })}
          />
        </label>
        <label>
          Move
          <select
            value={draft.motion}
            disabled={draft.layout === 'bump'}
            onChange={(event) =>
              setDraft({ ...draft, motion: event.currentTarget.value as typeof draft.motion })
            }
          >
            {watcherMotions.map((value) => (
              <option key={value} value={value}>{WATCHER_MOTION_LABELS[value]}</option>
            ))}
          </select>
        </label>
        <label>
          Speed %
          <input
            type="number"
            min={WATCHER_SPEED_RANGE.min}
            max={WATCHER_SPEED_RANGE.max}
            value={draft.speed}
            onChange={(event) => setDraft({ ...draft, speed: Number(event.currentTarget.value) })}
          />
        </label>
        <label>
          Roam %
          <input
            type="number"
            min={WATCHER_ROAM_RANGE.min}
            max={WATCHER_ROAM_RANGE.max}
            disabled={draft.layout === 'bump'}
            value={draft.roam}
            onChange={(event) => setDraft({ ...draft, roam: Number(event.currentTarget.value) })}
          />
        </label>
        <label>
          Edge inset %
          <input
            type="number"
            min={WATCHER_INSET_RANGE.min}
            max={WATCHER_INSET_RANGE.max}
            value={draft.inset}
            onChange={(event) => setDraft({ ...draft, inset: Number(event.currentTarget.value) })}
          />
        </label>
        <button type="submit" disabled={busy}>
          <Check size={16} /> Save watcher source
        </button>
      </form>

      <div className="admin-embed-url">
        <code>{url}</code>
        <CopyButton value={url} label="personal watcher source" />
      </div>

      <p className="admin-help">
        Or the same settings frozen into the URL. This one never changes on its own, so a
        saved change here does not reach it.
      </p>
      <div className="admin-embed-url">
        <code>{fixedUrl}</code>
        <CopyButton value={fixedUrl} label="fixed watcher source" />
      </div>
    </div>
  );
}

function ObsSources({ station, busy, act, call }: SectionProps) {
  // The pages are prerendered, so the host is only known once this runs in a
  // browser. Until then the paths stand in for the full URLs.
  const [origin, setOrigin] = useState('');
  // The site's root, base path included, which every OBS source URL hangs off.
  useEffect(() => setOrigin(`${window.location.origin}${BASE_PATH}`), []);

  return (
    <section className="admin-card">
      <h2>OBS browser sources</h2>
      <p className="admin-help">
        Add any of these as a Browser Source. The player carries the station's audio and stays in sync
        with it; the overlays are transparent and silent.
      </p>
      <PersonalWatcherSource origin={origin} busy={busy} act={act} call={call} station={station} />

      <h3>Fixed sources</h3>
      <p className="admin-help">
        Options below become part of the copied URL. They stay fixed until the URL changes in OBS.
      </p>
      <ul className="admin-embed-links">
        <EmbedSource
          origin={origin}
          station={station}
          path="/embed/player"
          name="Synchronized video player"
          size="1920 × 1080"
          options={[
            {
              kind: 'toggle',
              name: 'captions',
              on: 'on',
              label: 'Leave YouTube captions alone',
              hint: 'Off hides them. On leaves them to YouTube’s own setting.',
            },
            {
              kind: 'toggle',
              name: 'endcover',
              on: 'on',
              label: 'Cover YouTube end screens (experimental)',
              hint: 'On covers the last 20 seconds of a YouTube video with its artwork, since YouTube offers no way to switch end screens off. The sound plays on, but the end of every video is hidden.',
            },
          ]}
        />
        <EmbedSource
          origin={origin}
          station={station}
          path="/embed/playing"
          name="Now-playing overlay"
          size="1200 × 240"
          options={[
            {
              kind: 'choice',
              name: 'meta',
              label: 'Text under the title',
              values: ['small', 'normal', 'large'],
              fallback: 'normal',
              labels: { small: 'Small', normal: 'Normal', large: 'Large' },
            },
            {
              kind: 'toggle',
              name: 'progress',
              on: '0',
              label: 'Hide the progress bar',
              hint: 'The bar under the text that fills as the track plays.',
            },
          ]}
        />
        <EmbedSource
          origin={origin}
          station={station}
          path="/embed/progress"
          name="Progress bar"
          size="Any width · 40 high"
          preview={40}
          options={[
            { kind: 'number', name: 'height', label: 'Bar height (px)', fallback: 8, hint: 'From 2 to 80.' },
            {
              kind: 'text',
              name: 'color',
              label: 'Colour',
              placeholder: 'accent, or a hex like ff0080',
              hint: 'Left empty, the station accent.',
            },
            {
              kind: 'choice',
              name: 'time',
              label: 'Time text',
              values: ['none', 'left', 'right'],
              fallback: 'none',
              labels: { none: 'None', left: 'Left', right: 'Right' },
            },
            {
              kind: 'choice',
              name: 'track',
              label: 'Track darkness',
              values: ['0', '0.2', '0.35', '0.5', '0.75', '1'],
              fallback: '0.35',
              labels: { '0': 'Clear', '0.2': '20%', '0.35': '35%', '0.5': '50%', '0.75': '75%', '1': 'Solid' },
            },
            {
              kind: 'toggle',
              name: 'idle',
              on: 'hide',
              label: 'Hide while nothing plays',
              hint: 'Otherwise an empty bar stays up.',
            },
          ]}
        />
        <EmbedSource
          origin={origin}
          station={station}
          path="/embed/queue"
          name="Upcoming queue"
          size="Any width · 600 high"
          note="Rows fill the Browser Source width. Titles scroll when they do not fit."
        />
        <EmbedSource
          origin={origin}
          station={station}
          path="/embed/watchers"
          name="Who is watching"
          size="1920 × 1080"
          note="Needs the stream watch above to be on. Transparent, so lay it over the stream. Fixed seats do not shift when somebody leaves."
          options={WATCHER_SOURCE_OPTIONS}
        />
      </ul>

      <h3>Source settings</h3>
      <ul className="admin-steps">
        <li>
          Turn on <strong>Control audio via OBS</strong>, so the mixer owns the volume instead of the
          computer's speakers.
        </li>
        <li>
          Turn on <strong>Shutdown source when not visible</strong>, so nothing plays off-scene. It
          rejoins the station at the right timestamp when it comes back.
        </li>
        <li>
          Leave <strong>Refresh browser source when scene becomes active</strong> off. The shutdown
          already reloads it.
        </li>
        <li>
          Do not crop or cover the player. To use it in several scenes, add the same source to each one
          rather than making copies, or the audio doubles.
        </li>
      </ul>
    </section>
  );
}

interface RuleRowProps {
  rule: RuleSummary;
  canShare: boolean;
  station: string;
  busy: boolean;
  act: (work: () => Promise<unknown>, message: string) => Promise<void>;
  call: (path: string, method?: string, body?: unknown) => Promise<any>;
  entries: RuleEntrySummary[] | undefined;
  index: number;
  total: number;
  onMove: (destination: MoveDestination) => void;
  onToggleEntries: () => void;
  onEntryRemoved: () => void;
}

function RuleRow({
  rule,
  canShare,
  station,
  busy,
  act,
  call,
  entries,
  index,
  total,
  onMove,
  onToggleEntries,
  onEntryRemoved,
}: RuleRowProps) {
  const [editing, setEditing] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [name, setName] = useState(rule.name);
  const [description, setDescription] = useState(rule.description);

  useEffect(() => {
    setName(rule.name);
    setDescription(rule.description);
  }, [rule.name, rule.description]);

  function save() {
    if (!name.trim()) return;
    void act(async () => {
      await call(`/api/rules/${rule.id}`, 'PATCH', {
        name: name.trim(),
        description: description.trim(),
      });
      setEditing(false);
    }, `Saved "${name.trim()}".`);
  }

  if (editing) {
    return (
      <li>
        <div className="admin-form admin-form-edit">
          <label>
            Rule name
            <input type="text" value={name} onChange={(event) => setName(event.currentTarget.value)} />
          </label>
          <label className="admin-wide">
            Description
            <textarea
              rows={3}
              value={description}
              onChange={(event) => setDescription(event.currentTarget.value)}
            />
          </label>
          <div className="admin-row-actions">
            <button type="button" disabled={busy || !name.trim()} onClick={save}>
              Save
            </button>
            <button
              type="button"
              onClick={() => {
                setName(rule.name);
                setDescription(rule.description);
                setEditing(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      </li>
    );
  }

  return (
    <li>
      <div className="admin-row">
        <div>
          <strong className={rule.active ? undefined : 'admin-inactive'}>{rule.name}</strong>
          <span className="admin-meta">
            {rule.enforcement === 'blocklist' ? `${rule.entryCount} blocked` : 'advisory only'}
          </span>
          {!rule.active && <span className="admin-meta">switched off</span>}
          {rule.description && <p className="admin-description">{rule.description}</p>}
        </div>
        <div className="admin-row-actions">
          <div className="admin-move">
            <button
              type="button"
              disabled={busy || index === 0}
              onClick={() => onMove('top')}
              title="Move to top"
              aria-label={`Move ${rule.name} to the top`}
            >
              <ArrowUpToLine size={15} />
            </button>
            <button
              type="button"
              disabled={busy || index === 0}
              onClick={() => onMove('up')}
              title="Move up"
              aria-label={`Move ${rule.name} up`}
            >
              <ChevronUp size={15} />
            </button>
            <button
              type="button"
              disabled={busy || index === total - 1}
              onClick={() => onMove('down')}
              title="Move down"
              aria-label={`Move ${rule.name} down`}
            >
              <ChevronDown size={15} />
            </button>
            <button
              type="button"
              disabled={busy || index === total - 1}
              onClick={() => onMove('bottom')}
              title="Move to bottom"
              aria-label={`Move ${rule.name} to the bottom`}
            >
              <ArrowDownToLine size={15} />
            </button>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void act(
                () => call(`/api/rules/${rule.id}`, 'PATCH', { active: !rule.active }),
                rule.active ? `"${rule.name}" is switched off.` : `"${rule.name}" is back on.`,
              )
            }
          >
            {rule.active ? (
              <>
                <ToggleRight size={15} /> On
              </>
            ) : (
              <>
                <ToggleLeft size={15} /> Off
              </>
            )}
          </button>
          <button type="button" onClick={() => setEditing(true)}>
            <Pencil size={15} /> Edit
          </button>
          {rule.enforcement === 'blocklist' && (
            <button type="button" onClick={onToggleEntries}>
              {entries ? 'Hide list' : 'Show list'}
            </button>
          )}
          {rule.enforcement === 'blocklist' && (
            <button type="button" onClick={() => setSharing((open) => !open)}>
              {canShare ? (sharing ? 'Hide sharing' : 'Sharing') : sharing ? 'Hide changes' : 'Changes'}
            </button>
          )}
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() =>
              void act(() => call(`/api/rules/${rule.id}`, 'DELETE'), `Deleted "${rule.name}".`)
            }
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {entries && (
        <BlockForm
          ruleId={rule.id}
          busy={busy}
          act={act}
          call={call}
          station={station}
          onBlocked={onEntryRemoved}
        />
      )}

      {entries && (
        <ul className="admin-entries">
          {entries.length === 0 && <li className="admin-empty">Nothing listed.</li>}
          {entries.map((entry) => (
            <li key={entry.id}>
              <span>
                <em>{entry.entryType}</em> · {entry.label}
                <span className="admin-meta">{entry.provider}</span>
                {entry.note && <span className="admin-meta">{entry.note}</span>}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await call(`/api/rules/entries/${entry.id}`, 'DELETE');
                    onEntryRemoved();
                  }, `Unblocked ${entry.label}.`)
                }
              >
                Unblock
              </button>
            </li>
          ))}
        </ul>
      )}

      {sharing && (
        <RuleSharing ruleId={rule.id} canShare={canShare} busy={busy} act={act} call={call} station={station} />
      )}
    </li>
  );
}

/**
 * Who else may edit a rule's list, and what has been changed on it. A rule
 * other stations follow changes their queues too, so every change is logged
 * here and the owner can undo any of them.
 */
function RuleSharing({
  ruleId,
  canShare,
  busy,
  act,
  call,
}: SectionProps & { ruleId: string; canShare: boolean }) {
  const [editors, setEditors] = useState<RuleEditor[] | null>(null);
  const [changes, setChanges] = useState<RuleChange[] | null>(null);
  const [grantee, setGrantee] = useState('');
  const [kind, setKind] = useState<'username' | 'station'>('username');

  const load = useCallback(async () => {
    const [editorList, changeList] = await Promise.all([
      canShare ? call(`/api/rules/${ruleId}/editors`) : Promise.resolve({ editors: [] }),
      call(`/api/rules/${ruleId}/changes`),
    ]);
    setEditors(editorList.editors);
    setChanges(changeList.changes);
  }, [call, ruleId, canShare]);

  useEffect(() => {
    void load();
  }, [load]);

  function grant(event: SubmitEvent) {
    event.preventDefault();
    const value = grantee.trim();
    if (!value) return;
    void act(async () => {
      await call(`/api/rules/${ruleId}/editors`, 'POST', kind === 'username' ? { username: value } : { station: value });
      setGrantee('');
      await load();
    }, kind === 'username' ? `${value} can edit this list.` : `The ${value} station can edit this list.`);
  }

  return (
    <div className="admin-sharing">
      {canShare && (
        <>
      <h3>Who else can edit this list</h3>
      <p className="admin-help">
        This station's owner, co-owners and mods always can. Other stations can follow this rule without
        editing it.
      </p>
      {editors === null ? (
        <p className="admin-empty">Loading…</p>
      ) : (
        <ul className="admin-entries">
          {editors.length === 0 && <li className="admin-empty">Nobody else.</li>}
          {editors.map((editor) => (
            <li key={editor.id}>
              <span>
                {editor.station ? (
                  <>
                    <em>station</em> · {editor.station.name}
                    <span className="admin-meta">its owner, co-owners and mods</span>
                  </>
                ) : (
                  <>
                    <em>person</em> · {editor.username}
                  </>
                )}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await call(`/api/rules/editors/${editor.id}`, 'DELETE');
                    await load();
                  }, 'Edit access taken back.')
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="admin-form admin-form-inline" onSubmit={grant}>
        <label>
          Give edit access to
          <select value={kind} onChange={(event) => setKind(event.currentTarget.value as 'username' | 'station')}>
            <option value="username">A person</option>
            <option value="station">A station</option>
          </select>
        </label>
        <label>
          {kind === 'username' ? 'Username' : 'Station address'}
          <input
            type="text"
            value={grantee}
            placeholder={kind === 'username' ? 'As they sign in with Destiny' : 'late-night'}
            onChange={(event) => setGrantee(event.currentTarget.value)}
          />
        </label>
        <button type="submit" disabled={busy || !grantee.trim()}>
          Give access
        </button>
      </form>

        </>
      )}
      <h3>Changes to the list</h3>
      {changes === null ? (
        <p className="admin-empty">Loading…</p>
      ) : (
        <ul className="admin-entries">
          {changes.length === 0 && <li className="admin-empty">Nothing changed yet.</li>}
          {changes.map((change) => (
            <li key={change.id}>
              <span className={change.revertedAt ? 'admin-inactive' : undefined}>
                <em>{change.action === 'add' ? 'blocked' : 'unblocked'}</em> · {change.label}
                <span className="admin-meta">
                  {change.actor ?? 'someone'} · {new Date(change.createdAt).toLocaleString()}
                </span>
                {change.revertedAt && <span className="admin-meta">undone</span>}
              </span>
              {!change.revertedAt && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await call(`/api/rules/changes/${change.id}/revert`, 'POST');
                      await load();
                    }, `Undid ${change.action === 'add' ? 'blocking' : 'unblocking'} ${change.label}.`)
                  }
                >
                  Undo
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Rules other stations keep. Following one enforces it here exactly as its
 * home station keeps it, tracks blocked later included; copying one makes a
 * rule of this station's own, starting from that list.
 */
function SharedRulesSection({ station, busy, act, call }: SectionProps) {
  const [shared, setShared] = useState<SharedRule[] | null>(null);

  const load = useCallback(async () => {
    setShared((await call(`/api/stations/${station}/rules/shared`)).rules);
  }, [call, station]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="admin-card">
      <h2>
        <Ban size={18} /> Rules from other stations
      </h2>
      <p className="admin-help">
        Follow a rule to enforce it here as its station keeps it, including what it blocks later.
        Copy it to start a rule of your own from its list.
      </p>
      {shared === null ? (
        <p className="admin-empty">Loading…</p>
      ) : (
        <ul className="admin-list">
          {shared.length === 0 && <li className="admin-empty">No other station has rules yet.</li>}
          {shared.map((rule) => (
            <li key={rule.id}>
              <div className="admin-row">
                <div>
                  <strong>{rule.name}</strong>
                  <span className="admin-meta">{rule.station.name}</span>
                  <span className="admin-meta">
                    {rule.enforcement === 'blocklist' ? `${rule.entryCount} blocked` : 'advisory only'}
                  </span>
                  {rule.followed && <span className="admin-meta">followed</span>}
                  {rule.description && <p className="admin-description">{rule.description}</p>}
                </div>
                <div className="admin-row-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await call(
                          `/api/stations/${station}/rules/follows/${rule.id}`,
                          rule.followed ? 'DELETE' : 'PUT',
                        );
                        await load();
                      }, rule.followed ? `Stopped following "${rule.name}".` : `Following "${rule.name}".`)
                    }
                  >
                    {rule.followed ? 'Unfollow' : 'Follow'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => call(`/api/stations/${station}/rules/copies/${rule.id}`, 'POST'),
                        `Copied "${rule.name}" into this station.`,
                      )
                    }
                  >
                    Copy
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Every station, with who owns it, for a site admin to find one and open its settings. */
function StationsSection({ call }: Pick<SectionProps, 'call'>) {
  const [list, setList] = useState<StationListing[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void call('/api/stations')
      .then((payload: { stations: StationListing[] }) => setList(payload.stations))
      .catch((cause: Error) => setError(cause.message));
  }, [call]);

  return (
    <section className="admin-card">
      <h2>
        <RadioTower size={18} /> Stations
      </h2>
      <p className="admin-help">
        Every station on the site. A station's settings, where it can also be deleted, open from
        Settings.
      </p>
      {error && <p className="admin-error">{error}</p>}
      <ul className="admin-list">
        {list?.map((item) => (
          <li key={item.slug}>
            <div className="admin-row">
              <div>
                <strong>{item.name}</strong>
                <span className="admin-meta">/s/{item.slug}</span>
                <span className="admin-meta">
                  {item.owner ? `owned by ${item.owner}` : 'the main station'}
                </span>
                <span className="admin-meta">{item.listenerCount} listening</span>
              </div>
              <div className="admin-row-actions">
                <a className="admin-link" href={stationPath(item.slug)}>
                  Open
                </a>
                {item.slug !== MAIN_STATION_SLUG && (
                  <a className="admin-link" href={sitePath(`/admin?station=${encodeURIComponent(item.slug)}`)}>
                    Settings
                  </a>
                )}
              </div>
            </div>
          </li>
        ))}
        {list === null && !error && <li className="admin-empty">Loading…</li>}
      </ul>
    </section>
  );
}

/**
 * Deleting a station, confirmed by typing its address, since nothing of it can be
 * brought back.
 */
function DeleteStationSection({
  station,
  name,
  call,
}: Pick<SectionProps, 'station' | 'call'> & { name: string }) {
  const [typed, setTyped] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (typed.trim().toLowerCase() !== station) return;
    setDeleting(true);
    setError(null);
    try {
      await call(`/api/stations/${station}`, 'DELETE');
      window.location.assign(sitePath('/stations'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The station could not be deleted.');
      setDeleting(false);
    }
  }

  return (
    <section className="admin-card admin-card-danger">
      <h2>
        <Trash2 size={18} /> Delete this station
      </h2>
      <p className="admin-help">
        Deletes {name} for good: its queue and history, settings, rules, moderators, and OBS sources.
        Tracks people have waiting here go with it, and anyone tuned in goes back to the main station.
      </p>
      {error && <p className="admin-error">{error}</p>}
      <form className="admin-form admin-form-inline" onSubmit={(event) => void submit(event)}>
        <label>
          Type {station} to confirm
          <input
            type="text"
            value={typed}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTyped(event.currentTarget.value)}
          />
        </label>
        <button
          type="submit"
          className="danger"
          disabled={deleting || typed.trim().toLowerCase() !== station}
        >
          {deleting ? <Loader2 className="spin" size={15} /> : <Trash2 size={15} />} Delete station
        </button>
      </form>
    </section>
  );
}

interface SectionProps {
  /** The slug of the station being managed. */
  station: string;
  busy: boolean;
  act: (work: () => Promise<unknown>, message: string) => Promise<void>;
  call: (path: string, method?: string, body?: unknown) => Promise<any>;
}

/**
 * Adding to a blocklist without waiting for somebody to play the thing.
 *
 * Two ways in, because there are two ways an admin knows what they want gone.
 * A link is read exactly as a request would be, so the same paste blocks one
 * track or everything by whoever published it. A search is for when the name is
 * known and the link is not, and every result offers the same two choices,
 * which is also how a channel is blocked: find one of its videos and block the
 * channel rather than the video.
 *
 * There is no channel search. The library the station searches YouTube with reads
 * videos and playlists and nothing else, and YouTube's own channel search costs
 * a hundred quota units a query for something any video by that channel already
 * answers for free.
 *
 * On SoundCloud the same button blocks the account that uploaded the track,
 * which is that provider's equivalent of a channel.
 */
function BlockForm({
  ruleId,
  busy,
  act,
  call,
  onBlocked,
}: SectionProps & { ruleId: string; onBlocked: () => void }) {
  const [value, setValue] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const typed = value.trim();
  const isLink = /^https?:\/\//i.test(typed);

  function block(url: string, entryType: 'track' | 'artist', label: string) {
    void act(async () => {
      await call(`/api/rules/${ruleId}/entries`, 'POST', { url, entryType });
      setValue('');
      setResults([]);
      // The list is folded shut so the next look at it reads from the server
      // rather than from what was on screen before the block.
      onBlocked();
    }, `Blocked ${label}.`);
  }

  function search(event: SubmitEvent) {
    event.preventDefault();
    if (typed.length < 2) return;
    if (isLink) {
      // A link needs no searching: it already names one track.
      block(typed, 'track', 'that track');
      return;
    }
    void act(async () => {
      setSearching(true);
      try {
        const payload = await call(`/api/search?q=${encodeURIComponent(typed)}`);
        setResults(payload.results);
      } finally {
        setSearching(false);
      }
    }, `Searched for "${typed}".`);
  }

  return (
    <div className="admin-block">
      <form onSubmit={search}>
        <input
          value={value}
          maxLength={400}
          placeholder="Paste a YouTube or SoundCloud link, or search for a track"
          aria-label="Track to block"
          onChange={(event) => setValue(event.currentTarget.value)}
        />
        {isLink ? (
          <>
            <button type="button" disabled={busy} onClick={() => block(typed, 'track', 'that track')}>
              <Ban size={14} /> Block track
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => block(typed, 'artist', 'that channel')}
            >
              <Ban size={14} /> Block channel
            </button>
          </>
        ) : (
          <button type="submit" disabled={busy || typed.length < 2}>
            {searching ? 'Searching…' : 'Search'}
          </button>
        )}
      </form>

      {results.length > 0 && (
        <ul className="admin-block-results">
          {results.map((result) => (
            <li key={result.url}>
              {result.thumbnailUrl ? (
                <img src={smallThumbnail(result.thumbnailUrl)} alt="" loading="lazy" />
              ) : (
                <span className="admin-block-art"><ListMusic size={14} /></span>
              )}
              <div>
                <a href={result.url} target="_blank" rel="noreferrer">{result.title}</a>
                <span>
                  {result.provider === 'youtube' ? 'YouTube' : 'SoundCloud'} · {result.artist}
                </span>
              </div>
              <div className="admin-row-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => block(result.url, 'track', `"${result.title}"`)}
                >
                  Track
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => block(result.url, 'artist', result.artist)}
                  title={
                    result.provider === 'youtube'
                      ? 'Block everything from this channel'
                      : 'Block everything from this SoundCloud account'
                  }
                >
                  {result.provider === 'youtube' ? 'Channel' : 'Account'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** "United Arab Emirates (AE)" — the text the region box shows for a code. */
function regionLabel(code: string, regions: PlaybackRegion[]): string {
  const match = regions.find((region) => region.code === code);
  return match ? `${match.name} (${match.code})` : code;
}

/**
 * Accepts either half of the label: a bare code typed straight in, or a name
 * picked from the list, which arrives with its code in trailing brackets.
 */
function regionCode(text: string, regions: PlaybackRegion[]): string | null {
  const trimmed = text.trim();
  const bracketed = /\(([A-Za-z]{2})\)$/.exec(trimmed)?.[1];
  if (bracketed) return bracketed.toUpperCase();
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  const named = regions.find(
    (region) => region.name.toLowerCase() === trimmed.toLowerCase(),
  );
  return named?.code ?? null;
}

function SettingsSection({
  settings,
  regions,
  station,
  busy,
  act,
  call,
}: SectionProps & { settings: Settings; regions: PlaybackRegion[] }) {
  const [draft, setDraft] = useState(settings);
  const [cooldown, setCooldown] = useState(() => cooldownParts(settings.repeatCooldownSeconds));
  const [regionText, setRegionText] = useState(() => regionLabel(settings.targetCountry, regions));
  const [linkLabel, setLinkLabel] = useState(settings.headerLink?.label ?? '');
  const [linkUrl, setLinkUrl] = useState(settings.headerLink?.url ?? '');
  const [linkError, setLinkError] = useState<string | null>(null);
  useEffect(() => {
    setDraft(settings);
    setCooldown(cooldownParts(settings.repeatCooldownSeconds));
    setLinkLabel(settings.headerLink?.label ?? '');
    setLinkUrl(settings.headerLink?.url ?? '');
  }, [settings]);
  useEffect(
    () => setRegionText(regionLabel(settings.targetCountry, regions)),
    [settings.targetCountry, regions],
  );

  function submit(event: SubmitEvent) {
    event.preventDefault();
    // Both blank takes the link down. Otherwise it is checked here only to say
    // what is wrong in words; the server checks it again either way.
    let headerLink: Settings['headerLink'] = null;
    if (linkLabel.trim() || linkUrl.trim()) {
      const parsed = stationLinkSchema.safeParse({ label: linkLabel, url: linkUrl });
      if (!parsed.success) {
        setLinkError(parsed.error.issues[0]?.message ?? 'That link cannot be used.');
        return;
      }
      headerLink = parsed.data;
    }
    setLinkError(null);
    void act(
      () => call(`/api/stations/${station}/settings`, 'PATCH', { ...draft, headerLink }),
      'Station settings saved.',
    );
  }

  return (
    <section className="admin-card">
      <h2>Station settings</h2>
      <form className="admin-form" onSubmit={submit}>
        <label className="admin-wide">
          Station description
          <textarea
            rows={8}
            value={draft.description}
            placeholder="What this station is, and anything listeners should know."
            onChange={(event) => setDraft({ ...draft, description: event.currentTarget.value })}
          />
          <small>Shown on the player. Leave a blank line between paragraphs.</small>
        </label>

        <fieldset className="admin-wide admin-link-fields">
          <legend>Header link</legend>
          <label>
            Label
            <input
              type="text"
              maxLength={STATION_LINK_LABEL_MAX}
              value={linkLabel}
              placeholder="Community Puzzle"
              onChange={(event) => setLinkLabel(event.currentTarget.value)}
            />
          </label>
          <label>
            Address
            <input
              type="url"
              value={linkUrl}
              placeholder="https://example.com/"
              onChange={(event) => setLinkUrl(event.currentTarget.value)}
            />
          </label>
          <small>
            One link of the station's own, shown in the page header beside the logo. An http
            or https address, and a label of up to {STATION_LINK_LABEL_MAX} characters. Leave both
            blank for none.
          </small>
          {linkError && <small className="admin-field-error" role="alert">{linkError}</small>}
        </fieldset>

        <label>
          Track length limit (minutes)
          <input
            type="number"
            min={1}
            max={TRACK_LENGTH_LIMIT_MAX_SECONDS / 60}
            value={Math.round(draft.maxDurationSeconds / 60)}
            onChange={(event) =>
              setDraft({ ...draft, maxDurationSeconds: Number(event.currentTarget.value) * 60 })
            }
          />
          <small>1 to {TRACK_LENGTH_LIMIT_MAX_SECONDS / 60} minutes (12 hours). Live streams can't be queued.</small>
        </label>

        <label>
          Shortest limit when the queue is busy (minutes)
          <input
            type="number"
            min={0}
            max={Math.round(draft.maxDurationSeconds / 60)}
            value={Math.round(draft.shortestDurationSeconds / 60)}
            onChange={(event) =>
              setDraft({ ...draft, shortestDurationSeconds: Number(event.currentTarget.value) * 60 })
            }
          />
          <small>
            Shares the length limit among the people in the queue (not counting anyone away): alone they get
            all of it, with 4 people a quarter, never below this. A longer track stays in its queue and plays
            once the queue is smaller. 1 up to the length limit, or 0 to keep the full limit for everyone.
          </small>
        </label>

        <label>
          Track repeat cooldown
          <span className="admin-unit-field">
            <input
              type="number"
              min={300 / COOLDOWN_UNIT_SECONDS[cooldown.unit]}
              max={2_592_000 / COOLDOWN_UNIT_SECONDS[cooldown.unit]}
              step="any"
              value={cooldown.amount}
              onChange={(event) => {
                const amount = Number(event.currentTarget.value);
                setCooldown({ ...cooldown, amount });
                setDraft({
                  ...draft,
                  repeatCooldownSeconds: cooldownSeconds(amount, cooldown.unit),
                });
              }}
            />
            <select
              aria-label="Track repeat cooldown unit"
              value={cooldown.unit}
              onChange={(event) => {
                const unit = event.currentTarget.value as CooldownUnit;
                const amount = draft.repeatCooldownSeconds / COOLDOWN_UNIT_SECONDS[unit];
                setCooldown({ amount, unit });
              }}
            >
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </span>
          <small>How long after a track starts before it can be requested again. 5 minutes to 30 days.</small>
        </label>

        <label>
          Playback region
          <input
            type="text"
            list="playback-regions"
            value={regionText}
            placeholder="Start typing a country"
            onChange={(event) => {
              const text = event.currentTarget.value;
              setRegionText(text);
              const code = regionCode(text, regions);
              if (code) setDraft({ ...draft, targetCountry: code });
            }}
            onBlur={() => setRegionText(regionLabel(draft.targetCountry, regions))}
          />
          <datalist id="playback-regions">
            {regions.map((region) => (
              <option key={region.code} value={`${region.name} (${region.code})`} />
            ))}
          </datalist>
          <small>
            {REGION_HINT} Currently {draft.targetCountry}.
          </small>
        </label>

        <label>
          Downvote skip
          <select
            value={draft.skipMode}
            onChange={(event) =>
              setDraft({ ...draft, skipMode: event.currentTarget.value as Settings['skipMode'] })
            }
          >
            <option value="absolute">A fixed number of downvotes</option>
            <option value="ratio">A share of the listeners</option>
          </select>
        </label>

        {draft.skipMode === 'absolute' ? (
          <label>
            Downvotes needed
            <input
              type="number"
              min={1}
              max={500}
              value={draft.skipDownvotes}
              onChange={(event) =>
                setDraft({ ...draft, skipDownvotes: Number(event.currentTarget.value) })
              }
            />
          </label>
        ) : (
          <label>
            Percent of listeners
            <input
              type="number"
              min={1}
              max={100}
              value={draft.skipRatioPercent}
              onChange={(event) =>
                setDraft({ ...draft, skipRatioPercent: Number(event.currentTarget.value) })
              }
            />
          </label>
        )}

        <label className="admin-check">
          <input
            type="checkbox"
            checked={draft.revealRequester}
            onChange={(event) => setDraft({ ...draft, revealRequester: event.currentTarget.checked })}
          />
          Show who requested each track
          <small>
            Turn this off to hide requesters from listeners until a track is ending. This station's
            owner and mods always see them.
          </small>
        </label>

        <label>
          Away after (minutes)
          <input
            type="number"
            min={1}
            max={QUEUE_TIMER_MAX_MINUTES}
            value={draft.awayGraceMinutes}
            onChange={(event) => setDraft({ ...draft, awayGraceMinutes: Number(event.currentTarget.value) })}
          />
          <small>
            Someone in the queue with the station closed this long is away: their turn is passed over,
            keeping their place, until they come back. At least 1, up to a year ({QUEUE_TIMER_MAX_MINUTES}).
          </small>
        </label>

        <label>
          Leave the queue after (minutes)
          <input
            type="number"
            min={0}
            max={QUEUE_TIMER_MAX_MINUTES}
            value={draft.awayRemovalMinutes}
            onChange={(event) => setDraft({ ...draft, awayRemovalMinutes: Number(event.currentTarget.value) })}
          />
          <small>
            Gone this long, they leave the queue and keep their tracks. At least the away time and up to
            a year ({QUEUE_TIMER_MAX_MINUTES}), or 0 to only pass them over.
          </small>
        </label>

        <label>
          Ask "Keep my spot?" after (idle minutes)
          <input
            type="number"
            min={0}
            max={QUEUE_TIMER_MAX_MINUTES}
            value={draft.afkMinutes}
            onChange={(event) => setDraft({ ...draft, afkMinutes: Number(event.currentTarget.value) })}
          />
          <small>
            Someone in the queue who hasn't voted, requested, saved or changed their queue or playlists for
            this long is asked whether to keep their spot as their turn comes near. 10 up to a year ({QUEUE_TIMER_MAX_MINUTES}), or 0 to never ask.
          </small>
        </label>

        <label>
          Time to answer (minutes)
          <input
            type="number"
            min={1}
            max={QUEUE_TIMER_MAX_MINUTES}
            value={draft.stillHereAnswerMinutes}
            onChange={(event) =>
              setDraft({ ...draft, stillHereAnswerMinutes: Number(event.currentTarget.value) })
            }
          />
          <small>
            Unanswered by then, their turn is passed over like an away person's, keeping their place. An answer
            later still puts them back in turn. At least 1, up to a year ({QUEUE_TIMER_MAX_MINUTES}).
          </small>
        </label>

        <label className="admin-check">
          <input
            type="checkbox"
            checked={draft.countChatActivity}
            onChange={(event) => setDraft({ ...draft, countChatActivity: event.currentTarget.checked })}
          />
          Count chat messages as activity
          <small>
            A public destiny.gg chat message from someone in the queue counts as being here. Only the time of
            their last message is kept, in the server's memory; nothing is stored.
          </small>
        </label>

        <button type="submit" disabled={busy}>
          <Check size={16} /> Save settings
        </button>
      </form>
    </section>
  );
}

function NewRuleForm({ station, busy, act, call }: SectionProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [enforcement, setEnforcement] = useState<'blocklist' | 'advisory'>('blocklist');

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    void act(async () => {
      await call(`/api/stations/${station}/rules`, 'POST', { name: name.trim(), description: description.trim(), enforcement });
      setName('');
      setDescription('');
    }, `Added "${name.trim()}".`);
  }

  return (
    <form className="admin-form admin-form-inline" onSubmit={submit}>
      <label>
        Rule name
        <input
          type="text"
          value={name}
          placeholder="No meme songs"
          onChange={(event) => setName(event.currentTarget.value)}
        />
      </label>
      <label>
        Description
        <input
          type="text"
          value={description}
          placeholder="Shown to listeners"
          onChange={(event) => setDescription(event.currentTarget.value)}
        />
      </label>
      <label>
        Kind
        <select
          value={enforcement}
          onChange={(event) => setEnforcement(event.currentTarget.value as 'blocklist' | 'advisory')}
        >
          <option value="blocklist">Keeps a blocklist</option>
          <option value="advisory">Advisory only</option>
        </select>
      </label>
      <button type="submit" disabled={busy || !name.trim()}>
        Add rule
      </button>
    </form>
  );
}

/**
 * Who runs this station. The owner picks the moderators by the name they sign in
 * with; somebody who has never signed in to the radio cannot be picked yet.
 */
function ModeratorsSection({
  moderators,
  siteAdmin,
  station,
  busy,
  act,
  call,
}: SectionProps & { moderators: StationModerator[]; siteAdmin: boolean }) {
  const [username, setUsername] = useState('');

  const setRole = (name: string, role: 'coowner' | 'mod' | null) =>
    call(`/api/stations/${station}/moderators/${encodeURIComponent(name)}`, 'PUT', { role });
  // Only a site admin decides who owns a station.
  const setOwner = (name: string, owner: boolean) =>
    call(`/api/stations/${station}/owners/${encodeURIComponent(name)}`, 'PUT', { owner });

  function submit(event: SubmitEvent) {
    event.preventDefault();
    add('mod');
  }

  function add(role: 'coowner' | 'mod') {
    const name = username.trim();
    if (!name) return;
    void act(async () => {
      await setRole(name, role);
      setUsername('');
    }, role === 'mod' ? `${name} now moderates this station.` : `${name} is now a co-owner of this station.`);
  }

  function addOwner() {
    const name = username.trim();
    if (!name) return;
    void act(async () => {
      await setOwner(name, true);
      setUsername('');
    }, `${name} now owns this station.`);
  }

  return (
    <section className="admin-card">
      <h2>
        <Users size={18} /> Moderators
      </h2>
      <p className="admin-help">
        Moderators can skip, block, hide plays and reorder the queue here, and add to this station's
        block lists. Co-owners can also change its settings and rules. Only owners choose who is a
        co-owner or mod, share rules with other stations, or delete the station.
        {siteAdmin && ' As site admin, you decide who owns it.'}
      </p>
      <ul className="admin-list">
        {moderators.map((member) => (
          <li key={member.id}>
            <div className="admin-row">
              <div>
                <strong>{member.username}</strong>
                {member.role !== 'mod' && (
                  <span className="admin-meta">
                    <Shield size={13} /> {member.role === 'owner' ? 'owner' : 'co-owner'}
                  </span>
                )}
              </div>
              {member.role === 'owner' && siteAdmin && (
                <div className="admin-row-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => setOwner(member.username, false),
                        `${member.username} no longer owns this station.`,
                      )
                    }
                  >
                    Remove
                  </button>
                </div>
              )}
              {member.role !== 'owner' && (
                <div className="admin-row-actions">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => setRole(member.username, member.role === 'mod' ? 'coowner' : 'mod'),
                        member.role === 'mod'
                          ? `${member.username} is now a co-owner of this station.`
                          : `${member.username} is now a mod of this station.`,
                      )
                    }
                  >
                    {member.role === 'mod' ? 'Make co-owner' : 'Make mod'}
                  </button>
                  {siteAdmin && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void act(() => setOwner(member.username, true), `${member.username} now owns this station.`)
                      }
                    >
                      Make owner
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        () => setRole(member.username, null),
                        `${member.username} no longer helps run this station.`,
                      )
                    }
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          </li>
        ))}
        {moderators.length === 0 && <li className="admin-empty">Nobody yet.</li>}
      </ul>
      <form className="admin-form admin-form-inline" onSubmit={submit}>
        <label>
          Username
          <input
            type="text"
            value={username}
            placeholder="As they sign in with Destiny"
            onChange={(event) => setUsername(event.currentTarget.value)}
          />
        </label>
        <button type="submit" disabled={busy || !username.trim()}>
          Add moderator
        </button>
        <button type="button" disabled={busy || !username.trim()} onClick={() => add('coowner')}>
          Add co-owner
        </button>
        {siteAdmin && (
          <button type="button" disabled={busy || !username.trim()} onClick={addOwner}>
            Add owner
          </button>
        )}
      </form>
    </section>
  );
}
