/** Classement ELO (règles de gestion, section 3) : départ à 1000, facteur K = 32. */
export const ELO_START = 1000;
export const ELO_K = 32;

/** Score attendu du joueur A contre B, entre 0 et 1. */
export function expectedScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + 10 ** ((ratingB - ratingA) / 400));
}

/**
 * Variation d'ELO de A pour un résultat `scoreA` (1 victoire, 0,5 nul, 0 défaite).
 * B reçoit l'opposé : la somme des ELO est conservée, arrondi compris.
 */
export function eloDelta(ratingA: number, ratingB: number, scoreA: 0 | 0.5 | 1, k = ELO_K): number {
  const delta = Math.round(k * (scoreA - expectedScore(ratingA, ratingB)));
  return delta === 0 ? 0 : delta; // évite -0
}
