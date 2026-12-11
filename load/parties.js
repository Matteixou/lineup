/**
 * Test de charge k6 (NF05, NF02) : 200 parties simultanées pendant 10 minutes.
 *
 * Chaque VU est un joueur : un compte, une connexion WebSocket gardée ouverte tout le test, et des
 * parties non classées enchaînées (en classé, des joueurs de même IP ne seraient jamais appariés).
 * k6 ne parle pas Socket.IO : le scénario écrit lui-même les paquets Engine.IO v4 / Socket.IO v5
 * sur un WebSocket brut (« 40 » connexion au namespace, « 42 » événement, « 43 » accusé, « 2 »/« 3 »
 * ping/pong).
 *
 * Mesures :
 * - lineup_diffusion_ms : côté client, du moment où le joueur qui verrouille le tour envoie ses
 *   ordres (l'adversaire avait déjà validé) à la réception du résultat. Seuil p95 < 200 ms.
 * - lineup_serveur_diffusion_p95_ms : côté serveur, p95 de l'histogramme Prometheus
 *   lineup_turn_broadcast_seconds sur la durée du test (si METRICS_URL est joignable).
 * - lineup_erreurs : accusé négatif, connexion refusée ou coupée, partie annulée. Seuil : 0.
 *
 * Variables : BASE_URL, PLAYERS (400), DURATION_S (600), THINK_MIN_MS / THINK_MAX_MS (temps de
 * réflexion par tour), LOAD_PASSWORD, METRICS_URL, INSECURE=1 (certificat local), WEB_IP (adresse à
 * utiliser pour le nom de BASE_URL). Mode d'emploi : load/README.md.
 */
import { sleep } from 'k6';
import http from 'k6/http';
import exec from 'k6/execution';
import { Counter, Gauge, Trend } from 'k6/metrics';
import { setInterval, clearInterval, setTimeout } from 'k6/timers';
import { WebSocket } from 'k6/websockets';

const BASE_URL = __ENV.BASE_URL || 'https://localhost';
const HOSTNAME = /^https?:\/\/([^/:]+)/.exec(BASE_URL)[1];
const PLAYERS = Number(__ENV.PLAYERS || 400);
const DURATION_S = Number(__ENV.DURATION_S || 600);
const THINK_MIN_MS = Number(__ENV.THINK_MIN_MS || 1500);
const THINK_MAX_MS = Number(__ENV.THINK_MAX_MS || 6000);
const PASSWORD = __ENV.LOAD_PASSWORD || 'charge-k6-locale-a-changer';
const METRICS_URL = __ENV.METRICS_URL || '';
const NAMESPACE = '/ws/v1';
const WS_URL = `${BASE_URL.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`;
const JSON_HEADERS = { 'content-type': 'application/json' };

const diffusion = new Trend('lineup_diffusion_ms', true);
const connexion = new Trend('lineup_connexion_ms', true);
const attente = new Trend('lineup_attente_file_ms', true);
const serveurP95 = new Gauge('lineup_serveur_diffusion_p95_ms');
const serveurResolutionP95 = new Gauge('lineup_serveur_resolution_p95_ms');
const partiesActives = new Trend('lineup_parties_actives');
const erreurs = new Counter('lineup_erreurs');
// Tours reçus, comptés par joueur : chaque tour résolu compte deux fois.
const tours = new Counter('lineup_tours');
const parties = new Counter('lineup_parties');

