import {
  UNIT_CLASSES,
  UNIT_STATS,
  type AbilityKind,
  type Cell,
  type GameMap,
  type Side,
  type Unit,
  type UnitClass,
} from '@lineup/engine';
import { t, type MessageKey } from '../i18n';

/** Classe d'une unité d'après son identifiant (`A-assault`, `B-scout`…), fixé par le moteur. */
export function unitClassOf(unitId: string): UnitClass | null {
  const cls = unitId.slice(unitId.indexOf('-') + 1);
  return (UNIT_CLASSES as readonly string[]).includes(cls) ? (cls as UnitClass) : null;
}

export function unitSideOf(unitId: string): Side | null {
  const side = unitId.slice(0, unitId.indexOf('-'));
  return side === 'A' || side === 'B' ? side : null;
}

/** « Votre Assaut », « Sentinelle ennemie »… */
export function unitLabel(unitId: string | null, mySide: Side): string {
  const cls = unitId ? unitClassOf(unitId) : null;
  if (!unitId || !cls) return t('unit.enemy.unknown');
  return t(`unit.${unitSideOf(unitId) === mySide ? 'mine' : 'enemy'}.${cls}` as MessageKey);
}

export const className = (cls: UnitClass): string => t(`unit.${cls}` as MessageKey);
export const classLetter = (cls: UnitClass): string => t(`unit.letter.${cls}` as MessageKey);
export const abilityName = (ability: AbilityKind): string =>
  t(`unit.ability.${ability}` as MessageKey);

/** Tours restants avant que la capacité soit de nouveau disponible (0 : prête). */
export const cooldownLeft = (unit: Unit, turn: number): number =>
  Math.max(0, unit.abilityReadyTurn - turn);

export const statsOf = (unit: Unit) => UNIT_STATS[unit.cls];

/**
 * Chaque joueur voit sa base en bas de l'écran : la carte est symétrique par rotation de 180°,
 * donc le camp B voit le plateau tourné. Les coordonnées affichées suivent l'écran du joueur.
 */
export function toScreen(map: GameMap, side: Side, cell: Cell): Cell {
  return side === 'A' ? cell : [map.width - 1 - cell[0], map.height - 1 - cell[1]];
}

/** La rotation de 180° est sa propre inverse. */
export const fromScreen = toScreen;

/** Coordonnées lisibles d'une case, dans le repère de l'écran du joueur, à partir de 1. */
export function displayCell(map: GameMap, side: Side, cell: Cell): { x: number; y: number } {
  const [x, y] = toScreen(map, side, cell);
  return { x: x + 1, y: y + 1 };
}
