import { cellKey } from './grid';
import { visibleKeys } from './vision';
import type { Cell, GameState, Side, TurnEvent } from './types';

/**
 * Filtre les événements d'un tour pour un camp, selon sa vision à la fin du tour (`next`).
 * Règle : aucune unité ennemie vivante hors de la vision du camp n'apparaît dans le résultat,
 * ni par son identifiant ni par sa position. Voir docs/regles.md, « Événements et brouillard ».
 */
export function eventsFor(events: readonly TurnEvent[], next: GameState, side: Side): TurnEvent[] {
  const visible = visibleKeys(next, side);
  const vis = (c: Cell): boolean => visible.has(cellKey(next.map.width, c));
  const out: TurnEvent[] = [];

  for (const e of events) {
    const own = e.side === side;
    switch (e.type) {
      case 'captured':
        out.push(e);
        break;

      case 'ability': {
        if (own) out.push(e);
        else if (e.ability === 'smoke') {
          const seen = e.from !== null && vis(e.from);
          out.push({ ...e, unitId: seen ? e.unitId : null, from: seen ? e.from : null });
        } else if (e.ability === 'sprint' && e.from !== null && vis(e.from) && vis(e.target)) {
          out.push(e);
        }
        break;
      }

      case 'moved': {
        if (own) {
          out.push(e);
          break;
        }
        if (!vis(e.to)) break;
        let start = e.path.length;
        for (let cell = e.path[start - 1]; cell && vis(cell); cell = e.path[start - 1]) start--;
        const whole = start === 0 && e.from !== null && vis(e.from);
        out.push({ ...e, from: whole ? e.from : null, path: e.path.slice(start) });
        break;
      }

      case 'blocked':
        if (own) out.push(e);
        else if (vis(e.at)) {
          out.push({
            ...e,
            target: e.action === 'move' && e.target && !vis(e.target) ? null : e.target,
          });
        }
        break;

      case 'shot': {
        if (!own && !vis(e.from)) break;
        const { hit, ...rest } = e;
        out.push(vis(e.target) && hit !== undefined ? { ...rest, hit } : rest);
        break;
      }

      case 'damaged':
        if (own || vis(e.at)) out.push(e);
        break;

      case 'killed':
        // Les morts sont publiques ; leur position seulement si elle est visible.
        out.push(own || (e.at !== null && vis(e.at)) ? e : { ...e, at: null });
        break;
    }
  }
  return out;
}