export const options = {
  setupTimeout: '10m',
  teardownTimeout: '1m',
  insecureSkipTLSVerify: __ENV.INSECURE === '1',
  hosts: __ENV.WEB_IP ? { [HOSTNAME]: __ENV.WEB_IP } : {},
  scenarios: {
    joueurs: {
      executor: 'per-vu-iterations',
      vus: PLAYERS,
      iterations: 1,
      // Après la durée du test, chacun finit sa partie en cours (30 tours au plus).
      maxDuration: `${DURATION_S + 300}s`,
      gracefulStop: '30s',
    },
    // Relevé des parties en cours sur le serveur, toutes les 10 s (si METRICS_URL est joignable).
    ...(METRICS_URL
      ? {
          observateur: {
            executor: 'per-vu-iterations',
            exec: 'observe',
            vus: 1,
            iterations: 1,
            maxDuration: `${DURATION_S + 60}s`,
          },
        }
      : {}),
  },
  thresholds: {
    lineup_diffusion_ms: ['p(95)<200'],
    lineup_erreurs: ['count<1'],
    lineup_tours: ['count>0'],
    // Seuil côté serveur seulement si ses métriques sont joignables (réseau interne).
    ...(METRICS_URL
      ? {
          lineup_serveur_diffusion_p95_ms: ['value<200'],
          // NF05 : au moins 95 % des 200 parties visées en cours, hors première minute.
          lineup_parties_actives: [`p(10)>=${Math.floor(PLAYERS * 0.475)}`],
        }
      : {}),
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

// --- Préparation : comptes et jetons, hors de la fenêtre mesurée ----------------------------------

export function setup() {
  const tokens = [];
  const accounts = [];
  for (let i = 1; i <= PLAYERS; i++) {
    const username = `charge${String(i).padStart(3, '0')}`;
    accounts.push({ username, email: `${username}@charge.test` });
  }
  // Par lots : le hachage argon2 de l'inscription et de la connexion coûte cher au serveur.
  for (let start = 0; start < accounts.length; start += 20) {
    const batch = accounts.slice(start, start + 20);
    // Un compte déjà inscrit (409) sert tel quel : le test se relance sans nettoyage.
    http.batch(
      batch.map((account) => ({
        method: 'POST',
        url: `${BASE_URL}/api/v1/auth/register`,
        body: JSON.stringify({ ...account, password: PASSWORD }),
        params: {
          headers: JSON_HEADERS,
          tags: { name: 'register' },
          responseCallback: http.expectedStatuses(201, 409),
        },
      })),
    );
    const logins = http.batch(
      batch.map((account) => ({
        method: 'POST',
        url: `${BASE_URL}/api/v1/auth/login`,
        body: JSON.stringify({ email: account.email, password: PASSWORD }),
        params: { headers: JSON_HEADERS, tags: { name: 'login' } },
      })),
    );
    for (const response of logins) {
      if (response.status !== 200) {
        exec.test.abort(`connexion impossible (${response.status}) : ${response.body}`);
      }
      tokens.push(response.json('accessToken'));
    }
  }
  return { tokens, endAt: Date.now() + DURATION_S * 1000, before: serverHistograms() };
}

// --- Un joueur ------------------------------------------------------------------------------------

export default function (data) {
  play(data.tokens[exec.scenario.iterationInTest], data.endAt);
}

/** Toutes les 10 s, le nombre de parties en cours lu sur /metrics, après une minute de montée. */
export function observe(data) {
  sleep(60);
  while (Date.now() < data.endAt) {
    const response = http.get(METRICS_URL, { tags: { name: 'metrics' } });
    const match = /^lineup_matches_active (\d+)$/m.exec(response.body || '');
    if (match) partiesActives.add(Number(match[1]));
    sleep(10);
  }
}

function think() {
  return THINK_MIN_MS + Math.random() * (THINK_MAX_MS - THINK_MIN_MS);
}

function play(token, endAt) {
  const openedAt = Date.now();
  const ws = new WebSocket(WS_URL);
  const acks = new Map();
  let nextAck = 0;
  /** Partie en cours : identifiant, camp, carte, tour, vue, instant d'envoi des ordres. */
  let game = null;
  let queuedAt = 0;
  let stopping = false;

  const fail = (cause) => {
    erreurs.add(1, { cause });
    console.warn(`joueur ${exec.vu.idInTest} : ${cause}`);
  };
  const emit = (event, payload, onAck) => {
    const id = nextAck++;
    acks.set(id, onAck);
    ws.send(`42${NAMESPACE},${id}${JSON.stringify([event, payload])}`);
  };
  const expectOk =
    (event, tolerated = []) =>
    (response) => {
      const code = response && response.error ? response.error.code : 'sans réponse';
      if (!response || (!response.ok && !tolerated.includes(code))) fail(`${event} : ${code}`);
    };
  const stop = () => {
    stopping = true;
    clearInterval(watch);
    ws.close();
  };
  const joinQueue = () => {
    if (Date.now() >= endAt) return stop();
    queuedAt = Date.now();
    // « already_in_match » : une partie d'un test précédent interrompu est encore ouverte ; son
    // prochain turn:start la fait abandonner (voir plus bas), puis match:end relance la file.
    emit('queue:join', { ranked: false }, expectOk('queue:join', ['already_in_match']));
  };
  // À la fin du test, un joueur resté seul en file s'en va.
  const watch = setInterval(() => {
    if (!stopping && !game && queuedAt && Date.now() >= endAt) {
      emit('queue:leave', undefined, () => undefined);
      stop();
    }
  }, 1000);

  const sendOrders = (turn) => {
    if (!game || game.turn !== turn) return;
    game.sentAt = Date.now();
    emit(
      'turn:orders',
      { matchId: game.id, turn, orders: planOrders(game) },
      expectOk('turn:orders', ['deadline_passed']),
    );
  };

  const onEvent = (event, payload) => {
    switch (event) {
      case 'match:found':
        attente.add(Date.now() - queuedAt);
        queuedAt = 0;
        game = { id: payload.matchId, side: payload.side, map: payload.map, turn: 0 };
        emit('match:ready', { matchId: payload.matchId }, expectOk('match:ready'));
        break;
      case 'turn:start': {
        if (!game) {
          emit('match:forfeit', { matchId: payload.matchId }, () => undefined);
          return;
        }
        if (payload.matchId !== game.id) return;
        Object.assign(game, { turn: payload.turn, view: payload.view, sentAt: 0, locked: false });
        const turn = payload.turn;
        setTimeout(() => sendOrders(turn), think());
        break;
      }
      case 'turn:opponent_locked':
        // L'adversaire a validé avant nous : notre envoi verrouillera le tour.
        if (game && payload.turn === game.turn && !game.sentAt) game.locked = true;
        break;
      case 'turn:resolved':
        if (!game || payload.matchId !== game.id) return;
        tours.add(1);
        if (game.sentAt && game.locked) diffusion.add(Date.now() - game.sentAt);
        break;
      case 'match:end':
        // Chaque partie compte une fois, côté A.
        if (game && game.side === 'A') parties.add(1);
        if (payload.reason === 'aborted' && Date.now() < endAt) fail('partie annulée');
        game = null;
        setTimeout(joinQueue, 200 + Math.random() * 800);
        break;
      case 'match:opponent_disconnected':
        if (Date.now() < endAt) fail('adversaire déconnecté');
        break;
      default:
        break;
    }
  };

  ws.onmessage = (message) => {
    const packet = String(message.data);
    if (__ENV.DEBUG === '1' && exec.vu.idInTest === 1) console.log(packet.slice(0, 160));
    const prefix = `${packet.slice(0, 2)}`;
    if (packet === '2') return ws.send('3');
    if (packet[0] === '0') return ws.send(`40${NAMESPACE},${JSON.stringify({ token })}`);
    const body = packet.startsWith(`${prefix}${NAMESPACE},`)
      ? packet.slice(prefix.length + NAMESPACE.length + 1)
      : null;
    if (body === null) return;
    if (prefix === '40') {
      connexion.add(Date.now() - openedAt);
      return joinQueue();
    }
    if (prefix === '44') {
      fail('connexion refusée');
      return stop();
    }
    if (prefix === '41') {
      if (!stopping) fail('déconnecté par le serveur');
      return stop();
    }
    if (prefix === '43') {
      const bracket = body.indexOf('[');
      const id = Number(body.slice(0, bracket));
      const handler = acks.get(id);
      acks.delete(id);
      if (handler) handler(JSON.parse(body.slice(bracket))[0]);
      return;
    }
    if (prefix === '42') {
      const [event, payload] = JSON.parse(body);
      onEvent(event, payload);
    }
  };
  ws.onerror = (error) => {
    if (!stopping) fail(`websocket : ${error.error}`);
  };
  ws.onclose = () => {
    if (!stopping) fail('websocket fermé');
    stopping = true;
    clearInterval(watch);
  };
}

// --- Ordres : chaque unité tire sur l'ennemi visible à portée, sinon avance d'une case -------------

/** Portées de tir des classes (packages/engine/src/config.ts). */
const RANGE = { assault: 4, scout: 3, sentinel: 6 };

const STEPS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const manhattan = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);

function planOrders(game) {
  const { map, view } = game;
  const mine = view.myUnits.filter((unit) => unit.hp > 0);
  const enemies = view.visibleEnemies.filter((unit) => unit.hp > 0);
  const taken = new Set([...mine, ...enemies].map((unit) => unit.pos.join(',')));
  const goals = map.objectives.map((zone) => zone.cells[0]);
  return mine.map((unit) => {
    const nearest = enemies.sort(
      (a, b) => manhattan(unit.pos, a.pos) - manhattan(unit.pos, b.pos),
    )[0];
    if (nearest && manhattan(unit.pos, nearest.pos) <= RANGE[unit.cls]) {
      return { type: 'shoot', unitId: unit.id, target: nearest.pos };
    }
    const goal = goals[Math.floor(Math.random() * goals.length)];
    const options = STEPS.map(([dx, dy]) => [unit.pos[0] + dx, unit.pos[1] + dy]).filter(
      ([x, y]) =>
        x >= 0 &&
        y >= 0 &&
        x < map.width &&
        y < map.height &&
        map.tiles[y][x] !== '#' &&
        !taken.has(`${x},${y}`),
    );
    if (options.length === 0) return { type: 'hold', unitId: unit.id };
    options.sort((a, b) => manhattan(a, goal) - manhattan(b, goal) + (Math.random() - 0.5));
    const [next] = options;
    taken.add(next.join(','));
    return { type: 'move', unitId: unit.id, path: [next] };
  });
}

// --- Bilan côté serveur : histogrammes Prometheus avant et après -----------------------------------

function serverHistograms() {
  if (!METRICS_URL) return null;
  const response = http.get(METRICS_URL, { tags: { name: 'metrics' } });
  if (response.status !== 200) return null;
  const read = (name) => {
    const buckets = {};
    const pattern = new RegExp(`^${name}_bucket\\{le="([^"]+)"\\} (\\d+)$`, 'gm');
    for (let match = pattern.exec(response.body); match; match = pattern.exec(response.body)) {
      buckets[match[1]] = Number(match[2]);
    }
    return buckets;
  };
  return {
    broadcast: read('lineup_turn_broadcast_seconds'),
    resolution: read('lineup_turn_resolution_seconds'),
  };
}

/** p95 estimé : borne haute du premier seuil qui contient 95 % des tours du test (en ms). */
function p95(before, after) {
  const bounds = Object.keys(after).filter((le) => le !== '+Inf');
  const total = after['+Inf'] - (before['+Inf'] || 0);
  if (!(total > 0)) return null;
  for (const le of bounds.sort((a, b) => Number(a) - Number(b))) {
    if (after[le] - (before[le] || 0) >= 0.95 * total) return Number(le) * 1000;
  }
  return Number.POSITIVE_INFINITY;
}

export function teardown(data) {
  const after = serverHistograms();
  if (!data.before || !after) {
    if (METRICS_URL) {
      console.error(`métriques du serveur injoignables (${METRICS_URL})`);
      serveurP95.add(Number.POSITIVE_INFINITY);
    }
    return;
  }
  const broadcast = p95(data.before.broadcast, after.broadcast);
  const resolution = p95(data.before.resolution, after.resolution);
  console.log(`serveur : p95 diffusion ≤ ${broadcast} ms, p95 résolution ≤ ${resolution} ms`);
  serveurP95.add(broadcast ?? Number.POSITIVE_INFINITY);
  serveurResolutionP95.add(resolution ?? Number.POSITIVE_INFINITY);
}
