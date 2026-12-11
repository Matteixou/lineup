import type { AbilityKind, UnitClass } from './types';

/**
 * Réglages du jeu. Premiers réglages du cahier des charges, à rééquilibrer après les tests de jeu.
 * Toute modification qui change l'issue d'une partie doit incrémenter RULES_VERSION,
 * sinon les anciens replays ne retomberaient plus sur le même state_hash.
 */
export const RULES_VERSION = 1;

export interface UnitStats {
  maxHp: number;
  move: number;
  range: number;
  damage: number;
  ability: AbilityKind;
  cooldown: number;
}

export const UNIT_STATS: Readonly<Record<UnitClass, Readonly<UnitStats>>> = {
  assault: { maxHp: 100, move: 3, range: 4, damage: 35, ability: 'sprint', cooldown: 3 },
  scout: { maxHp: 80, move: 4, range: 3, damage: 25, ability: 'reveal', cooldown: 4 },
  sentinel: { maxHp: 120, move: 2, range: 6, damage: 40, ability: 'smoke', cooldown: 4 },
};

export const RULES = {
  visionRange: 5,
  coverReductionPct: 50,
  pointsToWin: 10,
  maxTurns: 30,
  sprintBonus: 2,
  revealRange: 7,
  /** Rayon de la zone révélée : 1 → zone 3×3. */
  revealRadius: 1,
  revealDuration: 1,
  smokeRange: 5,
  /** Côté de la zone enfumée : 2 → zone 2×2. */
  smokeSize: 2,
  smokeDuration: 2,
} as const;
