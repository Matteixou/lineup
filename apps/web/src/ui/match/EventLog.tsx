import { describeEvent } from '../../game/timeline';
import type { MatchState } from '../../game/match-state';
import { unitLabel } from '../../game/units';
import { t } from '../../i18n';

/** Journal des tours, du plus récent au plus ancien. Annoncé poliment aux lecteurs d'écran. */
export function EventLog({ match }: { match: MatchState }) {
  // Le tour en cours d'animation n'est pas encore affiché : pas de résultat avant de le voir.
  const shown = match.log.filter((entry) => !match.animation || entry.turn < match.animation.turn);
  return (
    <section className="panel event-log" aria-labelledby="log-title">
      <h2 id="log-title" className="panel-title">
        {t('match.log')}
      </h2>
      {shown.length === 0 ? <p className="muted log-empty">{t('match.log.empty')}</p> : null}
      {/* Liste à défilement : focalisable pour la parcourir au clavier (WCAG 2.1.1). */}
      <ol
        className="log-turns"
        aria-live="polite"
        aria-relevant="additions"
        aria-labelledby="log-title"
        tabIndex={0}
      >
        {[...shown].reverse().map((entry) => (
          <li key={entry.turn}>
            <h3>{t('match.log.turn', { turn: entry.turn })}</h3>
            <ul>
              {entry.events.length === 0 && entry.rejected.length === 0 ? (
                <li className="log-none">{t('event.none')}</li>
              ) : null}
              {entry.events.map((e, i) => (
                <li key={i} className={`log-${e.type} ${e.side === match.side ? 'mine' : 'enemy'}`}>
                  {describeEvent(match.map, match.side, e)}
                </li>
              ))}
              {entry.rejected.map((r, i) => (
                <li key={`r${i}`} className="rejected">
                  {t('match.rejected', {
                    unit: unitLabel(unitIdOf(r.order), match.side),
                    reason: t(`reject.${r.reason}`),
                  })}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  );
}

function unitIdOf(order: unknown): string | null {
  if (typeof order !== 'object' || order === null) return null;
  const id = (order as { unitId?: unknown }).unitId;
  return typeof id === 'string' ? id : null;
}
