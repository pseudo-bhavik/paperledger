import { useState, type ReactNode } from 'react';
import { NAV_ITEMS, ROUTE_PATHS, type RouteId } from '../lib/routes';
import { IconClose, IconMenu, Wordmark } from './Icons';

interface LayoutProps {
  route: RouteId;
  onNavigate: (route: RouteId) => void;
  online: boolean;
  swReady: boolean;
  sessionOnly: boolean;
  children: ReactNode;
}

export function Layout({
  route,
  onNavigate,
  online,
  swReady,
  sessionOnly,
  children,
}: LayoutProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  const handleLink = (e: React.MouseEvent<HTMLAnchorElement>, target: RouteId) => {
    e.preventDefault();
    setMenuOpen(false);
    onNavigate(target);
  };

  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <header className="border-b border-rule bg-paper-white/90">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4 sm:px-8">
          <a
            href={ROUTE_PATHS.home}
            onClick={(e) => handleLink(e, 'home')}
            className="no-underline"
          >
            <Wordmark />
            <span className="sr-only"> home</span>
          </a>

          <nav aria-label="Primary" className="hidden items-center gap-6 md:flex">
            {NAV_ITEMS.map((item) => {
              const active = route === item.id;
              return (
                <a
                  key={item.id}
                  href={ROUTE_PATHS[item.id]}
                  onClick={(e) => handleLink(e, item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={
                    active
                      ? 'border-b-2 border-ledger pb-1 text-sm font-medium text-ledger no-underline'
                      : 'border-b-2 border-transparent pb-1 text-sm font-normal text-ink-muted no-underline transition-colors hover:border-rule-strong hover:text-ink'
                  }
                >
                  {item.label}
                </a>
              );
            })}
          </nav>

          <button
            type="button"
            className="inline-flex items-center justify-center rounded-sm border border-rule-strong p-2 text-ink md:hidden"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={menuOpen}
            aria-controls="mobile-nav"
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            {menuOpen ? <IconClose /> : <IconMenu />}
          </button>
        </div>

        {menuOpen && (
          <nav
            id="mobile-nav"
            aria-label="Mobile"
            className="border-t border-rule bg-paper-white px-5 py-3 md:hidden"
          >
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {NAV_ITEMS.map((item) => {
                const active = route === item.id;
                return (
                  <li key={item.id}>
                    <a
                      href={ROUTE_PATHS[item.id]}
                      onClick={(e) => handleLink(e, item.id)}
                      aria-current={active ? 'page' : undefined}
                      className={
                        active
                          ? 'block rounded-sm bg-ledger-soft px-3 py-2 text-sm font-medium text-ledger no-underline'
                          : 'block rounded-sm px-3 py-2 text-sm text-ink no-underline hover:bg-paper-deep'
                      }
                    >
                      {item.label}
                    </a>
                  </li>
                );
              })}
            </ul>
          </nav>
        )}

        <div className="border-t border-rule bg-paper-deep/65">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-1 px-5 py-1.5 text-xs text-ink-muted sm:px-8">
            <span>Statements stay in your browser. Session-only mode is {sessionOnly ? 'ON' : 'OFF'}.</span>
            <span className="inline-flex items-center gap-4">
              <span>{online ? 'Network: Online' : 'Network: Offline'}</span>
              <span>{swReady ? 'Offline cache: Ready' : 'Offline cache: Preparing'}</span>
            </span>
          </div>
        </div>
      </header>

      <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-5 py-10 sm:px-8 sm:py-12">
        {children}
      </main>

      <footer className="border-t border-rule bg-paper-deep/50">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-5 py-7 text-xs text-ink-muted sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p className="m-0">
            <strong className="font-semibold text-ink">PaperLedger Beta</strong> · No statement uploads,
            no third-party analytics, no external fonts. Bank layouts &amp; Tally profiles are not yet
            verified with real files.
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <a
              href={ROUTE_PATHS.privacy}
              onClick={(e) => handleLink(e, 'privacy')}
              className="text-ledger underline underline-offset-4 hover:text-ledger-dark"
            >
              Privacy &amp; data controls
            </a>
            <a
              href={ROUTE_PATHS.guides}
              onClick={(e) => handleLink(e, 'guides')}
              className="text-ink-muted underline underline-offset-4 hover:text-ink"
            >
              Tally import guides
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
