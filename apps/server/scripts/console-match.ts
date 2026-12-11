/**
 * Jalon J2 : partie en console. Deux clients scripts s'inscrivent, rejoignent la file classée et
 * jouent une partie complète contre le serveur, par HTTP et Socket.IO, comme le fera le navigateur.
 * Le plateau vu par le premier joueur s'affiche à chaque tour (brouillard de guerre compris).
 *
 *   pnpm console               serveur déjà lancé (LINEUP_URL, par défaut http://localhost:4000)
 *   pnpm console --embedded    démarre PostgreSQL et Redis (Docker) et un serveur dans ce process
 *   pnpm console --quiet       résumé final seulement
 */
import { randomInt } from 'node:crypto';
import { parseArgs } from 'node:util';
import { cellKey, type Cell, type GameMap, type PlayerView, type TurnEvent } from '@lineup/engine';
import type { MatchEnd, MatchFound, TurnResolved } from '@lineup/protocol';
import { createServer } from '../src/app';
import { loadConfig } from '../src/config';
import { planOrders } from './bot';
import { freshCredentials, ScriptClient } from './script-client';
import { startStack } from './stack';

const { values: args } = parseArgs({
  options: {
    embedded: { type: 'boolean', default: false },
    quiet: { type: 'boolean', default: false },
    url: { type: 'string' },
  },
});

const CLASS_LETTER = { assault: 'a', scout: 'e', sentinel: 's' } as const;
const fmt = (c: Cell | null): string => (c ? `(${c[0]},${c[1]})` : '(?)');

/** Plateau vu par un joueur : terrain public, unités et cases visibles seulement. */
export function renderBoard(map: GameMap, view: PlayerView): string {
  const key = (c: Cell): number => cellKey(map.width, c);
  const visible = new Set(view.visibleCells.map(key));
  const smoke = new Set(
    view.effects.filter((e) => e.kind === 'smoke').flatMap((e) => e.cells.map(key)),
  );
  const objective = new Set(map.objectives.flatMap((z) => z.cells.map(key)));
  const units = new Map<number, string>();
  for (const u of view.myUnits) units.set(key(u.pos), CLASS_LETTER[u.cls].toUpperCase());
  for (const u of view.visibleEnemies) units.set(key(u.pos), CLASS_LETTER[u.cls]);

  const header = `    ${Array.from({ length: map.width }, (_, x) => x % 10).join(' ')}`;
  const rows = map.tiles.map((row, y) => {
    const cells = Array.from({ length: row.length }, (_, x) => row.charAt(x)).map((tile, x) => {
      const k = key([x, y]);
      const unit = units.get(k);
      if (unit) return unit;
      if (tile === '#') return '#';
      if (smoke.has(k)) return '%';
      if (tile === '+') return '+';
      if (objective.has(k)) return 'o';
      return visible.has(k) ? '.' : ' ';
    });
    return `${String(y).padStart(2)}  ${cells.join(' ')}`;
  });
  return [header, ...rows].join('\n');
}

function describeEvent(e: TurnEvent): string {
  switch (e.type) {
    case 'moved':
      return `${e.unitId} se déplace ${fmt(e.from)} → ${fmt(e.to)}`;
    case 'shot':
      return `${e.unitId} tire sur ${fmt(e.target)}${e.hit === false ? ' (manqué)' : ''}`;
    case 'damaged':
      return `${e.unitId} perd ${e.amount} PV (reste ${e.hp})${e.covered ? ', à couvert' : ''}`;
    case 'killed':
      return `${e.unitId} est éliminé`;
    case 'blocked':
      return `${e.unitId} est bloqué (${e.action === 'move' ? 'déplacement' : 'tir'})`;
    case 'ability':
      return `${e.unitId ?? 'unité ennemie'} : ${e.ability} sur ${fmt(e.target)}`;
    case 'captured':
      return `zone ${e.zone} : +1 point pour ${e.side}`;
  }
}

function printTurn(resolved: TurnResolved, found: MatchFound): void {
  const out = [
    '',
    `── Tour ${resolved.turn} ── vue du camp ${found.side} ── score A ${resolved.score.A} / B ${resolved.score.B}`,
    renderBoard(found.map, resolved.view),
    ...resolved.events.map((e) => `  • ${describeEvent(e)}`),
  ];
  if (resolved.rejected.length > 0) {
    out.push(...resolved.rejected.map((r) => `  ! ordre refusé (${r.reason})`));
  }
  process.stdout.write(`${out.join('\n')}\n`);
}

function summary(name: string, end: MatchEnd, side: string): string {
  const outcome = end.winner === null ? 'match nul' : end.winner === side ? 'victoire' : 'défaite';
  const delta = end.eloDelta > 0 ? `+${end.eloDelta}` : String(end.eloDelta);
  return `  ${name} (camp ${side}) : ${outcome}, ELO ${delta}`;
}

async function main(): Promise<void> {
  let url = args.url ?? process.env.LINEUP_URL ?? 'http://localhost:4000';
  let teardown = (): Promise<void> => Promise.resolve();
  if (args.embedded) {
    process.stdout.write('Démarrage de PostgreSQL 17 et Redis 7 (Docker)…\n');
    const stack = await startStack();
    const server = await createServer({
      ...loadConfig({ NODE_ENV: 'development', LOG_LEVEL: 'warn' }),
      host: '127.0.0.1',
      port: 0,
      databaseUrl: stack.databaseUrl,
      redisUrl: stack.redisUrl,
    });
    url = await server.listen();
    teardown = async () => {
      await server.close();
      await stack.stop();
    };
  }

  const suffix = String(randomInt(1_000_000)).padStart(6, '0');
  const alice = new ScriptClient(url, freshCredentials('alice', suffix));
  const bob = new ScriptClient(url, freshCredentials('bob', suffix));
  try {
    process.stdout.write(
      `Serveur : ${url}\nInscription de ${alice.credentials.username} et ${bob.credentials.username}…\n`,
    );
    for (const player of [alice, bob]) {
      await player.signUp();
      await player.connect();
    }
    await alice.emit('queue:join', { ranked: true });
    await bob.emit('queue:join', { ranked: true });
    const started = Date.now();
    const [endAlice, endBob] = await Promise.all([
      alice.playMatch(planOrders, args.quiet ? undefined : printTurn),
      bob.playMatch(planOrders),
    ]);
    const sideAlice = alice.received('match:found')[0]?.side ?? '?';
    const sideBob = bob.received('match:found')[0]?.side ?? '?';
    const turns = alice.received('turn:resolved').length;
    process.stdout.write(
      [
        '',
        `Fin de partie après ${turns} tours (${((Date.now() - started) / 1000).toFixed(1)} s) : ${endAlice.reason}, score A ${endAlice.score.A} / B ${endAlice.score.B}`,
        summary(alice.credentials.username, endAlice, sideAlice),
        summary(bob.credentials.username, endBob, sideBob),
        `  Replay : ${endAlice.replayId ?? 'aucun'}`,
        '',
      ].join('\n'),
    );
  } finally {
    alice.disconnect();
    bob.disconnect();
    await teardown();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`Échec : ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
