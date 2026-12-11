import { UNIT_CLASSES, UNIT_STATS } from '@lineup/engine';
import { useId, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { client } from '../client/game-client';
import { useApp } from '../client/store';
import { abilityName, className } from '../game/units';
import { t } from '../i18n';
import { loadBoard } from './board-loader';
import { Dialog } from './Dialog';
import { apiErrorText } from './errors';
import { Icon, UnitToken, type IconName } from './icons';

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

  const { played, wins, losses, draws } = profile.stats;

  return (
    <main id="main" className="lobby" tabIndex={-1}>
      <section className="panel play-panel" aria-labelledby={`${id}-play`}>
        <p className="eyebrow">{t('lobby.eyebrow')}</p>
        <h2 id={`${id}-play`} className="lobby-title">
          {t('lobby.hello', { name: profile.username })}
        </h2>
        {queue ? (
          <QueuePanel ranked={queue.ranked} />
        ) : (
          <div className="mode-cards">
            <ModeCard
              icon="ranked"
              primary
              title={t('lobby.ranked')}
              text={t('lobby.ranked.hint')}
              onClick={() => {
                join(true);
              }}
            />
            <ModeCard
              icon="casual"
              title={t('lobby.casual')}
              text={t('lobby.casual.hint')}
              onClick={() => {
                join(false);
              }}
            />
          </div>
        )}
        <ul className="classes" aria-label={t('lobby.units.title')}>
          {UNIT_CLASSES.map((cls) => {
            const stats = UNIT_STATS[cls];
            return (
              <li key={cls}>
                <UnitToken cls={cls} />
                <span>
                  <strong>{className(cls)}</strong>
                  {t('lobby.unit.stats', {
                    hp: stats.maxHp,
                    move: stats.move,
                    range: stats.range,
                    ability: abilityName(stats.ability),
                  })}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <div className="lobby-side">
        <section className="panel" aria-labelledby={`${id}-stats`}>
          <h2 id={`${id}-stats`} className="panel-title">
            {t('account.title')}
          </h2>
          <dl className="stats">
            <div className="stat-elo">
              <dt>{t('lobby.elo')}</dt>
              <dd>{profile.elo}</dd>
            </div>
            <div>
              <dt>{t('lobby.played')}</dt>
              <dd>{played}</dd>
            </div>
            <div className="stat-win">
              <dt>{t('lobby.wins')}</dt>
              <dd>{wins}</dd>
            </div>
            <div className="stat-loss">
              <dt>{t('lobby.losses')}</dt>
              <dd>{losses}</dd>
            </div>
            <div>
              <dt>{t('lobby.draws')}</dt>
              <dd>{draws}</dd>
            </div>
          </dl>
          {played > 0 ? (
            <p className="record">
              <progress max={played} value={wins} aria-hidden="true" />
              <span>{t('lobby.winrate', { rate: Math.round((wins / played) * 100) })}</span>
            </p>
          ) : null}
          <AccountActions username={profile.username} />
        </section>

        <section className="panel" aria-labelledby={`${id}-rules`}>
          <h2 id={`${id}-rules`} className="panel-title">
            {t('lobby.rules.title')}
          </h2>
          <ol className="rules">
            <li>{t('lobby.rules.1')}</li>
            <li>{t('lobby.rules.2')}</li>
            <li>{t('lobby.rules.3')}</li>
          </ol>
          <p className="tip">{t('auth.twoPlayers')}</p>
        </section>
      </div>
    </main>
  );
}

function ModeCard({
  icon,
  title,
  text,
  primary = false,
  onClick,
}: {
  icon: IconName;
  title: string;
  text: string;
  primary?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className={`mode-card${primary ? ' primary' : ''}`} onClick={onClick}>
      <span className="mode-card-icon">
        <Icon name={icon} />
      </span>
      <span className="mode-card-body">
        <span className="mode-card-title">{title}</span>
        <span className="mode-card-text">{text}</span>
      </span>
      <Icon name="arrow" className="mode-card-arrow" />
    </button>
  );
}

function QueuePanel({ ranked }: { ranked: boolean }) {
  const status = useApp((s) => s.queue?.status ?? null);
  return (
    <div className="queue">
      <div className="radar" aria-hidden="true">
        <span className="radar-sweep" />
        <span className="radar-blip mine" />
        <span className="radar-blip enemy" />
      </div>
      <div className="queue-body">
        <p className="queue-title" role="status">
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
      <button className="button small" type="button" onClick={() => void client.logout()}>
        <Icon name="logout" />
        {t('account.logout')}
      </button>
      <button
        className="button small ghost-danger"
        type="button"
        onClick={() => {
          setTyped('');
          setError(null);
          setOpen(true);
        }}
      >
        <Icon name="trash" />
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
