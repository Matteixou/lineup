import { describe, expect, it } from 'vitest';
import { nextInt, nextRandom, seedToState } from '../src';

describe('PRNG à graine', () => {
  it('donne la même suite pour le même état, et des valeurs dans [0, 1)', () => {
    const run = (seed: number) => {
      let state = seed;
      return Array.from({ length: 1000 }, () => {
        const r = nextRandom(state);
        state = r.state;
        return r.value;
      });
    };
    const a = run(7);
    expect(run(7)).toEqual(a);
    expect(run(8)).not.toEqual(a);
    expect(a.every((v) => v >= 0 && v < 1)).toBe(true);
    const mean = a.reduce((s, v) => s + v, 0) / a.length;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
  });

  it('nextInt reste dans ses bornes et refuse un maximum invalide', () => {
    let state = 1;
    const seen = new Set<number>();
    for (let i = 0; i < 500; i++) {
      const r = nextInt(state, 6);
      state = r.state;
      seen.add(r.value);
    }
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(() => nextInt(1, 0)).toThrow(RangeError);
    expect(() => nextInt(1, 2.5)).toThrow(RangeError);
  });
});

describe('seedToState', () => {
  it('accepte un bigint, un entier ou une chaîne décimale pour la même graine', () => {
    const big = 9_007_199_254_740_993n;
    expect(seedToState(big)).toBe(seedToState(big.toString()));
    expect(seedToState(12345)).toBe(seedToState(12345n));
    expect(seedToState(-1n)).toBe(seedToState('-1'));
    expect(seedToState(1n)).not.toBe(seedToState(2n));
    expect(seedToState(1n << 40n)).not.toBe(seedToState(0n));
    expect(Number.isInteger(seedToState(big))).toBe(true);
    expect(seedToState(big)).toBeGreaterThanOrEqual(0);
  });

  it.each([1.5, Number.MAX_SAFE_INTEGER + 1, 'abc', '1e3', ''])('refuse %s', (seed) => {
    expect(() => seedToState(seed)).toThrow(RangeError);
  });
});
