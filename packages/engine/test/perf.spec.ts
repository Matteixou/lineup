import { describe, expect, it } from 'vitest';
import {
  createInitialState,
  resolveTurnWithEvents,
  viewFor,
  eventsFor,
  type TurnOrders,
} from '../src';
import { TestRng, botTurn } from './bot';
import { carrefour } from './helpers';

// NF01 : résolution d'un tour côté serveur < 50 ms. On mesure le pire cas observé, avec le calcul
// des deux vues et des deux flux d'événements filtrés que le serveur fait à chaque tour.
describe('NF01 : performance de la résolution', () => {
  it('résout un tour complet (résolution + vues + événements filtrés) en moins de 50 ms', () => {
    const profile = {
      illegalRate: 0.1,
      aggression: 0.6,
      zoneFocus: 0.5,
      abilityRate: 0.2,
      passivity: 0.1,
    };
    let worst = 0;
    let total = 0;
    let turns = 0;
    for (let game = 1; game <= 100; game++) {
      const rng = new TestRng(game);
      let state = createInitialState({ map: carrefour, seed: BigInt(game) });
      while (state.result.status === 'in_progress') {
        const orders = {
          A: botTurn(state, 'A', rng, profile).orders,
          B: botTurn(state, 'B', rng, profile).orders,
        } as TurnOrders;
        const start = performance.now();
        const outcome = resolveTurnWithEvents(state, orders);
        for (const side of ['A', 'B'] as const) {
          viewFor(outcome.state, side);
          eventsFor(outcome.events, outcome.state, side);
        }
        const elapsed = performance.now() - start;
        worst = Math.max(worst, elapsed);
        total += elapsed;
        turns++;
        state = outcome.state;
      }
    }
    console.log(
      `[NF01] ${turns} tours : moyenne ${((total / turns) * 1000).toFixed(0)} µs, pire ${worst.toFixed(2)} ms`,
    );
    expect(worst).toBeLessThan(50);
  });
});
