import { describe, expect, it } from 'vitest';
import { signed, t } from '../src/i18n';
import { fr } from '../src/i18n/fr';

describe('i18n (NF12)', () => {
  it('remplace les paramètres et laisse visibles ceux qui manquent', () => {
    expect(t('match.turn', { turn: 3, max: 30 })).toBe('Tour 3 / 30');
    expect(t('match.turn', { turn: 3 })).toBe('Tour 3 / {max}');
  });

  it('écrit les variations avec un vrai signe moins', () => {
    expect(signed(16)).toBe('+16');
    expect(signed(-16)).toBe('−16');
    expect(signed(0)).toBe('0');
  });

  it('n’a aucun texte vide ni accolade mal fermée', () => {
    for (const [key, text] of Object.entries(fr)) {
      expect(text.trim(), key).not.toBe('');
      expect(text.replace(/\{\w+\}/g, ''), key).not.toMatch(/[{}]/);
    }
  });
});
