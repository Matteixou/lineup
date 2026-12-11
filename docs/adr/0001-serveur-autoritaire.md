# ADR 0001 — Serveur autoritaire et moteur pur partagé

- Statut : accepté
- Date : 10 décembre 2026

## Contexte

Lineup est un jeu en tours simultanés avec brouillard de guerre. Le client est considéré comme
hostile (cahier des charges, section 8) : il peut lire tout ce qu'il reçoit et envoyer n'importe quoi.
Les replays et la vérification par `state_hash` exigent une résolution rejouable à l'identique.

## Décision

1. **Le serveur décide.** Le client propose des ordres ; le serveur les valide et résout le tour.
   Le client ne calcule aucune règle, à part l'aperçu des trajets.
2. **Les règles vivent dans un paquet pur, `@lineup/engine`.** Aucune I/O, aucune dépendance,
   aucune horloge ni `Math.random` (règles ESLint). Le même code tourne dans le serveur et dans le
   navigateur (aperçu des trajets et des tirs possibles).
3. **Le moteur est tout en bas du graphe de dépendances.** Il possède ses types TypeScript.
   `@lineup/protocol` construit ses schémas Zod à partir d'eux et vérifie à la compilation que les
   types déduits des schémas sont compatibles avec ceux du moteur. Pas de cycle possible.
4. **Le serveur n'envoie jamais l'état complet.** Il envoie `viewFor(state, camp)` et
   `eventsFor(événements, état, camp)`, qui retirent toute unité ennemie hors de la vision du camp.
5. **Déterminisme.** État d'une partie = état initial (carte + graine) + ordres de chaque tour.
   L'empreinte `stateHash` (SHA-256 d'un JSON canonique, en JavaScript pur et synchrone) permet de
   vérifier qu'un replay retombe sur le même état à chaque tour.

## Conséquences

- Les règles se testent sans serveur ni base : 10 000 parties aléatoires vérifient les invariants,
  l'équité entre les camps (test miroir) et le déterminisme à chaque `pnpm test` (et, dès qu'elle
  existera, à chaque exécution de la CI).
- Le serveur reste mince : authentification, file d'attente, minuteries, persistance.
- Toute évolution des règles qui change l'issue d'une partie doit incrémenter `RULES_VERSION`,
  sinon les anciens replays ne retomberaient plus sur le même `state_hash`.
- Les arbitrages de règles que le cahier des charges laissait ouverts sont décrits dans
  [docs/regles.md](../regles.md).
