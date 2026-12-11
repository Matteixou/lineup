import { otherSide } from '@lineup/engine';
import type { MatchState } from '../../game/match-state';
import { signed, t } from '../../i18n';
import { Dialog } from '../Dialog';
import { Icon } from '../icons';

/** Écran de fin : résultat, raison, score et variation d'ELO. */
export function EndDialog({ match, onBack }: { match: MatchState; onBack: () => void }) {
  const end = match.end;
  // Le résultat attend la fin de l'animation du dernier tour.
  const open = end !== null && match.animation === null;
  let title = '';
  let tone = 'neutral';
  if (end) {
    if (end.reason === 'aborted') title = t('end.aborted');
    else if (end.winner === null) title = t('end.draw');
    else {
      const won = end.winner === match.side;
      title = t(won ? 'end.victory' : 'end.defeat');
      tone = won ? 'victory' : 'defeat';
    }
  }
  const ranked = match.ranked && end?.reason !== 'aborted';
  const delta = end?.eloDelta ?? 0;
  return (
    <Dialog
      open={open}
      onClose={onBack}
      labelledBy="end-title"
      describedBy="end-reason"
      dismissible={false}
    >
      {end ? (
        <div className={`end ${tone}`}>
          <span className="end-emblem" aria-hidden="true">
            <Icon name={tone === 'defeat' ? 'flag' : 'trophy'} />
          </span>
          <p className="eyebrow">{t('end.eyebrow')}</p>
          <h2 id="end-title">{title}</h2>
          <p id="end-reason" className="muted">
            {t(`end.reason.${end.reason}`)}
          </p>
          <div className="end-score" aria-hidden="true">
            <span className="mine">
              <span className="shape mine" />
              {end.score[match.side]}
            </span>
            <span className="end-dash">–</span>
            <span className="enemy">
              {end.score[otherSide(match.side)]}
              <span className="shape enemy" />
            </span>
          </div>
          <p className="end-score-text">
            {t('end.score', {
              mine: end.score[match.side],
              theirs: end.score[otherSide(match.side)],
            })}
          </p>
          <p className={`end-elo${ranked ? (delta >= 0 ? ' up' : ' down') : ''}`}>
            {ranked ? t('end.elo', { delta: signed(delta) }) : t('end.elo.unranked')}
          </p>
          <div className="dialog-actions">
            <button className="button primary block" type="button" onClick={onBack} autoFocus>
              {t('end.back')}
            </button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
