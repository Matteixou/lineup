# Prompts de génération des visuels (Gemini)

> **Plus utilisé depuis le 11 décembre 2026.** Le jeu a pris la direction « carte d'état-major »
> : plateau en papier dessiné par le code, icônes de game-icons.net, polices Barlow et IBM Plex
> Mono (voir `docs/adr/0003-architecture-client.md`, point 9). Ce document reste pour mémoire ;
> ses couleurs ne sont plus celles du jeu.

Ce document liste tous les visuels dont le jeu a besoin, avec un prompt prêt à copier pour
chacun. Les prompts sont en anglais : les modèles d'image de Gemini suivent mieux les consignes
de cadrage et de fond en anglais.

## Direction artistique

**Tactique minimaliste, façon jeu de plateau vu de dessus.** Plateau sombre couleur ardoise,
pions en vecteur plat, lumière douce, aucun réalisme guerrier ni sang. Deux couleurs d'équipe,
choisies pour rester distinctes pour les daltoniens : bleu pour le joueur, orange pour
l'adversaire.

| Rôle             | Couleur   |
| ---------------- | --------- |
| Fond de page     | `#0D131C` |
| Sol du plateau   | `#1C2633` |
| Murs             | `#4B596E` |
| Couverture basse | `#5F7D6B` |
| Zones d'objectif | `#E8C547` |
| Vos unités       | `#5FB0FF` |
| Unités ennemies  | `#FF9F43` |
| Fond à détourer  | `#FF00FF` |

## Règles à respecter (accessibilité et code)

- **Les couleurs d'équipe sont appliquées par le code, pas par l'image.** Les emblèmes et les
  icônes sont générés en **blanc uni**, puis teintés par le code : à l'encre sombre (`#0B1220`)
  sur les pions bleus et orange, car le blanc sur le bleu n'atteint pas le contraste de 3:1. Les
  contrastes restent ainsi maîtrisés (WCAG AA), et une seule image sert aux deux camps.
