# Règles détaillées du moteur

Ce document précise les points que le cahier des charges (section 2) laisse ouverts.
Il fait foi pour `packages/engine` : chaque règle ci-dessous est couverte par un test.
Les valeurs chiffrées sont dans `packages/engine/src/config.ts` et peuvent être rééquilibrées
sans toucher au code des règles.

## Repères

- Une case est notée `[x, y]` : `x` = colonne (0 à gauche), `y` = ligne (0 en haut).
- Le camp **A** démarre en bas de la carte, le camp **B** en haut.
- La carte est symétrique par rotation de 180° : la case `[x, y]` correspond à `[11 - x, 11 - y]`.

## Distances et voisinage

- **Une seule métrique partout : la distance de Manhattan** (`|dx| + |dy|`), pour le déplacement,
  la portée de tir, la portée des capacités et la vision. Un joueur compte les cases sans ambiguïté.
- **Déplacement en 4 directions** (pas de diagonale). Un trajet est la liste des cases traversées,
  sans la case de départ ; chaque case est voisine de la précédente.

## Ligne de vue

- Tracé de Bresenham entre les centres des deux cases, **dans les deux sens** : la ligne est dégagée
  seulement si le tracé de A vers B et celui de B vers A le sont tous les deux.
- **Pourquoi les deux sens** : Bresenham départage différemment les cases à égalité selon le sens du
  tracé. Avec un seul tracé, une position et son image tournée de 180° ne se voyaient pas toujours de
  la même façon, ce qui avantageait un camp sur une carte pourtant symétrique (détecté par le test
  miroir). Avec les deux, A voit B si et seulement si B voit A, et les deux camps sont à égalité.
- Seules les cases **intermédiaires** comptent : la case de départ et la case d'arrivée ne bloquent jamais.
- Une case intermédiaire bloque si c'est un **mur** ou une case **enfumée**.
- Les unités ne bloquent pas la vue.

## Vision et brouillard

- Une unité voit les cases à distance ≤ 5 avec une ligne de vue dégagée.
- **Une case enfumée n'est visible par personne.** Une unité dans un fumigène est donc cachée,
  même à une case de distance. Elle voit en revanche à l'extérieur (sa propre case ne bloque pas).
- La vision d'un joueur = l'union des visions de ses unités vivantes + ses zones de révélation actives
  (moins les cases enfumées).
- Les fumigènes sont publics : les deux joueurs voient le nuage. Une révélation n'est connue que de son auteur.
- Le contrôle des zones d'objectif et le score sont publics.

## Déplacements

- Un trajet est valide s'il fait de 1 à `déplacement` cases, reste sur la carte, ne traverse aucun mur
  et respecte le voisinage en 4 directions.
- **Les unités ne bloquent pas les trajets** : tout le monde bouge en même temps, seule la case
  d'arrivée compte.
- Conflits, résolus jusqu'à stabilité :
  1. Si plusieurs unités finissent sur la même case, **toutes celles qui bougeaient restent sur place**.
  2. Une unité qui vise la case d'une unité immobile reste sur place.
  3. Une unité renvoyée à sa case de départ peut à son tour bloquer une autre unité qui visait cette case.
- Les échanges de cases (A va chez B pendant que B va chez A) et les chaînes sont autorisés :
  aucune case n'est occupée deux fois à l'arrivée.
- Résultat garanti : jamais deux unités sur la même case.

## Tirs

- Un tir vise une **case**, pas une unité : on peut tirer là où l'on pense que l'ennemi va arriver.
- À la validation : case sur la carte, distance entre 1 et la portée, ligne de vue dégagée,
  case cible non enfumée, cible qui n'est pas un mur. Il n'est pas nécessaire de **voir** la case :
  le tir à l'aveugle est permis (utile pour la Sentinelle, dont la portée dépasse la vision).
- À la résolution, après les déplacements : la ligne de vue est revérifiée avec les fumigènes
  lancés ce tour-ci. Bloquée → le tir est perdu.
- Le tir touche **l'unité ennemie** présente sur la case cible. Pas de tir allié : une case vide
  ou occupée par un allié est un tir manqué.
- **Couverture basse** : une unité qui se tient sur une case de couverture subit
  `floor(dégâts × 50 / 100)` (35 → 17, 25 → 12, 40 → 20). Les PV restent entiers.
- Plusieurs tirs sur une même unité s'additionnent. Les PV ne descendent pas sous 0.

## Morts

- Les unités à 0 PV sont retirées **après** tous les tirs : deux unités qui se tirent dessus
  peuvent mourir ensemble.

## Capacités

