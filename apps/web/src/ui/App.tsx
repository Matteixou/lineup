import { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { client } from '../client/game-client';
import { useApp } from '../client/store';
import { t } from '../i18n';
import { AuthScreen } from './AuthScreen';
import { Lobby } from './Lobby';
import { MatchScreen } from './match/MatchScreen';

export function App() {
  const { status, inMatch, connection, notice, username } = useApp(
    useShallow((s) => ({
      status: s.status,
      inMatch: s.match !== null,
      connection: s.connection,
      notice: s.notice,
      username: s.profile?.username ?? null,
    })),
  );

  useEffect(() => {
    void client.boot();
  }, []);

  let screen;
  if (status === 'booting') {
    screen = (
      <main id="main" className="centered" tabIndex={-1}>
        <p role="status">{t('app.loading')}</p>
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
      <header className="app-header">
        <h1 className="logo">
          <span className="shape circle" aria-hidden="true" />
          {t('app.name')}
          <span className="shape diamond" aria-hidden="true" />
        </h1>
        <p className="tagline">{username ?? t('app.tagline')}</p>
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
      <footer className="app-footer">
        <p>{t('app.footer')}</p>
      </footer>
    </>
  );
}
