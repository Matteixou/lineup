import { otherSide } from '@lineup/engine';
import type { MatchState } from '../../game/match-state';
import { signed, t } from '../../i18n';
import { Dialog } from '../Dialog';

/** Écran de fin : résultat, raison, score et variation d'ELO. */
export function EndDialog({ match, onBack }: { match: MatchState; onBack: () => void }) {
  const end = match.end;
  // Le résultat attend la fin de l'animation du dernier tour.
  const open = end !== null && match.animation === null;
  let title = '';
  if (end) {
    if (end.reason === 'aborted') title = t('end.aborted');
    else if (end.winner === null) title = t('end.draw');
    else title = t(end.winner === match.side ? 'end.victory' : 'end.defeat');
  }
  return (
    <Dialog
      open={open}
      onClose={onBack}
      labelledBy="end-title"
      describedBy="end-reason"
      dismissible={false}
    >
      {end ? (
        <div className="end">
          <h2 id="end-title">{title}</h2>
          <p id="end-reason">{t(`end.reason.${end.reason}`)}</p>
          <p>
            {t('end.score', {
              mine: end.score[match.side],
              theirs: end.score[otherSide(match.side)],
            })}
          </p>
          <p>
            {match.ranked && end.reason !== 'aborted'
              ? t('end.elo', { delta: signed(end.eloDelta) })
              : t('end.elo.unranked')}
          </p>
          <div className="dialog-actions">
            <button className="button primary" type="button" onClick={onBack} autoFocus>
              {t('end.back')}
            </button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
