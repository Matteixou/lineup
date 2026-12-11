import { describe, expect, it } from 'vitest';
import { eloDelta, expectedScore } from '../../src/domain/elo';

describe('ELO (K = 32)', () => {
  it('donne ± 16 entre deux joueurs de même niveau, 0 en cas de nul', () => {
    expect(eloDelta(1000, 1000, 1)).toBe(16);
    expect(eloDelta(1000, 1000, 0)).toBe(-16);
    expect(Object.is(eloDelta(1000, 1000, 0.5), 0)).toBe(true);
  });

  it('récompense peu la victoire du favori, beaucoup celle de l’outsider', () => {
    expect(expectedScore(1200, 1000)).toBeCloseTo(0.76, 2);
    expect(eloDelta(1200, 1000, 1)).toBe(8);
    expect(eloDelta(1000, 1200, 1)).toBe(24);
  });

  it('borne la variation par K', () => {
    for (let gap = -800; gap <= 800; gap += 50) {
      for (const score of [0, 0.5, 1] as const) {
        expect(Math.abs(eloDelta(1000 + gap, 1000, score))).toBeLessThanOrEqual(32);
      }
    }
  });
});
