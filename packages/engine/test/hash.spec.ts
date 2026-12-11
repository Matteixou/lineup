import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalJson, createInitialState, sha256Hex, stateHash } from '../src';
import { carrefour } from './helpers';

describe('sha256Hex', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    [
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    ],
  ])('vecteur de test NIST %#', (input, expected) => {
    expect(sha256Hex(input)).toBe(expected);
  });

  it('donne le même résultat que node:crypto, y compris en UTF-8 et sur plusieurs blocs', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 300 }), (s) => {
        expect(sha256Hex(s)).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
      }),
      { numRuns: 2000 },
    );
  });
});

describe('canonicalJson', () => {
  it('trie les clés : l’ordre d’écriture ne change pas le résultat', () => {
    expect(canonicalJson({ b: 1, a: [true, null, 'x'], c: { z: 0, y: -0 } })).toBe(
      '{"a":[true,null,"x"],"b":1,"c":{"y":0,"z":0}}',
    );
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it('ignore les propriétés undefined comme JSON.stringify', () => {
    expect(canonicalJson({ a: undefined, b: [undefined] })).toBe('{"b":[null]}');
  });

  it.each([NaN, Infinity, 10n, () => 1, undefined, Symbol('s')])('refuse %s', (value) => {
    expect(() => canonicalJson(value)).toThrow(TypeError);
  });
});

describe('stateHash', () => {
  it('est stable et sensible au moindre changement', () => {
    const state = createInitialState({ map: carrefour, seed: 42n });
    const reordered = Object.fromEntries(Object.entries(state).reverse()) as typeof state;
    expect(stateHash(state)).toMatch(/^[0-9a-f]{64}$/);
    expect(stateHash(createInitialState({ map: carrefour, seed: 42n }))).toBe(stateHash(state));
    const units = state.units.map((u, i) => (i === 0 ? { ...u, hp: u.hp - 1 } : u));
    expect(stateHash({ ...state, units })).not.toBe(stateHash(state));
    expect(stateHash(createInitialState({ map: carrefour, seed: 43n }))).not.toBe(stateHash(state));
    expect(Object.keys(reordered)).not.toEqual(Object.keys(state));
    expect(stateHash(reordered)).toBe(stateHash(state));
  });
});
