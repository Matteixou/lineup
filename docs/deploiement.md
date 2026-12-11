# Déploiement

Chaque environnement (préproduction, production) tourne sur son propre VPS (cahier des charges,
section 10 : Hetzner, UE, 2 vCPU, 4 Go), avec Docker Compose : les deux utilisent les mêmes ports
(80, 443), le même dossier `/opt/lineup` et le même nom de projet, et ne peuvent pas partager une
machine. [docker-compose.prod.yml](../docker-compose.prod.yml) lance six services :

| Service    | Rôle                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------- |
| `web`      | Caddy : HTTPS automatique (Let's Encrypt), front statique, relais de `/api` et `/socket.io` |
| `server`   | Serveur de jeu (Fastify + Socket.IO), une seule instance, redémarré s'il plante             |
| `migrate`  | `prisma migrate deploy`, lancé et terminé avant chaque démarrage du serveur                 |
| `postgres` | Comptes et historique des parties                                                           |
| `redis`    | Parties en cours, file d'attente, limites de tentatives (AOF : survit à un redémarrage)     |
| `backup`   | `pg_dump` quotidien, gardé 7 jours dans le volume `backups`                                 |

Seuls les ports 80 et 443 sont ouverts. `/metrics` (Prometheus) n'est joignable que depuis le
réseau interne de Docker : Caddy ne relaie que `/api/*` et `/socket.io/*`.

## Essayer la pile de production en local

Les mêmes images, avec le certificat de l'autorité interne de Caddy pour `localhost` :

```powershell
docker compose -f docker-compose.prod.yml --env-file .env.local-prod up -d --build
```

Avec un fichier `.env.local-prod` (non commité) qui définit `SITE_ADDRESS=localhost`,
`HTTP_PORT=8081`, `HTTPS_PORT=8443`, `POSTGRES_PASSWORD` et `JWT_SECRET`. Le jeu répond alors sur
https://localhost:8443 (certificat à accepter dans le navigateur). Les tests de bout en bout
peuvent viser cette pile :

```powershell
$env:E2E_BASE_URL = 'https://localhost:8443'; pnpm e2e --project=chromium
```

Il faut alors `RANKED_SAME_IP_ALLOWED=true` dans le fichier d'environnement : les deux navigateurs
du test jouent une partie classée depuis la même machine.

## Mise en place du VPS (une fois)

1. Créer le VPS (Debian ou Ubuntu), y installer Docker, ouvrir les ports 22, 80 et 443.
2. Faire pointer le nom de domaine (enregistrement A et AAAA) vers le VPS.
3. Créer `/opt/lineup/.env` à partir de [.env.prod.example](../.env.prod.example) : domaine,
   secrets générés (`openssl rand -hex 32` pour PostgreSQL, dont le mot de passe entre dans une URL ; `openssl rand -base64 48` pour JWT), `DEMO_PASSWORD` pour les deux comptes de démo.
4. Les images sont publiées sur GitHub Container Registry. Si les paquets restent privés,
   `docker login ghcr.io` sur le VPS avec un jeton qui n'a que le droit `read:packages`.
5. Créer un utilisateur de déploiement, membre du groupe `docker`, avec une clé SSH dédiée.

## Déploiement continu

Le workflow [CI](../.github/workflows/ci.yml) déploie après que tous les contrôles sont verts,
une fois la variable de dépôt `DEPLOIEMENT_ACTIF` mise à `true` (Settings → Secrets and variables →
Actions → Variables). Tant qu'elle n'existe pas, la CI construit et publie les images sans
déployer, et le test de charge hebdomadaire ne se lance pas :

- fusion sur `main` : environnement GitHub `preproduction` ;
- étiquette `v*` : environnement GitHub `production`.

Chaque environnement GitHub porte :

| Nom               | Type     | Contenu                                                    |
| ----------------- | -------- | ---------------------------------------------------------- |
| `SITE_ADDRESS`    | variable | nom de domaine, par exemple `staging.lineup.example.fr`    |
| `SSH_HOST`        | secret   | adresse du VPS                                             |
| `SSH_USER`        | secret   | utilisateur de déploiement                                 |
| `SSH_PRIVATE_KEY` | secret   | clé privée SSH de cet utilisateur                          |
| `SSH_KNOWN_HOSTS` | secret   | empreinte du VPS (`ssh-keyscan <hôte>`)                    |
| `LOAD_PASSWORD`   | secret   | mot de passe des comptes du test de charge (préproduction) |

La CI construit trois images étiquetées avec le SHA du commit (`server`, `server-migrate`, `web`),
copie `docker-compose.prod.yml` et [deploy/deploy.sh](../deploy/deploy.sh) dans `/opt/lineup`, puis
lance le script par SSH. Le script tire les images, relance la pile (les migrations passent avant
le serveur), et attend que `https://<domaine>/api/v1/health` réponde. Sinon, il revient à la version
précédente, notée dans `/opt/lineup/.deployed`.

Une mise à jour arrête puis redémarre le serveur : quelques secondes de coupure. Les parties en
cours reprennent depuis Redis (NF07) et chaque joueur a 60 s pour se reconnecter, ce que le client
fait seul. Une migration déjà appliquée n'est pas annulée par le retour arrière : les migrations
doivent rester compatibles avec la version précédente.

## Supervision

- Journaux JSON : `docker compose -f docker-compose.prod.yml logs -f server`, avec l'identifiant de
  requête (`requestId`) et de partie (`matchId`). Rotation : 50 Mo au plus par service.
- Métriques Prometheus sur `http://server:4000/metrics` (réseau interne) : parties actives,
  connexions, durée de résolution d'un tour (NF01), délai entre le verrouillage d'un tour et
  l'envoi du résultat (NF02), métriques du process Node.
- À brancher selon les comptes disponibles : sonde externe sur `/api/v1/health` (Uptime Kuma ou
  équivalent, alerte par e-mail), Sentry pour les erreurs.

## Sauvegardes

Le service `backup` écrit `lineup-AAAAMMJJ-HHMMSS.dump` chaque jour dans le volume `backups` et
efface les fichiers de plus de 7 jours. Restauration :

```sh
docker compose -f docker-compose.prod.yml exec backup \
  pg_restore --clean --if-exists --dbname lineup /backups/lineup-AAAAMMJJ-HHMMSS.dump
```

Ces sauvegardes restent sur le VPS : les copier ailleurs (stockage objet, autre machine) protège
aussi contre la perte du serveur.
