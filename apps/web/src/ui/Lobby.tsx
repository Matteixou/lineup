import { useId, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { client } from '../client/game-client';
import { useApp } from '../client/store';
import { t } from '../i18n';
import { loadBoard } from './board-loader';
import { Dialog } from './Dialog';
import { apiErrorText } from './errors';

/** Accueil : profil, file d'attente (F06, F07) et compte (F03, F04). */
export function Lobby() {
  const { profile, queue } = useApp(useShallow((s) => ({ profile: s.profile, queue: s.queue })));
  const id = useId();
  if (!profile) return null;

  function join(ranked: boolean) {
    // Le plateau (PixiJS) est chargé pendant l'attente, pas au moment où la partie démarre.
    void loadBoard();
    void client.joinQueue(ranked);
  }

  return (
    <main id="main" className="lobby" tabIndex={-1}>
      <section className="panel" aria-labelledby={`${id}-play`}>
        <h2 id={`${id}-play`}>{t('lobby.hello', { name: profile.username })}</h2>
        {queue ? (
          <QueuePanel ranked={queue.ranked} />
        ) : (
          <div className="play-buttons">
            <div>
              <button
                className="button primary"
                type="button"
                onClick={() => {
                  join(true);
                }}
              >
                {t('lobby.ranked')}
              </button>
              <p className="hint">{t('lobby.ranked.hint')}</p>
            </div>
            <div>
              <button
                className="button"
                type="button"
                onClick={() => {
                  join(false);
                }}
              >
                {t('lobby.casual')}
              </button>
              <p className="hint">{t('lobby.casual.hint')}</p>
            </div>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby={`${id}-stats`}>
        <h2 id={`${id}-stats`}>{t('account.title')}</h2>
        <dl className="stats">
          <div>
            <dt>{t('lobby.elo')}</dt>
            <dd>{profile.elo}</dd>
          </div>
          <div>
            <dt>{t('lobby.played')}</dt>
            <dd>{profile.stats.played}</dd>
          </div>
          <div>
            <dt>{t('lobby.wins')}</dt>
            <dd>{profile.stats.wins}</dd>
          </div>
          <div>
            <dt>{t('lobby.losses')}</dt>
            <dd>{profile.stats.losses}</dd>
          </div>
          <div>
            <dt>{t('lobby.draws')}</dt>
            <dd>{profile.stats.draws}</dd>
          </div>
        </dl>
        <AccountActions username={profile.username} />
      </section>

      <section className="panel" aria-labelledby={`${id}-rules`}>
        <h2 id={`${id}-rules`}>{t('lobby.rules.title')}</h2>
        <ol className="rules">
          <li>{t('lobby.rules.1')}</li>
          <li>{t('lobby.rules.2')}</li>
          <li>{t('lobby.rules.3')}</li>
        </ol>
        <p className="tip">{t('auth.twoPlayers')}</p>
      </section>
    </main>
  );
}

function QueuePanel({ ranked }: { ranked: boolean }) {
  const status = useApp((s) => s.queue?.status ?? null);
  return (
    <div className="queue">
      <p className="queue-title" role="status">
        <span className="spinner" aria-hidden="true" />
        {t(ranked ? 'queue.searching.ranked' : 'queue.searching.casual')}
      </p>
      {status ? (
        <p className="muted">
          {t('queue.status', {
            position: status.position,
            seconds: Math.round(status.waitedMs / 1000),
            range: status.eloRange,
          })}
        </p>
      ) : null}
      <button className="button" type="button" onClick={() => void client.leaveQueue()}>
        {t('queue.leave')}
      </button>
    </div>
  );
}

function AccountActions({ username }: { username: string }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const id = useId();

  async function remove() {
    if (typed !== username) {
      setError(t('account.delete.mismatch'));
      return;
    }
    setPending(true);
    try {
      await client.deleteAccount();
    } catch (e) {
      setError(apiErrorText(e));
      setPending(false);
    }
  }

  return (
    <div className="account-actions">
      <button className="button" type="button" onClick={() => void client.logout()}>
        {t('account.logout')}
      </button>
      <button
        className="button danger"
        type="button"
        onClick={() => {
          setTyped('');
          setError(null);
          setOpen(true);
        }}
      >
        {t('account.delete')}
      </button>
      <Dialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        labelledBy={`${id}-title`}
        describedBy={`${id}-body`}
      >
        <form
          method="dialog"
          onSubmit={(e) => {
            e.preventDefault();
            void remove();
          }}
        >
          <h2 id={`${id}-title`}>{t('account.delete.title')}</h2>
          <p id={`${id}-body`}>{t('account.delete.body')}</p>
          <div className="field">
            <label htmlFor={`${id}-confirm`}>{t('account.delete.label')}</label>
            <input
              id={`${id}-confirm`}
              autoComplete="off"
              value={typed}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={(e) => {
                setTyped(e.target.value);
              }}
            />
            {error ? (
              <p className="field-error" id={`${id}-error`}>
                {error}
              </p>
            ) : null}
          </div>
          <div className="dialog-actions">
            <button
              className="button"
              type="button"
              onClick={() => {
                setOpen(false);
              }}
            >
              {t('common.cancel')}
            </button>
            <button className="button danger" type="submit" disabled={pending}>
              {t('account.delete.submit')}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
