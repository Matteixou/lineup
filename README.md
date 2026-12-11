# Lineup

[![CI](https://github.com/Matteixou/lineup/actions/workflows/ci.yml/badge.svg)](https://github.com/Matteixou/lineup/actions/workflows/ci.yml)

Jeu tactique 1v1 en tours simultanés, jouable dans le navigateur. Projet portfolio full stack :
serveur autoritaire, moteur déterministe, brouillard de guerre calculé côté serveur.

![Un combat vu par le camp A : ordres, sprint, révélation, tirs, mise hors de combat](docs/media/partie.gif)

<sub>Partie réelle jouée par deux navigateurs pilotés par Playwright contre la pile de production
locale ; régénérée par `e2e/gif.spec.ts` (`RECORD_GIF=1`).</sub>

> **État : jalon J4 (MVP prêt à mettre en ligne).** Le jeu complet tourne en conteneurs derrière
> Caddy (HTTPS), avec comptes de démo, pages légales, métriques Prometheus et un test de charge k6
> de 200 parties simultanées. La CI est verte sur `main` et publie les images sur GitHub Container
> Registry. Reste le serveur lui-même (VPS, nom de domaine, secrets) : voir
> [docs/deploiement.md](docs/deploiement.md).

## Architecture

```mermaid
flowchart LR
  subgraph Navigateur
    UI[React + Zustand] --> Pixi[Plateau PixiJS]
  end
  UI -- HTTPS : REST /api/v1 --> Caddy
  UI -- WSS : Socket.IO /ws/v1 --> Caddy
  subgraph VPS[VPS, Docker Compose]
    Caddy[Caddy : HTTPS, front statique, CSP] --> Server
    Server[Serveur Node : Fastify + Socket.IO] --> Engine[[Moteur pur @lineup/engine]]
    Server --> Redis[(Redis : parties en cours, file)]
    Server --> PG[(PostgreSQL : comptes, historique)]
    Backup[pg_dump quotidien] --> PG
  end
  Prometheus -. /metrics, réseau interne .-> Server
```

Le client propose des ordres, le serveur décide : il résout chaque tour avec le moteur et n'envoie
à chaque joueur que sa vue filtrée (brouillard calculé côté serveur). Le même moteur tourne dans le
navigateur pour l'aperçu des ordres. Décisions détaillées dans [docs/adr](docs/adr).

## Démarrer

### En une commande (Docker seul)

```sh
docker compose --profile app up --build
```

Le jeu répond sur http://localhost:8080 : mêmes images qu'en production, sans HTTPS. Port déjà
pris : `WEB_HOST_PORT=8090` devant la commande.

### Pour développer

Prérequis : Node.js 22 ou plus récent (24 LTS conseillé), pnpm et Docker.

```sh
pnpm install
docker compose up -d   # PostgreSQL 17 (port 5433) et Redis 7 (port 6380)
pnpm db:migrate        # applique les migrations Prisma
pnpm dev               # serveur sur :4000 et interface sur http://localhost:5173
pnpm console           # dans un autre terminal : deux bots jouent une partie classée
```

### Jouer contre soi-même

Ouvrir http://localhost:5173 dans une fenêtre normale et dans une fenêtre privée (les cookies de
session sont séparés), créer un compte dans chacune, puis choisir **Partie non classée** des deux
côtés. Deux comptes de la même IP ne sont jamais appariés en partie classée en production.

Commandes en partie : clic sur une unité ou touches 1, 2, 3 pour la choisir ; D déplacer, T tirer,
C capacité ; clic sur une case en surbrillance, ou flèches puis Entrée ; Suppr pour tenir la
position ; V pour valider. Le camp B voit le plateau tourné : chacun a sa base en bas de l'écran.

Les variables d'environnement, toutes optionnelles en développement, sont décrites dans
`apps/server/.env.example`. Avec Docker seul, `pnpm console --embedded` démarre ses propres
conteneurs et un serveur dans le même process.

```sh
pnpm test          # tous les tests ; ceux du serveur démarrent PostgreSQL et Redis (Testcontainers)
pnpm coverage      # couverture (seuil du moteur : 90 %)
pnpm lint          # ESLint (TypeScript strict, cycles, déterminisme du moteur, domaine hexagonal)
pnpm typecheck
pnpm e2e           # bout en bout : Chromium (Edge installé), Firefox et WebKit
                   # (une fois : pnpm exec playwright install firefox webkit)
```

Test de charge k6 (200 parties simultanées pendant 10 minutes) : voir [load/README.md](load/README.md).

Boucles rapides, sans Docker : `pnpm --filter @lineup/engine test:quick` (400 parties) et
`pnpm --filter @lineup/server test:unit` (domaine du serveur, horloge et stockage simulés).

## Structure

```
apps/
  server/       Fastify, Socket.IO, Prisma, Redis : src/domain (hexagonal) et src/adapters
  web/          React 19, Vite, Zustand ; plateau en PixiJS 8 (WebGL), chargé à la demande
e2e/            tests de bout en bout (Playwright) : deux navigateurs, une partie et un combat
load/           test de charge k6 (Socket.IO écrit à la main sur WebSocket)
deploy/         Caddyfile et script de déploiement du VPS
.github/        CI (qualité, E2E sur trois moteurs, audit, images, déploiement), charge hebdomadaire
packages/
  engine/       moteur pur : règles, vision, PRNG, empreinte d'état (aucune I/O)
  protocol/     schémas Zod du contrat REST et WebSocket, vérifiés contre les types du moteur
  config/       tsconfig commun
maps/           cartes en JSON versionné (Carrefour, symétrique par rotation de 180°)
docs/
  regles.md     règles détaillées : tous les arbitrages que le cahier des charges laissait ouverts
  protocole.md  routes REST, événements WebSocket, déroulement d'une partie
  deploiement.md  pile de production, mise en place du VPS, déploiement continu, sauvegardes
  adr/          décisions d'architecture (serveur autoritaire, serveur, client, mise en ligne)
  design/       prompts de génération des visuels (Gemini), non utilisés depuis la refonte
```

## Le moteur en bref

```ts
import { createInitialState, resolveTurnWithEvents, viewFor, eventsFor } from '@lineup/engine';

let state = createInitialState({ map, seed: 42n });
const { state: next, events, rejected } = resolveTurnWithEvents(state, { A: ordresA, B: ordresB });
// À envoyer au joueur A : jamais l'état complet.
const vue = viewFor(next, 'A');
const evenements = eventsFor(events, next, 'A');
```

- `resolveTurn` résout capacités → déplacements simultanés → tirs → morts → objectifs → fin de partie.
- Un ordre invalide devient « tenir la position » et est renvoyé dans `rejected` avec son motif.
- `stateHash(state)` donne l'empreinte SHA-256 utilisée pour vérifier les replays.

## Ce que vérifient les tests

| Exigence                                                                                | Où                                                                       |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Règles de la section 2 (tirs simultanés, collisions, capacités…)                        | `packages/engine/test/resolveTurn.spec.ts`, `orders.spec.ts`             |
| Brouillard : aucune unité invisible dans la vue ni les événements                       | `vision.spec.ts`, `events.spec.ts`, tests par propriétés                 |
| Invariants sur 10 000 parties, déterminisme du `state_hash`                             | `properties*.spec.ts`                                                    |
| NF01 : résolution d'un tour < 50 ms                                                     | `perf.spec.ts`                                                           |
| J2 : partie complète entre deux clients scripts, replay vérifié                         | `apps/server/test/integration/game.spec.ts`                              |
| File, minuterie, reconnexion, abandon, redémarrage (F06, F07, F09, F11, F14, F15, NF07) | `realtime.spec.ts`, `restart.spec.ts`, `test/unit/match-service.spec.ts` |
| Comptes, JWT, rotation du refresh, RGPD, ELO (F01 à F04, F17)                           | `rest.spec.ts`, `test/unit/auth.spec.ts`, `elo.spec.ts`                  |
| Tableau des menaces (section 8), un test par ligne                                      | `security.spec.ts`, `rest.spec.ts`                                       |
| F10 : l'aperçu du client rend le verdict du serveur                                     | `properties.ts` (moteur), `apps/web/test/planner.spec.ts`                |
| F12, F14, F16 : animation, reprise, minuterie côté client                               | `apps/web/test/match-state.spec.ts`, `game-client.spec.ts`               |
| J3 : partie complète dans deux navigateurs, clavier, CSP, accessibilité (axe)           | `e2e/match.spec.ts`                                                      |
| J3 : combat classé à l’écran : capacités, tirs, animation passée, abandon, ELO          | `e2e/combat.spec.ts`                                                     |
| NF08 : les mêmes parcours sur Chromium, Firefox et WebKit                               | `playwright.config.ts` (trois projets)                                   |
| NF02, NF05 : 200 parties simultanées, diffusion p95 < 200 ms, 0 erreur                  | `load/parties.js` (k6), résultats dans `load/README.md`                  |
| NF02 : métriques Prometheus de résolution et de diffusion                               | `test/unit/metrics.spec.ts`, `game.spec.ts`                              |
| NF04 : JS initial < 300 Ko gzip                                                         | `apps/web/scripts/check-size.mjs` (CI)                                   |
| OpenAPI à jour avec les routes, comptes de démo protégés                                | `rest.spec.ts`                                                           |
| Pages légales liées depuis chaque écran et accessibles                                  | `e2e/match.spec.ts`                                                      |
| CSP identique entre la page construite et l'en-tête de Caddy                            | `apps/web/test/csp.spec.ts`                                              |

## Crédits

- Icônes : [game-icons.net](https://game-icons.net) (Lorc, Delapouite et contributeurs),
  licence [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/deed.fr). Seules les icônes
  utilisées sont extraites du paquet `@iconify-json/game-icons`, par
  `apps/web/scripts/game-icons.mjs`.
- Polices : Barlow, Barlow Condensed et IBM Plex Mono, licence SIL Open Font License,
  auto-hébergées via Fontsource.

## Documentation de l'API

- REST : OpenAPI 3.1 servi par l'API sur `/api/v1/openapi.json` (corps de requête générés depuis
  les schémas Zod partagés avec le front).
- WebSocket : [docs/protocole.md](docs/protocole.md).
