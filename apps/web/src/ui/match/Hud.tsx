import { RULES, otherSide } from '@lineup/engine';
import { useShallow } from 'zustand/react/shallow';
import { useApp } from '../../client/store';
import { secondsLeft } from '../../game/match-state';
import { t } from '../../i18n';
import { useNow } from '../hooks';

/** Tour, score et minuterie (F16), et état de l'adversaire. */
export function Hud() {
  const now = useNow(250);
  const { match, me } = useApp(
    useShallow((s) => ({ match: s.match, me: s.profile?.username ?? '' })),
  );
  if (!match) return null;
  const score = match.view?.score ?? { A: 0, B: 0 };
  const seconds = match.phase === 'planning' ? secondsLeft(match, now) : null;
  const awaySeconds =
    match.opponentAwayUntil !== null
      ? Math.max(0, Math.ceil((match.opponentAwayUntil - now) / 1000))
      : null;

  return (
    <header className="hud">
      <div className="hud-players">
        <p>{t('match.vs', { me, opponent: match.opponent.username, elo: match.opponent.elo })}</p>
        <span className="badge">{t(match.ranked ? 'match.ranked' : 'match.casual')}</span>
      </div>
      <p className="hud-turn">
        {t('match.turn', { turn: Math.max(1, match.turn), max: RULES.maxTurns })}
      </p>
      <p className="hud-score">
        <span className="sr-only">{t('match.score')} : </span>
        <span className="score mine">
          <span className="shape circle" aria-hidden="true" />
          {t('match.you')} {score[match.side]}
        </span>
        <span aria-hidden="true"> – </span>
        <span className="score enemy">
          <span className="shape diamond" aria-hidden="true" />
          {t('match.opponent')} {score[otherSide(match.side)]}
        </span>
      </p>
      <p className={`hud-timer${seconds !== null && seconds <= 5 ? ' low' : ''}`} role="timer">
        {seconds !== null ? t('match.timer', { seconds }) : ' '}
      </p>
      {awaySeconds !== null ? (
        <p className="banner warning" role="status">
          {t('match.opponent.disconnected', { seconds: awaySeconds })}
        </p>
      ) : null}
    </header>
  );
}
