# Test de charge (NF05, NF02)

[parties.js](parties.js) est un scénario k6 : 400 joueurs virtuels, soit 200 parties simultanées,
pendant 10 minutes. Chaque joueur garde sa connexion WebSocket ouverte et enchaîne des parties
non classées : il réfléchit de 1,5 à 6 s par tour, tire sur l'ennemi visible à portée, sinon avance
d'une case vers un objectif. k6 ne parlant pas Socket.IO, le scénario écrit lui-même les paquets
Engine.IO sur un WebSocket brut (voir l'[ADR 0004](../docs/adr/0004-mise-en-ligne.md)).

Seuils (le test échoue s'ils ne sont pas tenus) :

| Mesure                                                                          | Seuil        |
| ------------------------------------------------------------------------------- | ------------ |
| Diffusion côté client : envoi des ordres qui verrouillent le tour → résultat    | p95 < 200 ms |
| Diffusion côté serveur : histogramme Prometheus `lineup_turn_broadcast_seconds` | p95 < 200 ms |
| Parties en cours sur le serveur, relevées toutes les 10 s après une minute      | p10 ≥ 190    |
| Erreurs : accusé négatif, connexion refusée ou coupée, partie annulée           | 0            |

## Lancer en local, contre la pile de production

La pile est bridée à 2 cœurs et 4 Go par [docker-compose.load.yml](docker-compose.load.yml), comme
le VPS visé. k6 tourne dans Docker, sur le réseau de la pile : il passe par Caddy en HTTPS comme un
vrai joueur, et lit `/metrics` en direct.

```powershell
docker compose -f docker-compose.prod.yml -f load/docker-compose.load.yml --env-file .env.local-prod up -d --build
$web = docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' lineup-prod-web-1
docker run --rm --network lineup-prod_default -v "${PWD}/load:/scripts:ro" `
  -e BASE_URL=https://localhost -e WEB_IP=$web -e INSECURE=1 `
  -e METRICS_URL=http://server:4000/metrics grafana/k6 run /scripts/parties.js
```

Variables utiles : `PLAYERS` (400), `DURATION_S` (600), `THINK_MIN_MS` et `THINK_MAX_MS`,
`LOAD_PASSWORD` (mot de passe des comptes `charge001` à `charge400`, créés au premier passage).

En préproduction, le workflow [Charge](../.github/workflows/charge.yml) lance le même scénario
chaque lundi, depuis GitHub, sans accès à `/metrics` : seuls les seuils côté client s'appliquent.
Ils comptent alors l'aller-retour Internet entre le runner GitHub et le VPS : pour NF02, la référence
reste l'histogramme du serveur (`lineup_turn_broadcast_seconds`), à lire sur `/metrics` depuis le
VPS pendant le test.

## Résultats du 11 décembre 2026 (local)

Pile de production sur Docker Desktop (Windows 11), bridée à 2 cœurs et 4 Go :
serveur 1,25 cœur et 1,5 Go, PostgreSQL 0,4 cœur, Redis 0,15, Caddy 0,2. Approximation : un cœur
de poste n'est pas un vCPU partagé de VPS. Le même scénario sur la préproduction dira ce que tient
le vrai matériel.

| Mesure                                     | Résultat                                                            |
| ------------------------------------------ | ------------------------------------------------------------------- |
| Joueurs, durée                             | 400 joueurs, 10 min (plus la fin des parties en cours)              |
| Parties en cours, relevées toutes les 10 s | médiane 197, p10 195, maximum 200                                   |
| Tours résolus, parties terminées           | 28 131 tours, 1 290 parties                                         |
| Diffusion côté client                      | médiane 11 ms, p95 89 ms, p99 184 ms, maximum 591 ms                |
| Diffusion côté serveur                     | p95 ≤ 100 ms (seuil d'histogramme)                                  |
| Résolution d'un tour (NF01)                | p95 ≤ 1 ms                                                          |
| Erreurs                                    | 0 (0 requête HTTP en échec sur 856)                                 |
| Serveur : CPU, mémoire                     | 37 % d'un cœur en moyenne, pics à sa limite (1,25) ; 307 Mo au plus |
| PostgreSQL, Redis, Caddy : CPU moyen       | 10 %, 7 %, 8 % d'un cœur                                            |

À noter : les 400 connexions WebSocket s'ouvrent en même temps au départ ; la poignée de main TLS,
avec Caddy limité à 0,2 cœur, prend alors jusqu'à 5,5 s. Ce coût n'est payé qu'à la
connexion, hors de la fenêtre mesurée.
