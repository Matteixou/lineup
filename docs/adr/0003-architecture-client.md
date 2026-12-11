# ADR 0003 : architecture du client web

- **Statut** : accepté
- **Date** : 11 décembre 2026
- **Jalon** : J3

## Contexte

Le cahier des charges impose React 19, Vite, PixiJS 8 et Zustand. Le client doit montrer un
aperçu des ordres avant validation (F10), animer la résolution (F12), ne montrer que ce que voient
ses unités (F13), et tenir sous une CSP stricte, avec un paquet initial de moins de 300 Ko gzip
(NF04), au clavier et avec des contrastes AA (NF09).

## Décisions

1. **Aucune règle recodée dans le client.** L'aperçu appelle `validateOrder` du moteur sur un
   état reconstruit depuis la vue du joueur (`planningState`). Pour les ordres de ses propres
   unités, ce verdict est celui du serveur : les tests par propriétés du moteur le comparent sur
   des centaines de milliers d'ordres. Le serveur reste seul juge à la résolution.
2. **État de partie dans une fonction pure** (`matchReducer`). Les messages du serveur et les
   actions du joueur en sont les entrées. Pendant l'animation d'un tour, les messages suivants
   (`turn:start`, `match:end`) attendent dans une file et s'appliquent quand elle se termine :
   le joueur ne voit jamais le résultat avant l'animation.
3. **Un seul module parle au réseau** (`GameClient`). Les composants lisent le store Zustand et
   appellent ses méthodes. Il reprend la partie après chaque reconnexion (`match:resume`) et
   revient dans la file si le socket a été coupé pendant l'attente.
4. **PixiJS chargé à la demande**, dès l'entrée en file d'attente. Le paquet initial pèse
   149 Ko gzip, styles compris ; le plateau et PixiJS, environ 105 Ko de plus. Le rendu ne
   connaît ni le réseau ni les règles : il dessine une scène calculée sans PixiJS
   (`buildScene`), testée en jsdom. Il dessine à la demande : le ticker de PixiJS ne tourne que
   pendant une animation, et une scène fixe n'est dessinée qu'une fois. Sans GPU (WebGL
   logiciel, comme sur un runner de CI), redessiner 60 fois par seconde un plateau immobile
   faisait durer la partie de bout en bout 116 s au lieu de 32 s.
5. **Le canevas est doublé par le HTML.** Il est masqué aux lecteurs d'écran ; la liste des
   unités, leurs ordres, le journal des tours et la description de la case visée (région
   `aria-live`) donnent la même information. Tout se joue au clavier.
6. **Chaque joueur voit sa base en bas.** La carte est symétrique par rotation de 180° : le
   camp B voit le plateau tourné, et les coordonnées affichées suivent son écran.
7. **Jeton d'accès en mémoire seulement.** Le jeton de rafraîchissement est à usage unique et
   partagé par les onglets : les rafraîchissements sont sérialisés dans l'onglet (une seule
   promesse) et entre onglets (Web Locks API). Une règle ESLint interdit `localStorage`,
   `sessionStorage` et `document.cookie` dans le front.
8. **CSP posée dans la page construite** (balise meta, sans `unsafe-inline` ni `unsafe-eval`),
   pour que `vite preview` et les tests de bout en bout tournent sous la même politique que la
   production. PixiJS utilise son module `unsafe-eval` (shaders précompilés). Le serveur web de
   production ajoutera l'en-tête, seul à pouvoir porter `frame-ancestors`.
9. **Direction artistique : carte d'état-major** (11 décembre 2026). Le plateau est une carte
   papier dessinée par le code (`render/shapes.ts`) : courbes de niveau calculées par marching
   squares sur un relief symétrique, bâtiments hachurés, haies, unités en cadres à la manière
   des symboles militaires (rectangle bleu pour vous, losange orange pour l'adversaire). Les
   silhouettes viennent de game-icons.net (CC BY 3.0) : seules les icônes utilisées sont
   extraites dans `src/assets/game-icons.ts` (`pnpm --filter @lineup/web icons`), puis
   rastérisées par `Path2D` pour PixiJS. Polices Barlow, Barlow Condensed et IBM Plex Mono
   (OFL), auto-hébergées par Fontsource à cause de la CSP : six fichiers woff2, 120 Ko au
   total, chargés seulement quand une page les utilise.

## Conséquences

- Une règle du moteur modifiée s'applique au client sans autre changement.
- Le rendu PixiJS n'est vérifié que par les tests de bout en bout (pas de WebGL en jsdom).
- Les visuels sont dessinés par le code ou viennent de bibliothèques sous licence libre ;
  aucune image générée n'est nécessaire. Le crédit de game-icons.net est affiché dans le pied
  de page, comme l'exige la licence CC BY 3.0.
