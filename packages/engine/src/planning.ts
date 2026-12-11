import { RULES_VERSION } from './config';
import { compareCells, copyCell } from './grid';
import type { GameMap, GameState, PlayerView, Unit } from './types';

const copyUnit = (u: Unit): Unit => ({ ...u, pos: copyCell(u.pos) });

/**
 * État reconstruit à partir de la vue d'un joueur, pour l'aperçu des ordres dans le navigateur.
 *
 * Ce n'est pas l'état de la partie : les ennemis cachés et les révélations adverses y manquent, et
 * l'état du PRNG est fictif. Mais `validateOrder` n'y lit que la carte, le numéro du tour, les
 * unités du joueur et les fumigènes, qui sont publics. Pour un ordre donné à l'une de ses unités,
 * il rend donc exactement le verdict que rendra le serveur (vérifié par les tests par propriétés).
 * Le client n'a ainsi aucune règle à recoder.
 */
export function planningState(map: GameMap, view: PlayerView): GameState {
  const units = [...view.myUnits, ...view.visibleEnemies]
    .map(copyUnit)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    rulesVersion: RULES_VERSION,
    map,
    turn: view.turn,
    rng: 0,
    units,
    effects: view.effects.map((e) => ({
      kind: e.kind,
      side: e.side,
      unitId: '',
      cells: e.cells.map(copyCell).sort(compareCells),
      lastTurn: e.lastTurn,
    })),
    score: { ...view.score },
    result: { ...view.result },
  };
}
