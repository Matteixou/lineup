import { sameCell, type Cell, type Order, type Unit } from '@lineup/engine';
import type { MatchState } from '../../game/match-state';
import { abilityName, displayCell, statsOf, unitLabel } from '../../game/units';
import { t } from '../../i18n';

/** Texte d'un ordre, dans le repère de l'écran du joueur. */
export function orderText(
  match: Pick<MatchState, 'map' | 'side'>,
  unit: Unit,
  order: Order | undefined,
): string {
  if (!order || order.type === 'hold') return t('order.none');
  const at = (cell: Cell) => displayCell(match.map, match.side, cell);
  switch (order.type) {
    case 'move': {
      const end = order.path[order.path.length - 1];
      return end ? t('order.move', at(end)) : t('order.none');
    }
    case 'shoot':
      return t('order.shoot', at(order.target));
    case 'ability': {
      const ability = statsOf(unit).ability;
      if (!order.target) return abilityName(ability);
      return t(`order.ability.${ability}`, at(order.target));
    }
  }
}

/** Description d'une case pour les lecteurs d'écran : coordonnées, terrain, occupant. */
export function describeCell(match: MatchState, cell: Cell): string {
  const { map, side, view } = match;
  const parts = [t('match.cursor', displayCell(map, side, cell))];
  const tile = map.tiles[cell[1]]?.[cell[0]];
  if (tile === '#') parts.push(t('match.cell.wall'));
  if (tile === '+') parts.push(t('match.cell.cover'));
  const zone = view?.objectives.find((o) => o.cells.some((c) => sameCell(c, cell)));
  if (zone) parts.push(t('match.cell.objective', { zone: zone.id }));
  if (view) {
    const unit = [...view.myUnits, ...view.visibleEnemies].find((u) => sameCell(u.pos, cell));
    if (unit) parts.push(unitLabel(unit.id, side));
    else if (!view.visibleCells.some((c) => sameCell(c, cell))) parts.push(t('match.cell.fog'));
  }
  return parts.join(', ');
}
