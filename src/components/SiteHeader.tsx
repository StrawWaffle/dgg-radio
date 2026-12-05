import { ExternalLink, Headphones, LogIn, LogOut, MonitorPlay, Shield } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { DEFAULT_EMOTE, type StationLink, type StationListeners, type StationSnapshot } from '../shared/contracts';
import { listenersSummary } from '../shared/listeners';
import { userClass } from './flair';
import { isGlorpOrigin } from './listenEmbedProtocol';
import './SiteHeader.css';
import { sitePath } from '../client/paths';

interface SiteHeaderProps {
  children: ReactNode;
  /** The station's own link, such as back to a community site. Nothing shows without one. */
  link?: StationLink | null;
  /** A destiny.gg tab with Glorp, which opened this one, has been in touch within the last minute. */
  /** The origin of the page controlling this tab (window mode), while connected. */
  remoteFrom?: string | null;
}

interface SiteHeaderPresenceProps {
  connected?: boolean;
  listeners: StationListeners | null;
  stationName: string;
}

/** Whether the count shows the site and the stream apart. Kept in this browser. */
const SPLIT_KEY = 'dgg-radio:listeners-split';

export function SiteHeaderPresence({ connected, listeners, stationName }: SiteHeaderPresenceProps) {
  const [split, setSplit] = useState(false);
  useEffect(() => {
    try {
      setSplit(window.localStorage.getItem(SPLIT_KEY) === 'on');
    } catch {
      // Together, then.
    }
  }, []);
  const toggle = () => {
    setSplit(!split);
    try {
      window.localStorage.setItem(SPLIT_KEY, split ? 'off' : 'on');
    } catch {
      // Only for this visit.
    }
  };
  const title = listeners
    ? `${listenersSummary(listeners, stationName)}\nClick to show them ${split ? 'together' : 'apart'}.`
    : undefined;
  return (
    <div className="station-presence">
      {connected !== undefined && (
        <span className={connected ? 'connection-ok' : 'connection-wait'}>
          {connected ? 'Connected' : 'Reconnecting'}
        </span>
      )}
      {listeners && (
        <button type="button" className="listener-count" title={title} aria-label={title} onClick={toggle}>
          <Headphones size={15} />
          {split ? (
            <>
              {listeners.site}
              <MonitorPlay size={15} />
              {listeners.stream}
            </>
          ) : (
            listeners.count
          )}
        </button>
      )}
    </div>
  );
}

interface SiteHeaderAccountProps {
  apiUrl: string;
  me: StationSnapshot['me'];
  busy?: boolean;
  onLogout: () => void;
}

export function SiteHeaderAccount({ apiUrl, me, busy = false, onLogout }: SiteHeaderAccountProps) {
  return (
    <div className="account">
      {me ? (
        <>
          {/* The picture and the name are one link to the profile; on phones the picture alone shows. */}
          <a
            className={userClass(me, 'profile-link account-profile')}
            href={sitePath(`/profile/${encodeURIComponent(me.username)}`)}
            title={me.username}
          >
            <span className={userClass(me, 'avatar avatar-frame')} aria-hidden="true">
              {me.avatarUrl ? (
                <img src={me.avatarUrl} alt="" />
              ) : (
                <span className={`emote ${me.topEmote ?? DEFAULT_EMOTE}`} />
              )}
            </span>
            <span className="account-name">{me.username}</span>
          </a>
          {me.role === 'admin' && (
            <a className="admin-label" href={sitePath('/admin')} title="Station admin">
              <Shield size={13} aria-hidden="true" /><span className="header-label"> admin</span>
            </a>
          )}
          <button className="text-button" type="button" onClick={onLogout} disabled={busy} title="Sign out">
            <LogOut size={15} aria-hidden="true" /><span className="header-label"> Sign out</span>
          </button>
        </>
      ) : (
        <button
          className="login-button"
          type="button"
          onClick={() => { window.location.href = `${apiUrl}/api/auth/login`; }}
        >
          <LogIn size={16} aria-hidden="true" /><span className="header-label"> Sign in<span className="login-long"> with Destiny</span></span>
        </button>
      )}
    </div>
  );
}

/** A label split before its last word, which the link's icon stays with when the label wraps. */
function lastWord(label: string): [string, string] {
  const cut = label.trimEnd().lastIndexOf(' ');
  return cut < 0 ? ['', label] : [label.slice(0, cut + 1), label.slice(cut + 1)];
}

export default function SiteHeader({ children, link = null, remoteFrom = null }: SiteHeaderProps) {
  return (
    <header className="topbar">
      <div className="brand-block">
        <div className="brand-row">
          <a className="brand" href={sitePath('/player')}>
            <span className="emote pepeJAM" aria-hidden="true" />
            <span>DGG Radio</span>
            <span className="emote YAM" aria-hidden="true" />
          </a>
          {remoteFrom !== null &&
            (isGlorpOrigin(remoteFrom) ? (
              <span
                className="glorp-connected"
                role="status"
                title="The destiny.gg tab that opened this one can play, pause and set the volume here, through Glorp."
              >
                Connected to Glorp
              </span>
            ) : (
              <span
                className="glorp-connected"
                role="status"
                title="DGG Radio's player on another site opened this tab, and can play, pause and set the volume here."
              >
                Connected to the player
              </span>
            ))}
          {link && (
            <a
              className="station-header-link"
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              title={link.url}
            >
              <span>
                {lastWord(link.label)[0]}
                <span className="station-header-last">
                  {lastWord(link.label)[1]}
                  <ExternalLink size={13} aria-hidden="true" />
                </span>
              </span>
            </a>
          )}
        </div>
        <span className="disclaimer">Not affiliated with destiny.gg</span>
      </div>
      {children}
    </header>
  );
}