| Capacité               | Cible                                                                                                                               | Effet                                                                                                                                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sprint (Assaut)        | case d'arrivée, à distance de marche ≤ déplacement + 2                                                                              | L'unité se déplace **ce tour-ci** jusqu'à la case visée, avec 2 cases de plus. Le trajet (le plus court) est calculé par le moteur. Elle subit les mêmes conflits que les autres déplacements. |
| Révélation (Éclaireur) | centre d'une zone 3×3, à distance ≤ 7, sans ligne de vue                                                                            | Le joueur voit la zone (hors cases enfumées).                                                                                                                                                  |
| Fumigène (Sentinelle)  | coin haut-gauche d'une zone 2×2 entièrement sur la carte ; la case de la zone la plus proche est à distance ≤ 5 ; sans ligne de vue | Les 4 cases deviennent enfumées.                                                                                                                                                               |

Utiliser une capacité compte comme l'ordre de l'unité pour le tour.

La portée du fumigène se mesure jusqu'à la case la plus proche de la zone, pas jusqu'au coin visé :
mesurée au coin haut-gauche, elle aurait porté plus loin pour le camp qui lance vers le bas de la carte.

### Durées et recharges

- **Durée d'un effet** : un effet de durée d lancé au tour T agit tout de suite (il compte pour les
  tirs du tour T, puisque les capacités sont résolues avant les tirs), puis pendant les d tours suivants
  (planification et résolution). Il est retiré à la fin de la résolution du tour T + d.
  Ce que le joueur voit pendant la planification est donc exactement ce qui s'applique au début
  de la résolution suivante.
  - Fumigène (2 tours) lancé au tour 4 : il bloque les tirs des tours 4, 5 et 6, et la vue pendant
    la planification des tours 5 et 6. Il disparaît à la fin de la résolution du tour 6.
  - Révélation (1 tour) lancée au tour 4 : la zone est visible pendant la planification du tour 5.
- **Recharge** : une capacité utilisée au tour T avec une recharge r est de nouveau disponible au tour T + r.
  Le Sprint (recharge 3) utilisé au tour 1 revient au tour 4.

## Ordres

- Au plus un ordre par unité. Un ordre en double, pour une unité adverse, morte ou inconnue,
  ou invalide est **remplacé par « tenir la position »**. Le moteur renvoie la liste des ordres
  rejetés avec leur motif ; c'est le serveur qui les journalise.
- Une unité sans ordre tient la position. Un joueur hors délai envoie une liste vide.
- Le moteur ne lit jamais le camp dans l'ordre : il reçoit les ordres déjà rangés par camp
  (le serveur lit le camp dans la session du socket).

## Objectifs et fin de partie

Après les morts, chaque zone d'objectif (2×2) est contrôlée par un camp s'il y a au moins une
de ses unités et aucune unité adverse. Le camp gagne 1 point par zone contrôlée.

Puis la fin de partie est évaluée **dans cet ordre** :

1. **Élimination** : si les deux camps n'ont plus d'unité, partie nulle. Si un seul camp n'a plus d'unité,
   l'autre gagne (`elimination`).
2. **Objectifs** : si au moins un camp atteint 10 points, le plus haut score gagne (`objectives`).
   Si les deux atteignent 10 avec le même score, le camp qui a le plus de PV cumulés gagne ;
   à PV égaux, la partie est nulle.
3. **Limite de tours** : après la résolution du tour 30, le plus haut score gagne (`turn_limit`),
   puis le plus de PV cumulés, sinon partie nulle.

Une partie nulle a pour motif `draw` et n'a pas de vainqueur. L'abandon (`forfeit`) est déclenché
par le serveur (abandon ou absence de plus de 60 s).

## Événements et brouillard

`resolveTurnWithEvents` renvoie la liste complète des événements du tour. Le serveur n'envoie
jamais cette liste brute : `eventsFor(résolution, camp)` la filtre selon la vision du camp
**à la fin du tour**.

- Événements de ses propres unités : conservés. Le résultat d'un tir (`hit`) n'est donné que
  si la case cible est visible.
- Événements d'une unité ennemie : conservés seulement si sa position est visible à la fin du tour.
  Pour un déplacement, seule la fin visible du trajet est transmise ; si le début du trajet était
  dans le brouillard, `from` vaut `null` (l'unité « sort du brouillard »).
- Fumigène ennemi : le nuage est transmis, sans l'identité du lanceur s'il n'est pas visible.
- Révélation ennemie : jamais transmise.
- Captures de zones : publiques.

## Aléatoire

Les règles actuelles n'utilisent aucun hasard. Le moteur contient tout de même un PRNG à graine
(mulberry32), dont l'état fait partie de l'état de la partie, pour que toute règle aléatoire future
reste rejouable à l'identique. `Math.random` et `Date.now` sont interdits dans le moteur (règle ESLint).

## Empreinte d'état

`stateHash(state)` = SHA-256 (implémentation JavaScript pure, synchrone, utilisable dans le navigateur)
d'une sérialisation JSON canonique (clés triées). Deux parties rejouées avec la même graine et les
mêmes ordres ont la même empreinte à chaque tour.
