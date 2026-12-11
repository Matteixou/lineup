import { RULES, otherSide } from '@lineup/engine';
import { useShallow } from 'zustand/react/shallow';
import { useApp } from '../../client/store';
import { secondsLeft } from '../../game/match-state';
import { t } from '../../i18n';
import { useNow } from '../hooks';

/** Durée habituelle d'un tour (réglage serveur TURN_MS), pour la barre de la minuterie. */
const TURN_SECONDS = 30;

/** Tour, score et minuterie (F16), et état de l'adversaire. */
export function Hud() {
  const now = useNow(250);
  const { match, me } = useApp(
    useShallow((s) => ({ match: s.match, me: s.profile?.username ?? '' })),
  );
  if (!match) return null;
  const score = match.view?.score ?? { A: 0, B: 0 };
  const mine = score[match.side];
  const theirs = score[otherSide(match.side)];
  const seconds = match.phase === 'planning' ? secondsLeft(match, now) : null;
  const turn = Math.max(1, match.turn);
  const awaySeconds =
    match.opponentAwayUntil !== null
      ? Math.max(0, Math.ceil((match.opponentAwayUntil - now) / 1000))
      : null;
  const timerTone =
    seconds === null ? ' idle' : seconds <= 5 ? ' low' : seconds <= 10 ? ' warn' : '';

  return (
    <header className="hud">
      <div className="hud-players">
        <p className="players">
          <span className="player mine">
            <span className="shape mine" aria-hidden="true" />
            <span className="player-name">{me}</span>
          </span>
          <span className="versus">{t('match.versus')}</span>
          <span className="player enemy">
            <span className="shape enemy" aria-hidden="true" />
            <span className="player-name">{match.opponent.username}</span>
            <span className="player-elo">({match.opponent.elo})</span>
          </span>
        </p>
        <span className={`badge${match.ranked ? ' ranked' : ''}`}>
          {t(match.ranked ? 'match.ranked' : 'match.casual')}
        </span>
      </div>

      <div className="hud-score">
        <span className="sr-only">{t('match.score')} : </span>
        <span className="score mine">
          <span className="score-head">
            <span className="shape mine" aria-hidden="true" />
            {t('match.you')} <strong>{mine}</strong>
          </span>
          <progress max={RULES.pointsToWin} value={mine} aria-hidden="true" />
        </span>
        <span className="score enemy">
          <span className="score-head">
            <span className="shape enemy" aria-hidden="true" />
            {t('match.opponent')} <strong>{theirs}</strong>
          </span>
          <progress max={RULES.pointsToWin} value={theirs} aria-hidden="true" />
        </span>
      </div>

      <div className="hud-turn-block">
        <p className="hud-turn">{t('match.turn', { turn, max: RULES.maxTurns })}</p>
        <progress max={RULES.maxTurns} value={turn} aria-hidden="true" />
      </div>

      <div className={`hud-timer${timerTone}`} role="timer">
        <span className="hud-label">{t('match.timer.label')}</span>
        <span className="hud-value">
          {seconds !== null ? t('match.timer.short', { seconds }) : '—'}
        </span>
        <progress
          max={Math.max(TURN_SECONDS, seconds ?? 0)}
          value={seconds ?? 0}
          aria-hidden="true"
        />
      </div>

      {awaySeconds !== null ? (
        <p className="banner warning hud-banner" role="status">
          {t('match.opponent.disconnected', { seconds: awaySeconds })}
        </p>
      ) : null}
    </header>
  );
}
