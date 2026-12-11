import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { client } from '../client/game-client';
import { useApp } from '../client/store';
import { t } from '../i18n';
import { AuthScreen } from './AuthScreen';
import { Logo } from './icons';
import { Lobby } from './Lobby';
import { MatchScreen } from './match/MatchScreen';

export function App() {
  const { status, inMatch, connection, notice, username, elo } = useApp(
    useShallow((s) => ({
      status: s.status,
      inMatch: s.match !== null,
      connection: s.connection,
      notice: s.notice,
      username: s.profile?.username ?? null,
      elo: s.profile?.elo ?? null,
    })),
  );

  useEffect(() => {
    void client.boot();
  }, []);

  let screen;
  if (status === 'booting') {
    screen = (
      <main id="main" className="centered" tabIndex={-1}>
        <p role="status" className="loading">
          <span className="spinner" aria-hidden="true" />
          {t('app.loading')}
        </p>
      </main>
    );
  } else if (status === 'offline') {
    screen = (
      <main id="main" className="centered" tabIndex={-1}>
        <p role="alert">{t('app.serverDown')}</p>
        <button className="button" type="button" onClick={() => void client.boot()}>
          {t('app.retry')}
        </button>
      </main>
    );
  } else if (status === 'anonymous') {
    screen = <AuthScreen />;
  } else if (inMatch) {
    screen = <MatchScreen />;
  } else {
    screen = <Lobby />;
  }

  return (
    <>
      <a className="skip-link" href="#main">
        {t('app.skipToContent')}
      </a>
      <header className={`app-header${inMatch ? ' compact' : ''}`}>
        <div className="brand">
          <Logo />
          <h1 className="logo">{t('app.name')}</h1>
          <p className="tagline">{t('app.tagline')}</p>
        </div>
        {username ? (
          <p className="user-chip">
            <span className="shape mine" aria-hidden="true" />
            <span className="user-name">{username}</span>
            {elo !== null ? <span className="user-elo">{t('app.elo', { elo })}</span> : null}
          </p>
        ) : null}
      </header>
      {status === 'ready' && connection === 'reconnecting' ? (
        <p className="banner warning" role="status">
          {t('connection.reconnecting')}
        </p>
      ) : null}
      {notice ? (
        <div
          className={`banner ${notice.tone === 'error' ? 'error' : 'info'}`}
          role={notice.tone === 'error' ? 'alert' : 'status'}
        >
          <p>{notice.text}</p>
          <button
            className="link-button"
            type="button"
            onClick={() => {
              client.dismissNotice();
            }}
          >
            {t('common.close')}
          </button>
        </div>
      ) : null}
      {screen}
      <footer className={`app-footer${inMatch ? ' compact' : ''}`}>
        <p>{t('app.footer')}</p>
        <nav className="legal-links" aria-label={t('app.legal.nav')}>
          <a href="/mentions-legales.html">{t('app.legal.notice')}</a>
          <a href="/confidentialite.html">{t('app.legal.privacy')}</a>
        </nav>
        <p className="credits">
          <a href="https://game-icons.net">{t('app.credits.icons')}</a> ({t('app.credits.authors')},{' '}
          <a href="https://creativecommons.org/licenses/by/3.0/deed.fr">
            {t('app.credits.licence')}
          </a>
          ). {t('app.credits.fonts')}
        </p>
      </footer>
    </>
  );
}
