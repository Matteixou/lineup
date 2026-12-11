# Protocole client-serveur

Référence du contrat entre le navigateur et le serveur. Les types et les schémas Zod sont dans
`packages/protocol/src/index.ts` ; ce document en donne la lecture.

## REST (`/api/v1`)

Les erreurs suivent la RFC 9457 (`application/problem+json`), avec `errors` par champ pour une
validation refusée ou un conflit (409 : `username` ou `email` déjà pris) et l'en-tête
`Retry-After` pour un 429.

| Méthode et route       | Rôle                                        | Réponse                              |
| ---------------------- | ------------------------------------------- | ------------------------------------ |
| `POST /auth/register`  | Inscription (pseudo, e-mail, mot de passe)  | 201 `{ id, username }`, 409          |
| `POST /auth/login`     | Connexion                                   | 200 jeton d'accès + cookie, 401, 429 |
| `POST /auth/refresh`   | Nouveau jeton d'accès, cookie renouvelé     | 200, 401                             |
| `POST /auth/logout`    | Révoque le jeton de rafraîchissement        | 204                                  |
| `GET /me`              | Profil, ELO, statistiques, partie en cours  | 200, 401                             |
| `DELETE /me`           | Suppression du compte (anonymisation, RGPD) | 204, 403 (compte de démo)            |
| `GET /users/:username` | Profil public                               | 200, 404                             |
| `GET /health`          | État de PostgreSQL et Redis                 | 200, 503                             |
| `GET /demo`            | Comptes de démo et leur mot de passe public | 200, 404 si aucun                    |
| `GET /openapi.json`    | Description OpenAPI 3.1 de ces routes       | 200                                  |

- **Jeton d'accès** : JWT HS256 de 15 minutes, envoyé en `Authorization: Bearer`.
- **Jeton de rafraîchissement** : valeur opaque dans le cookie `lineup_rt` (`HttpOnly`,
  `SameSite=Strict`, `Path=/api/v1/auth`, `Secure` en production), à usage unique. Le rejouer
  révoque toute la famille de jetons (vol présumé).
- **Force brute** : 5 échecs par minute, par IP et par compte, bloquent la connexion 15 minutes.
- **Comptes de démo** : `demo1` et `demo2`, créés au démarrage si `DEMO_PASSWORD` est défini.
  Leurs identifiants sont publics (affichés sur l'écran de connexion) : ils ne peuvent pas être
  supprimés.
- **Métriques** : `GET /metrics` (hors de `/api/v1`, format Prometheus) n'est pas relayé par Caddy
  en production : réseau interne seulement.

## WebSocket (Socket.IO, namespace `/ws/v1`)

Connexion avec `auth: { token: <jeton d'accès> }`. Sans jeton valide, ou pour un compte supprimé,
la connexion est refusée (`connect_error` « unauthorized »). Un message de plus de 16 Ko, ou plus
de 10 messages par seconde, coupe la connexion.

### Messages du client (avec accusé de réception)

Chaque message reçoit `{ ok: true, data? }` ou `{ ok: false, error: { code, message } }`. Tout
champ inconnu est refusé (`invalid_payload`).

| Événement       | Charge                      | Réponse et erreurs possibles                                                        |
| --------------- | --------------------------- | ----------------------------------------------------------------------------------- |
| `queue:join`    | `{ ranked }`                | `QueueStatus` ; `already_in_queue`, `already_in_match`                              |
| `queue:leave`   | aucune                      | `not_in_queue`                                                                      |
| `match:ready`   | `{ matchId }`               | carte chargée (idempotent) ; `not_in_match`                                         |
| `turn:orders`   | `{ matchId, turn, orders }` | `not_in_match`, `wrong_phase`, `wrong_turn`, `deadline_passed`, `already_submitted` |
| `match:forfeit` | `{ matchId }`               | `not_in_match`                                                                      |
| `match:resume`  | `{ matchId }`               | `MatchSnapshot` (vue courante, échéance, verrouillages)                             |

### Messages du serveur

| Événement                     | Quand                                                                |
| ----------------------------- | -------------------------------------------------------------------- |
| `queue:status`                | Toutes les 5 s en file : position, attente, écart d'ELO accepté      |
| `match:found`                 | Adversaire trouvé : camp, adversaire, carte, échéance de chargement  |
| `turn:start`                  | Début de planification : numéro, échéance, vue du joueur             |
| `turn:opponent_locked`        | L'adversaire a validé ses ordres (`{ matchId, turn }`, rien d'autre) |
| `turn:resolved`               | Événements visibles, nouvelle vue, score, ordres refusés du joueur   |
| `match:opponent_disconnected` | L'adversaire est parti ; délai de grâce restant                      |
| `match:opponent_reconnected`  | L'adversaire est revenu                                              |
| `match:end`                   | Vainqueur, motif, variation d'ELO, score, identifiant du replay      |

Les échéances sont en heure du serveur (epoch ms). `match:found`, `turn:start` et la réponse à
`match:resume` portent aussi `serverNow`, l'heure du serveur à l'envoi : le client en déduit le
décalage de sa propre horloge et affiche un compte à rebours juste même si l'horloge de la
machine dérive.

## Appariement

- Files classée et non classée séparées. Écart d'ELO accepté : ± 100, élargi de 50 toutes les
  10 s d'attente ; deux joueurs sont appariés si l'écart tient dans la plus large des deux
  fourchettes.
- **Classé : jamais deux comptes de même IP** (décision du 11 décembre 2026), pour qu'on ne
  puisse pas gonfler son ELO avec un second compte. En non classé, c'est permis : on peut jouer
  contre soi-même dans deux onglets. L'interdiction s'applique par défaut en production ;
  `RANKED_SAME_IP_ALLOWED=true` la lève, ce qui n'est prévu qu'en développement et en test.

## Déroulement d'une partie

1. Les deux joueurs reçoivent `match:found` et ont 10 s pour envoyer `match:ready`. Sinon la
   partie est annulée (`match:end`, motif `aborted`, ELO inchangé).
2. Chaque tour dure 30 s. Le tour se résout dès que les deux joueurs ont validé, ou à
   l'échéance : un joueur qui n'a rien envoyé « tient la position ».
3. Un ordre invalide (trajet trop long, tir sans ligne de vue, unité adverse…) n'empêche pas la
   résolution : il devient « tenir » et revient au seul joueur concerné dans `rejected`.
4. Un joueur déconnecté a 60 s pour revenir et envoyer `match:resume`. Au-delà, il perd par
   abandon. Si les deux sont absents depuis le même instant, la partie est annulée.
   Après un redémarrage du serveur, chaque joueur dispose du même délai ; la file d'attente, elle,
   est vidée : le client renvoie `queue:join` en se reconnectant.
5. `match:end` est envoyé une seule fois, après l'écriture du résultat et de l'ELO en base.

Le serveur n'envoie jamais l'état complet : seulement `viewFor` et `eventsFor` du moteur, qui
retirent les unités ennemies hors de vue (voir l'[ADR 0001](adr/0001-serveur-autoritaire.md)).
