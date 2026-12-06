import { sitePath } from '../client/paths';

interface SiteNavProps {
  active?: 'station' | 'stations' | 'stats' | 'history' | 'playlists';
  /** Listen goes back to the station being listened to, not always the main one. */
  listenHref: string;
}

const links = [
  { key: 'station', href: sitePath('/'), label: 'Listen' },
  { key: 'stations', href: sitePath('/stations'), label: 'Stations' },
  { key: 'stats', href: sitePath('/stats'), label: 'Stats' },
  { key: 'history', href: sitePath('/history'), label: 'History' },
  { key: 'playlists', href: sitePath('/playlists'), label: 'Playlists' },
  // The shared privacy page at the domain root, not under the radio's base path.
  { key: 'privacy', href: '/privacy/#dgg-radio', label: 'Privacy' },
] as const;

export default function SiteNav({ active, listenHref }: SiteNavProps) {
  return (
    <nav className="site-nav" aria-label="DGG Radio">
      <div>
        {links.map((link) => (
          <a
            key={link.key}
            href={link.key === 'station' ? listenHref : link.href}
            aria-current={active === link.key ? 'page' : undefined}
          >
            {link.label}
          </a>
        ))}
      </div>
    </nav>
  );
}
