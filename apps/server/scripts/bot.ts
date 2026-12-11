/**
 * Bot simple pour les clients scripts : il ne voit que sa vue filtrée (comme un vrai joueur).
 * Chaque unité tire sur l'ennemi visible le plus faible à portée, sinon marche vers une zone
 * d'objectif. Les trajets viennent du moteur, à partir de la carte seule.
 */
import {
  UNIT_STATS,
  canShootAt,
  cellKey,
  findPath,
  manhattan,
  sameCell,
  type Cell,
  type GameMap,
  type Order,
  type PlayerView,
} from '@lineup/engine';

export function planOrders(view: PlayerView, map: GameMap): Order[] {
  const key = (c: Cell): number => cellKey(map.width, c);
  const smoke = new Set(
    view.effects.filter((e) => e.kind === 'smoke').flatMap((e) => e.cells.map(key)),
  );
  const zones = [...map.objectives].sort((a, b) => a.id.localeCompare(b.id));
  const units = [...view.myUnits].sort((a, b) => a.id.localeCompare(b.id));
  // Cases occupées en fin de tour par nos unités : celles qui restent, puis les destinations.
  const reserved = new Set<number>();
  const orders: Order[] = [];
  const moves: { unitId: string; from: Cell; goalCells: Cell[]; move: number }[] = [];

  units.forEach((unit, index) => {
    const stats = UNIT_STATS[unit.cls];
    const target = view.visibleEnemies
      .filter((e) => manhattan(unit.pos, e.pos) <= stats.range)
      .filter((e) => canShootAt(map, smoke, unit.pos, e.pos))
      .sort((a, b) => a.hp - b.hp || a.id.localeCompare(b.id))[0];
    if (target) {
      orders.push({ type: 'shoot', unitId: unit.id, target: target.pos });
      reserved.add(key(unit.pos));
      return;
    }
    const zone = zones[index % zones.length];
    const goalCells = zone ? zone.cells : [];
    if (goalCells.some((c) => sameCell(c, unit.pos))) {
      orders.push({ type: 'hold', unitId: unit.id });
      reserved.add(key(unit.pos));
      return;
    }
    moves.push({ unitId: unit.id, from: unit.pos, goalCells, move: stats.move });
  });

  for (const { unitId, from, goalCells, move } of moves) {
    const paths = goalCells
      .filter((c) => !reserved.has(key(c)))
      .map((c) => findPath(map, from, c, map.width * map.height))
      .filter((p): p is Cell[] => p !== null && p.length > 0)
      .sort((a, b) => a.length - b.length);
    const path = paths[0]?.slice(0, move) ?? [];
    while (path.length > 0 && reserved.has(key(path[path.length - 1] as Cell))) path.pop();
    const last = path[path.length - 1];
    if (!last) {
      orders.push({ type: 'hold', unitId });
      reserved.add(key(from));
      continue;
    }
    orders.push({ type: 'move', unitId, path });
    reserved.add(key(last));
  }
  return orders;
}