- **Le jeu n'attend pas ces images.** Depuis le 11 décembre 2026, tout est dessiné en vecteur
  par le code (`apps/web/src/render/shapes.ts` pour le plateau, `apps/web/src/ui/icons.tsx`
  pour l'interface) dans cette direction artistique. Une image générée remplace la fonction de
  dessin correspondante, sans toucher au reste.
- **La forme double la couleur (NF09)** : vos unités sont des **cercles**, les ennemis des
  **losanges**. Ces cadres sont dessinés par le code ; l'emblème de classe va à l'intérieur.
- **Chaque classe doit se reconnaître à sa silhouette seule**, sans la couleur, à 48 pixels.
- **Vue de dessus stricte** (caméra à 90°, projection orthographique) pour tout ce qui va sur le
  plateau.
- **Aucun texte dans les images**, sauf le logo. Les textes de l'interface sont en HTML.
- **Pas de transparence possible en sortie** : fond magenta uni `#FF00FF` pour les éléments à
  détourer, fond noir pur pour les effets lumineux (fumée, éclairs), dont la luminosité servira
  de transparence.
- **Style original** : ne citer aucun jeu, studio ni artiste existant dans les prompts.

## Méthode

1. Générer d'abord l'**image de référence** (prompt 0) jusqu'à obtenir un style qui plaît.
2. Pour chaque autre visuel, **joindre cette image de référence** au prompt : c'est ce qui
   garde un style cohérent d'une image à l'autre.
3. Générer 3 ou 4 essais par visuel et garder le meilleur.
4. Déposer les PNG choisis dans `apps/web/assets-src/` avec les noms de fichier indiqués. Un
   script, écrit au moment de les intégrer, les détourera (magenta ou noir), les recadrera et
   les exportera en WebP aux bonnes tailles. Le poids total visé est sous 300 Ko (NF04).

Préfixe commun, à coller en tête de chaque prompt après le 0 :

```text
Match the visual style of the attached reference image exactly: flat vector illustration, clean geometric shapes, subtle soft shading, dark slate palette, crisp edges, no outlines thicker than the reference. Take only the style from the reference, not its content or the emblems drawn on its tokens. Single asset, perfectly centered, square 1:1 image.
```

Image de référence retenue le 11 décembre 2026 : le plateau aux murs d'une case, alignés sur la
grille (sol discret, zones d'objectif 2 × 2 exactement sur les cases).

---

## 0. Image de référence du style

Fichier : `reference.png` (sert seulement de référence, pas utilisée dans le jeu)

```text
Top-down orthographic view of a minimalist tactical board game, 12 by 12 square grid seen from directly above at 90 degrees. Dark slate floor tiles (#1C2633) separated by thin faint grid lines, raised grey-blue wall blocks (#4B596E) casting short soft shadows, a few low cover pieces made of muted green-grey sandbag rows (#5F7D6B), two 2x2 objective zones marked by a soft golden glow (#E8C547) with subtle chevron floor markings. Three round blue tokens (#5FB0FF) at the bottom and three diamond-shaped orange tokens (#FF9F43) at the top, each token carrying a simple white emblem. Flat vector illustration style, clean geometric shapes, gentle soft lighting from the top-left, calm and readable like a modern board game, no characters, no blood, no text, no logo, no watermark.
```

## 1. Emblèmes des classes d'unités

Blanc uni sur magenta, teintés par le code. À 48 pixels, les trois silhouettes doivent rester
différentes : une forme compacte et offensive, une forme légère liée à la vue, une forme longue
et stable.

Fichier : `emblem-assault.png`

```text
[Préfixe commun] A bold, compact white emblem representing an assault unit: a stylized forward-pointing double chevron merged with a short compact rifle silhouette, aggressive and dynamic. Pure solid white (#FFFFFF) shape only, no shading, no gradient, flat. The emblem fills about 70% of the frame with even margins. Solid flat magenta background (#FF00FF), no texture, no shadow on the background. No text.
```

Fichier : `emblem-scout.png`

```text
[Préfixe commun] A light, agile white emblem representing a scout unit: a stylized open eye inside a lens shape with two small motion lines, evoking vision and speed. Pure solid white (#FFFFFF) shape only, no shading, no gradient, flat. The emblem fills about 70% of the frame with even margins. Solid flat magenta background (#FF00FF), no texture, no shadow on the background. No text.
```

Fichier : `emblem-sentinel.png`

```text
[Préfixe commun] A long, steady white emblem representing a sentinel unit: a stylized long-range rifle with a scope resting on a small tripod, drawn diagonally, calm and solid. Pure solid white (#FFFFFF) shape only, no shading, no gradient, flat. The emblem fills about 70% of the frame with even margins. Solid flat magenta background (#FF00FF), no texture, no shadow on the background. No text.
```

## 2. Icônes des ordres et des capacités

Même style que les emblèmes, trait un peu plus fin. Elles servent dans les boutons du panneau
d'ordres et sur le plateau.

| Fichier             | Sens                   | Sujet à mettre dans le prompt                               |
| ------------------- | ---------------------- | ----------------------------------------------------------- |
| `icon-move.png`     | Se déplacer            | three footstep dots along a curved arrow                    |
| `icon-shoot.png`    | Tirer                  | a crosshair reticle with four ticks                         |
| `icon-hold.png`     | Tenir la position      | a shield shape with a horizontal bar                        |
| `icon-ability.png`  | Capacité (générique)   | a four-pointed star spark                                   |
| `icon-sprint.png`   | Sprint (Assaut)        | a double forward arrow with speed lines                     |
| `icon-reveal.png`   | Révélation (Éclaireur) | a radar sweep: concentric arcs with a dot at the center     |
| `icon-smoke.png`    | Fumigène (Sentinelle)  | a canister with three rounded puffs of smoke rising from it |
| `icon-validate.png` | Valider les ordres     | a check mark inside a rounded square                        |
| `icon-forfeit.png`  | Abandonner             | a small white flag on a pole                                |

Prompt type (remplacer `[SUJET]`) :

```text
[Préfixe commun] A simple, instantly readable white user-interface icon: [SUJET]. Pure solid white (#FFFFFF) flat shape with consistent stroke width, no shading, no gradient. The icon fills about 65% of the frame with even margins. Solid flat magenta background (#FF00FF), no texture, no shadow on the background. No text.
```

## 3. Terrain

Vue de dessus stricte. Le sol doit rester discret : les unités et les zones doivent ressortir.

Fichier : `tile-floor.png`

```text
[Préfixe commun] Seamless tileable top-down texture of a dark slate floor tile (#1C2633), very subtle worn concrete grain, low contrast so that game pieces placed on it stay readable, a faint slightly lighter bevel on the edges. Orthographic view from directly above, even lighting, no shadows, no objects, fills the entire frame edge to edge. No text.
```

Fichier : `tile-wall.png`

```text
[Préfixe commun] Top-down orthographic view of a single raised square wall block (#4B596E) seen from directly above, flat top face with a slightly lighter top-left edge and a short soft shadow toward the bottom-right, sturdy and simple, fills the frame edge to edge as one grid tile. No text.
```

Fichier : `tile-cover.png`

```text
[Préfixe commun] Top-down orthographic view of a low cover piece filling one square grid tile: a neat row of rounded muted green-grey sandbags (#5F7D6B) seen from directly above, slightly lower and lighter than a wall, small soft shadow toward the bottom-right. Solid flat magenta background (#FF00FF) around the sandbags, no texture on the background. No text.
```

Fichier : `tile-objective.png`

```text
[Préfixe commun] Seamless tileable top-down floor plate for an objective zone: dark slate metal plate (#1C2633) with thin glowing golden (#E8C547) chevron markings and a faint warm glow, orthographic view from directly above, fills the entire frame edge to edge, designed to be repeated on a 2 by 2 tile area. No text.
```

## 4. Effets

Fond noir pur : la luminosité sert de transparence, ce qui donne des bords doux.

Fichier : `fx-smoke.png`

```text
[Préfixe commun] Top-down view of a thick, soft, billowing smoke cloud covering a square area, light grey and white puffs with gentle volume, edges fading softly. Pure black background (#000000), no other elements. No text.
```

Fichier : `fx-reveal.png`

```text
[Préfixe commun] Top-down view of a soft circular scanning pulse: thin concentric luminous rings in pale cyan fading outward, like a radar ping on the floor. Pure black background (#000000), no other elements. No text.
```

Fichier : `fx-muzzle.png`

```text
[Préfixe commun] A small stylized muzzle flash seen from above: a bright white-yellow four-pointed star burst with a warm glow, flat vector style. Pure black background (#000000), no other elements. No text.
```

Fichier : `fx-impact.png`

```text
[Préfixe commun] A small stylized impact burst seen from above: short white and orange sparks radiating from a center point, flat vector style, no blood, no gore. Pure black background (#000000), no other elements. No text.
```

Fichier : `fx-down.png` (unité hors de combat)

```text
[Préfixe commun] Top-down view of a knocked-over game token lying on the floor: a cracked dark grey disc with a faint scorch mark around it, flat vector style, no character, no blood, no gore. Solid flat magenta background (#FF00FF) around it, no texture on the background. No text.
```

## 5. Interface

Fichier : `logo-mark.png` (sert aussi d'icône d'onglet)

```text
[Préfixe commun] A minimal logo mark for a tactical strategy game named Lineup: a blue circle (#5FB0FF) and an orange diamond (#FF9F43) facing each other across a thin vertical white line, flat vector, geometric, balanced, works at 32 pixels. Solid flat magenta background (#FF00FF). No text.
```

Fichier : `logo-full.png` (facultatif : le nom peut rester en texte HTML)

```text
[Préfixe commun, sans « square 1:1 », en format 4:1] A minimal horizontal logo for a tactical strategy game: the word "LINEUP" in a clean geometric bold sans-serif, white letters, where the letter I is replaced by a thin vertical line separating a small blue circle (#5FB0FF) on the left and a small orange diamond (#FF9F43) on the right. Flat vector, wide 4:1 banner format. Solid flat magenta background (#FF00FF). No other text.
```

Fichier : `bg-lobby.png` (fond des écrans d'accueil, format 16:9)

```text
Wide 16:9 background illustration for the menu screens of a minimalist tactical board game: a very dark slate (#0D131C) top-down view of a large abstract tactical map with faint grid lines, a few raised wall blocks, sandbag rows and softly glowing golden objective plates, fading to near-black toward the edges and the center so that text placed on top stays readable. Flat vector illustration, low contrast, calm mood, no characters, no tokens, no text, no logo, no watermark.
```

---

## Après la génération

- Vérifier chaque emblème réduit à 48 pixels : s'il devient une tache, régénérer avec une
  silhouette plus simple.
- Vérifier que le magenta n'a pas débordé sur les bords des formes blanches (halo rose).
- Mentionner dans le README que les visuels ont été générés avec Gemini, et vérifier les
  conditions d'utilisation de Google pour un usage public.
