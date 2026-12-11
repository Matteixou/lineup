# ADR 0002 — Architecture du serveur de jeu

- Statut : accepté
- Date : 11 décembre 2026

## Contexte

Le serveur (jalon J2) authentifie les joueurs, les apparie, arbitre les tours avec minuterie,
gère les déconnexions et enregistre chaque partie pour le replay. Le cahier des charges impose une
architecture hexagonale (section 5), PostgreSQL pour les données durables, Redis pour l'état
chaud, et la reprise des parties en cours après un redémarrage (NF07).

## Décision

1. **Hexagonal.** Le domaine (`apps/server/src/domain`) ne connaît que des ports
   (`ports.ts`) : horloge, minuteries, verrous, dépôts, notification des joueurs. Les adaptateurs
   (`src/adapters`) branchent Fastify, Socket.IO, Prisma, ioredis, jose et Argon2. Des règles
   ESLint interdisent au domaine d'importer un adaptateur, `node:*`, ou d'appeler `Date.now`,
   `Math.random` et `setTimeout`. Les tests unitaires du domaine tournent donc sans base ni
   réseau, avec une horloge et des minuteries pilotées par le test.
2. **Redis pour la partie en cours, PostgreSQL pour ce qui dure.**
   - Redis : file d'attente (ensemble trié par ELO), état de chaque partie (`match:{id}:state`),
     ordres du tour (`HSETNX`, une seule soumission par joueur), partie active de chaque joueur
     (`SET NX`), compteurs anti force brute.
   - PostgreSQL : comptes, jetons de rafraîchissement (empreinte SHA-256 seulement), parties,
     et pour chaque tour les ordres exacts et le `state_hash`. Un replay se reconstruit à partir
     de la graine et des ordres, sans stocker d'état.
3. **Une partie = une section critique.** Toute action sur une partie (ordres, échéance,
   abandon, déconnexion) passe par un verrou par partie et relit l'état dans Redis sous ce verrou.
   Les minuteries sont idempotentes : une échéance vérifie la phase et le numéro de tour attendus
   avant d'agir. La clôture en base est conditionnelle (`status = IN_PROGRESS`) : l'ELO n'est
   appliqué qu'une fois, même si une fin de partie et un abandon arrivent ensemble.
4. **Le camp vient de la session, jamais du message.** Le serveur déduit le camp du joueur à
   partir de son identifiant (JWT vérifié à la connexion du socket). Un ordre sur une unité
   adverse est refusé par le moteur (`not_owner`).
5. **Reprise après redémarrage (NF07).** Au démarrage, le serveur relit les parties actives dans
   Redis, reprogramme l'échéance du tour en cours et ouvre un délai de grâce pour chaque joueur.
   Celui qui se reconnecte reprend la partie (`match:resume`) ; celui qui ne revient pas perd. Si
   aucun ne revient, la partie est annulée sans effet sur l'ELO. À l'arrêt, les sockets fermés
   par le serveur ne comptent pas comme des départs de joueurs, et les minuteries ne sont plus
   programmées. Au démarrage, la file d'attente héritée est vidée : ses joueurs ne sont plus
   connectés, et chacun la rejoint en revenant. Un test d'intégration arrête un vrai serveur et
   en démarre un second sur le même Redis (`restart.spec.ts`).

## Conséquences

- **Une seule instance du serveur.** Les verrous et les minuteries vivent dans le process.
  Passer à plusieurs instances demanderait un verrou distribué (ou un routage de chaque partie
  vers une instance unique) et l'adaptateur Redis de Socket.IO. Le domaine n'en serait pas
  modifié : seuls les adaptateurs `Locks`, `Scheduler` et `Notifier` changeraient.
- Redis doit être persistant (AOF dans `docker-compose.yml`), sinon un redémarrage de Redis
  perd les parties en cours. Les parties terminées, elles, sont toutes dans PostgreSQL.
- Les tests d'intégration démarrent un vrai PostgreSQL 17 et un vrai Redis 7 (Testcontainers) :
  `pnpm test` demande Docker. `pnpm --filter @lineup/server test:unit` s'en passe.
- Le contrat client-serveur est décrit dans [docs/protocole.md](../protocole.md) et typé dans
  `@lineup/protocol`, partagé avec le futur client.
