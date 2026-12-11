/**
 * PRNG à graine (mulberry32), fonctionnel : on passe l'état, on récupère la valeur et le nouvel état.
 * Aucune règle actuelle n'utilise le hasard ; ce module garantit qu'une future règle aléatoire
 * restera rejouable à l'identique. `Math.random` est interdit dans le moteur.
 */

export interface RandomResult {
  /** Nombre dans [0, 1). */
  value: number;
  state: number;
}

export function nextRandom(state: number): RandomResult {
  const next = (state + 0x6d2b79f5) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { value: ((t ^ (t >>> 14)) >>> 0) / 4294967296, state: next };
}

/** Entier dans [0, max). */
export function nextInt(state: number, max: number): { value: number; state: number } {
  if (!Number.isInteger(max) || max <= 0) throw new RangeError(`nextInt: max invalide (${max})`);
  const r = nextRandom(state);
  return { value: Math.floor(r.value * max), state: r.state };
}

/**
 * Ramène une graine 64 bits (colonne `seed bigint` en base) à un état 32 bits.
 * Accepte un bigint, un entier sûr ou une chaîne décimale.
 */
export function seedToState(seed: bigint | number | string): number {
  let big: bigint;
  if (typeof seed === 'bigint') big = seed;
  else if (typeof seed === 'number') {
    if (!Number.isSafeInteger(seed)) throw new RangeError(`graine invalide : ${seed}`);
    big = BigInt(seed);
  } else {
    if (!/^-?\d+$/.test(seed)) throw new RangeError(`graine invalide : ${seed}`);
    big = BigInt(seed);
  }
  const u = BigInt.asUintN(64, big);
  const lo = Number(u & 0xffffffffn);
  const hi = Number(u >> 32n);
  return (lo ^ Math.imul(hi, 0x9e3779b1)) >>> 0;
}
