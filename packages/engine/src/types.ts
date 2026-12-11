/**
 * Types du moteur. Ce sont des types TypeScript simples, sans dépendance :
 * `@lineup/protocol` construit ses schémas Zod à partir d'eux (et non l'inverse),
 * ce qui garde le moteur tout en bas du graphe de dépendances.
 */

export type Side = 'A' | 'B';
export const SIDES: readonly Side[] = ['A', 'B'];
export const otherSide = (side: Side): Side => (side === 'A' ? 'B' : 'A');

/** Une case : `[x, y]`, x = colonne (0 à gauche), y = ligne (0 en haut). */
export type Cell = readonly [x: number, y: number];

export type UnitClass = 'assault' | 'scout' | 'sentinel';
export const UNIT_CLASSES: readonly UnitClass[] = ['assault', 'scout', 'sentinel'];

export type AbilityKind = 'sprint' | 'reveal' | 'smoke';
export type UnitId = string;

export interface Unit {
  id: UnitId;
  side: Side;
  cls: UnitClass;
  pos: Cell;
  hp: number;
  /** Premier tour où la capacité peut de nouveau être utilisée. */
  abilityReadyTurn: number;
}

export type Order =
  | { type: 'move'; unitId: UnitId; path: readonly Cell[] }
  | { type: 'shoot'; unitId: UnitId; target: Cell }
  | { type: 'ability'; unitId: UnitId; target?: Cell | undefined }
  | { type: 'hold'; unitId: UnitId };

/** Ordres d'un tour, rangés par camp. Un camp absent ou vide tient toutes ses positions. */
export type TurnOrders = Partial<Record<Side, readonly Order[]>>;

export type RejectReason =
  | 'malformed'
  | 'unknown_unit'
  | 'not_owner'
  | 'duplicate'
  | 'invalid_path'
  | 'path_too_long'
  | 'out_of_range'
  | 'no_line_of_sight'
  | 'invalid_target'
  | 'cooldown'
  | 'unreachable';

export interface RejectedOrder {
  side: Side;
  order: unknown;
  reason: RejectReason;
}

export interface Effect {
  kind: 'smoke' | 'reveal';
  side: Side;
  unitId: UnitId;
  cells: Cell[];
  /** Dernier tour dont la résolution est couverte : l'effet est retiré à la fin de ce tour. */
  lastTurn: number;
}

export type EndReason = 'elimination' | 'objectives' | 'turn_limit' | 'forfeit' | 'draw';

export type MatchResult =
  | { status: 'in_progress' }
  | { status: 'finished'; reason: 'draw' }
  | { status: 'finished'; reason: Exclude<EndReason, 'draw'>; winner: Side };

export type Score = Record<Side, number>;

export type TileChar = '.' | '#' | '+';

export interface ObjectiveZone {
  id: string;
  cells: Cell[];
}

export interface GameMap {
  id: string;
  version: number;
  name: string;
  width: number;
  height: number;
  /** Une chaîne par ligne : `.` sol, `#` mur, `+` couverture basse. */
  tiles: string[];
  objectives: ObjectiveZone[];
  spawns: Record<Side, Record<UnitClass, Cell>>;
}

export interface GameState {
  rulesVersion: number;
  map: GameMap;
  /** Tour en cours de planification (commence à 1). */
  turn: number;
  /** État du PRNG à graine. */
  rng: number;
  /** Unités vivantes, triées par identifiant. */
  units: Unit[];
  effects: Effect[];
  score: Score;
  result: MatchResult;
}

export type TurnEvent =
  | {
      type: 'ability';
      ability: AbilityKind;
      side: Side;
      /** `null` quand le lanceur n'est pas visible par le destinataire. */
      unitId: UnitId | null;
      from: Cell | null;
      target: Cell;
      cells: Cell[];
    }
  | {
      type: 'moved';
      side: Side;
      unitId: UnitId;
      /** `null` quand le début du trajet était dans le brouillard. */
      from: Cell | null;
      to: Cell;
      path: Cell[];
    }
  | {
      type: 'blocked';
      side: Side;
      unitId: UnitId;
      action: 'move' | 'shoot';
      at: Cell;
      /** `null` quand la case visée n'est pas visible par le destinataire. */
      target: Cell | null;
    }
  | {
      type: 'shot';
      side: Side;
      unitId: UnitId;
      from: Cell;
      target: Cell;
      /** Absent quand la case cible n'est pas visible par le destinataire. */
      hit?: boolean;
    }
  | {
      type: 'damaged';
      side: Side;
      unitId: UnitId;
      at: Cell;
      amount: number;
      hp: number;
      covered: boolean;
    }
  | { type: 'killed'; side: Side; unitId: UnitId; at: Cell | null }
  | { type: 'captured'; zone: string; side: Side };

export interface TurnOutcome {
  state: GameState;
  /** Liste complète, à ne jamais envoyer telle quelle : passer par `eventsFor`. */
  events: TurnEvent[];
  rejected: RejectedOrder[];
}

export interface ViewEffect {
  kind: 'smoke' | 'reveal';
  side: Side;
  cells: Cell[];
  lastTurn: number;
}

export interface ObjectiveState {
  id: string;
  cells: Cell[];
  controlledBy: Side | null;
}

/** La vue envoyée à un joueur : jamais l'état complet. */
export interface PlayerView {
  side: Side;
  turn: number;
  myUnits: Unit[];
  /** Uniquement les unités ennemies sur une case visible. */
  visibleEnemies: Unit[];
  visibleCells: Cell[];
  effects: ViewEffect[];
  objectives: ObjectiveState[];
  score: Score;
  result: MatchResult;
}
