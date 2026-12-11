# ADR 0004 — Mise en ligne : un VPS, Docker Compose et Caddy

- Statut : accepté
- Date : 11 décembre 2026

## Contexte

Le jalon J4 met le MVP en ligne : URL publique en HTTPS, CI verte, test de charge passé
(NF05 : 200 parties simultanées sur 2 vCPU et 4 Go, NF02 : diffusion p95 < 200 ms). Le cahier des
charges fixe un VPS Hetzner dans l'UE, Docker Compose, des images publiées sur GitHub Container
Registry, une préproduction déployée à chaque fusion et la production sur une étiquette `v*`.

## Décision

1. **Serveur livré en un seul fichier.** esbuild assemble `dist/main.mjs` : serveur, moteur,
   protocole, client Prisma généré et dépendances JavaScript. Seul le module natif d'Argon2 reste à
   côté, copié depuis l'installation du build. L'image d'exécution ne contient que Node, ce fichier
   et ce module (environ 270 Mo), et tourne sous un utilisateur non root. Les migrations ont leur
   propre image (`server-migrate`, la CLI Prisma seule), lancée et terminée avant chaque démarrage
   du serveur.
2. **Caddy en frontal.** Une image `web` contient le front construit et Caddy, qui obtient le
   certificat HTTPS tout seul, compresse, pose les en-têtes de sécurité (dont la CSP, doublée d'un
   `frame-ancestors` qu'une balise meta ne peut pas porter) et relaie seulement `/api/*` et
   `/socket.io/*`. Le front et l'API partagent donc une origine : pas de CORS, cookie de session
   `SameSite=Strict`. Derrière Caddy, `TRUST_PROXY=true` : Caddy remplace tout `X-Forwarded-For`
   venu du client, et le serveur lit la vraie IP (limites de tentatives, règle « pas deux comptes de
   même IP en classé »).
3. **Une seule instance du serveur.** Verrous et minuteries vivent dans le process (ADR 0002). Une
   mise à jour arrête puis relance le conteneur ; les parties reprennent depuis Redis (NF07). Pas de
   mise à jour sans coupure ni de seconde instance au MVP.
4. **Déploiement par SSH depuis la CI**, après que tous les contrôles sont verts : copie de
   `docker-compose.prod.yml` et de `deploy/deploy.sh`, qui tire les images étiquetées du SHA,
   relance la pile, attend `/api/v1/health` et revient à la version précédente en cas d'échec.
5. **Mesures.** Le serveur expose `/metrics` (Prometheus) sur le réseau interne seulement :
   parties actives, durée de résolution d'un tour (NF01) et délai entre le verrouillage d'un tour
   et l'envoi du résultat aux deux joueurs (NF02), mesuré depuis la réception des ordres du second
   joueur, attente du verrou de la partie comprise.
6. **Test de charge avec k6, en Socket.IO écrit à la main.** k6 ne parle pas Socket.IO : le
   scénario `load/parties.js` écrit les paquets Engine.IO v4 sur un WebSocket brut. Chaque joueur
   virtuel garde sa connexion ouverte et enchaîne des parties non classées (en classé, des joueurs
   de même IP ne seraient jamais appariés). Les comptes sont créés et connectés avant la fenêtre
   mesurée, pour que le coût d'Argon2 ne fausse pas la mesure.
7. **Comptes de démo** `demo1` et `demo2`, créés au démarrage si `DEMO_PASSWORD` est défini,
   annoncés sur l'écran de connexion (GET `/api/v1/demo`) et impossibles à supprimer, puisque leurs
   identifiants sont publics.

## Conséquences

- Le test de charge en local tourne sur la pile de production bridée à 2 cœurs et 4 Go
  (`load/docker-compose.load.yml`). C'est une approximation : un cœur de poste n'est pas un vCPU
  partagé de VPS. Le workflow hebdomadaire rejoue le scénario sur la préproduction, depuis un
  runner GitHub : sa mesure côté client compte l'aller-retour Internet, donc la référence pour NF02
  reste l'histogramme du serveur, lu sur `/metrics` depuis le VPS.
- Le premier déploiement demande une action humaine : VPS, nom de domaine, secrets des
  environnements GitHub (voir `docs/deploiement.md`).
- Sentry et la sonde de disponibilité externe dépendent de comptes à créer : ils ne sont pas
  branchés.
