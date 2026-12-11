// Sans `unsafe-eval` dans la CSP, PixiJS doit utiliser ses shaders précompilés.
import 'pixi.js/unsafe-eval';
import {
  Application,
  Container,
  Graphics,
  Rectangle,
  Sprite,
  Text,
  Texture,
  type FederatedPointerEvent,
} from 'pixi.js';
import {
  UNIT_CLASSES,
  UNIT_STATS,
  sameCell,
  type Cell,
  type GameMap,
  type PlayerView,
  type Side,
  type UnitClass,
} from '@lineup/engine';
import type { GameIconName } from '../assets/game-icons';
import type { Animation } from '../game/match-state';
import type { BoardScene, OrderMark } from '../game/scene';
import { buildTimeline, type Step } from '../game/timeline';
import { fromScreen, toScreen, unitClassOf, unitSideOf } from '../game/units';
import { t } from '../i18n';
import { CELL, FONT_LABEL, FONT_MONO, PALETTE } from './palette';
import {
  arrowHead,
  brackets,
  contours,
  cross,
  dashed,
  diamond,
  frameBottom,
  grain,
  hatch,
  hedge,
  iconTexture,
  outline,
  reticle,
  star,
  unitFrame,
} from './shapes';

export interface BoardCallbacks {
  onCell: (cell: Cell) => void;
  onHover: (cell: Cell | null) => void;
}

interface Token {
  id: string;
  mine: boolean;
  cls: UnitClass;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  alpha: number;
  down: boolean;
}

interface TokenSprite {
  root: Container;
  body: Graphics;
  icon: Sprite;
  hp: Graphics;
  drawnHp: number;
  drawnDown: boolean;
}

/** Durée de chaque étape de l'animation d'un tour, en millisecondes. */
const STEP_MS: Record<Step['kind'], number> = {
  abilities: 450,
  moves: 650,
  shots: 500,
  damage: 450,
  deaths: 450,
  captures: 450,
};

/** Silhouette (game-icons.net) dessinée dans le cadre de chaque classe. */
const CLASS_ICON: Record<UnitClass, GameIconName> = {
  assault: 'assault',
  scout: 'scout',
  sentinel: 'sentinel',
};

const ICON_SIZE = 23;
const FLAG_SIZE = 30;

/** Polices attendues avant le premier dessin : un texte dessiné avant garderait la police de repli. */
async function fontsReady(): Promise<void> {
  const fonts = globalThis.document.fonts as FontFaceSet | undefined;
  if (!fonts) return;
  const loads = Promise.all([
    fonts.load(`700 12px ${FONT_LABEL}`),
    fonts.load(`600 12px ${FONT_MONO}`),
  ]).then(() => undefined);
  await Promise.race([loads, new Promise((resolve) => setTimeout(resolve, 1500))]).catch(
    () => undefined,
  );
}

interface Playing {
  map: GameMap;
  side: Side;
  steps: Step[];
  index: number;
  elapsed: number;
  base: Map<string, Token>;
  before: PlayerView;
  onDone: () => void;
}

/**
 * Rendu WebGL du plateau (PixiJS 8), dessiné comme une carte d'état-major. Il ne connaît ni le
 * réseau ni les règles : il dessine la scène calculée par `buildScene` et joue l'animation d'un
 * tour à partir des événements filtrés.
 */
export class BoardRenderer {
  private readonly terrain = new Graphics();
  private readonly zones = new Graphics();
  private readonly zoneMarks = new Container();
  private readonly fog = new Graphics();
  private readonly effects = new Graphics();
  private readonly overlay = new Graphics();
  private readonly selection = new Graphics();
  private readonly fx = new Graphics();
  private readonly fxText = new Container();
  private readonly tokens = new Container();
  private readonly sprites = new Map<string, TokenSprite>();
  private scene: BoardScene | null = null;
  private terrainKey = '';
  private zonesKey = '';
  private playing: Playing | null = null;

  private constructor(
    private readonly app: Application,
    private readonly icons: Record<UnitClass, Texture>,
    private readonly flag: Texture,
    private readonly callbacks: BoardCallbacks,
  ) {
    const stage = app.stage;
    stage.addChild(
      this.terrain,
      this.zones,
      this.zoneMarks,
      this.effects,
      this.fog,
      this.overlay,
      this.selection,
      this.tokens,
      this.fx,
      this.fxText,
    );
    stage.eventMode = 'static';
    stage.on('pointertap', (e: FederatedPointerEvent) => {
      const cell = this.cellAt(e);
      if (cell) this.callbacks.onCell(cell);
    });
    stage.on('pointermove', (e: FederatedPointerEvent) => {
      this.callbacks.onHover(this.cellAt(e));
    });
    stage.on('pointerleave', () => {
      this.callbacks.onHover(null);
    });
    app.ticker.add((ticker) => {
      this.tick(ticker.deltaMS);
    });
    // Après une perte du contexte WebGL, PixiJS recharge ses ressources : la scène est redessinée.
    app.canvas.addEventListener('webglcontextrestored', () => {
      this.requestFrame();
    });
  }

  static async create(
    host: HTMLElement,
    size: number,
    callbacks: BoardCallbacks,
  ): Promise<BoardRenderer> {
    const resolution = Math.min(2, globalThis.devicePixelRatio || 1);
    const app = new Application();
    await Promise.all([
      app.init({
        width: size * CELL,
        height: size * CELL,
        background: PALETTE.paper,
        antialias: true,
        resolution,
        autoDensity: true,
        preference: 'webgl',
        autoStart: false,
      }),
      fontsReady(),
    ]);
    app.stage.hitArea = new Rectangle(0, 0, size * CELL, size * CELL);
    app.canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(app.canvas);
    const icons = Object.fromEntries(
      UNIT_CLASSES.map((cls) => [cls, iconTexture(CLASS_ICON[cls], ICON_SIZE, resolution)]),
    ) as Record<UnitClass, Texture>;
    const flag = iconTexture('objective', FLAG_SIZE, resolution);
    return new BoardRenderer(app, icons, flag, callbacks);
  }

  private frameRequested = false;
  private destroyed = false;

  /**
   * Rendu à la demande : une scène fixe n'est dessinée qu'une fois. Le ticker de PixiJS ne tourne
   * que pendant une animation ; le reste du temps, chaque changement de scène demande une image à
   * la trame suivante. Redessiner 60 fois par seconde un plateau immobile coûtait du processeur
   * pour rien : sans GPU (WebGL logiciel), la partie de bout en bout prenait 116 s au lieu de 32 s.
   */
  private requestFrame(): void {
    if (this.playing || this.frameRequested || this.destroyed) return;
    this.frameRequested = true;
    requestAnimationFrame(() => {
      this.frameRequested = false;
      if (!this.destroyed && !this.playing) this.app.render();
    });
  }

  destroy(): void {
    this.destroyed = true;
    this.app.ticker.stop();
    this.playing = null;
    this.app.destroy({ removeView: true }, { children: true });
    for (const texture of [...Object.values(this.icons), this.flag]) {
      // Sans contexte 2D, `iconTexture` rend la texture blanche partagée : elle ne se détruit pas.
      if (texture !== Texture.WHITE) texture.destroy(true);
    }
  }

  /** Dessine la scène. Pendant une animation, seuls le terrain et le brouillard suivent. */
  render(scene: BoardScene): void {
    this.scene = scene;
    this.drawTerrain(scene.map, scene.side);
    this.drawZones(scene.map, scene.side, scene.view);
    this.drawFog(scene.map, scene.side, scene.view);
    this.drawEffects(scene.map, scene.side, scene.view);
    if (this.playing) return;
    this.drawOverlay(scene);
    this.syncTokens(tokensOf(scene.view, scene.map, scene.side), scene.selected);
    this.requestFrame();
  }

  /** Joue l'animation d'un tour (F12), puis appelle `onDone`. */
  play(animation: Animation, map: GameMap, side: Side, onDone: () => void): void {
    const steps = buildTimeline(animation.events);
    this.overlay.clear();
    this.selection.clear();
    this.playing = {
      map,
      side,
      steps,
      index: 0,
      elapsed: 0,
      base: tokensOf(animation.before, map, side),
      before: animation.before,
      onDone,
    };
    this.clearFx();
    if (steps.length === 0) this.finish();
    else this.app.ticker.start();
  }

  /** Interrompt l'animation sans rappeler `onDone` (l'appelant l'a déjà passée). */
  stop(): void {
    if (!this.playing) return;
    this.app.ticker.stop();
    this.playing = null;
    this.clearFx();
    if (this.scene) this.render(this.scene);
  }

  // --- Interaction -----------------------------------------------------------------------------

  private cellAt(e: FederatedPointerEvent): Cell | null {
    const scene = this.scene;
    if (!scene) return null;
    const p = e.getLocalPosition(this.app.stage);
    const sx = Math.floor(p.x / CELL);
    const sy = Math.floor(p.y / CELL);
    if (sx < 0 || sy < 0 || sx >= scene.map.width || sy >= scene.map.height) return null;
    return fromScreen(scene.map, scene.side, [sx, sy]);
  }

  // --- Terrain, zones, brouillard, effets ------------------------------------------------------

  /** Fond de carte : papier, relief, quadrillage, bâtiments et haies. Ne change jamais en partie. */
  private drawTerrain(map: GameMap, side: Side): void {
    const key = `${map.id}:${map.version}:${side}`;
    if (key === this.terrainKey) return;
    this.terrainKey = key;
    const g = this.terrain;
    g.clear();
    const width = map.width * CELL;
    const height = map.height * CELL;

    g.rect(0, 0, width, height).fill(PALETTE.paper);
    grain(g, width, height, map.id);
    // Relief : courbes ordinaires fines, courbes maîtresses (une sur cinq) plus épaisses.
    contours(g, width, height, map.id, false);
    g.stroke({ width: 0.9, color: PALETTE.contour, alpha: 0.4 });
    contours(g, width, height, map.id, true);
    g.stroke({ width: 1.6, color: PALETTE.contour, alpha: 0.5 });

    // Quadrillage de la carte, à l'encre pâle.
    for (let i = 1; i < map.width; i++) g.moveTo(i * CELL, 0).lineTo(i * CELL, height);
    for (let i = 1; i < map.height; i++) g.moveTo(0, i * CELL).lineTo(width, i * CELL);
    g.stroke({ width: 1, color: PALETTE.ink, alpha: 0.2 });

    const buildings: Cell[] = [];
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        const tile = map.tiles[y]?.[x];
        const screen = toScreen(map, side, [x, y]);
        if (tile === '#') buildings.push(screen);
        else if (tile === '+') hedge(g, screen[0] * CELL, screen[1] * CELL);
      }
    }
    // Bâtiments : aplat gris, hachures serrées, un seul contour pour un bloc de cases voisines.
    for (const [sx, sy] of buildings) g.rect(sx * CELL, sy * CELL, CELL, CELL);
    g.fill(PALETTE.building);
    for (const [sx, sy] of buildings) hatch(g, sx * CELL, sy * CELL, CELL, CELL, 5);
    g.stroke({ width: 1, color: PALETTE.ink, alpha: 0.55 });
    outline(g, buildings, 1);
    g.stroke({ width: 2, color: PALETTE.ink });

    // Filet du bord de carte.
    g.rect(1, 1, width - 2, height - 2).stroke({ width: 2, color: PALETTE.ink, alpha: 0.85 });
  }

  /** Zones d'objectif : double filet, hachures et drapeau, à la couleur du camp qui la tient. */
  private drawZones(map: GameMap, side: Side, view: PlayerView): void {
    const control = view.objectives.map((o) => o.controlledBy ?? '-').join('');
    const key = `${map.id}:${side}:${control}`;
    if (key === this.zonesKey) return;
    this.zonesKey = key;
    const g = this.zones;
    g.clear();
    this.zoneMarks.removeChildren().forEach((c) => {
      c.destroy({ children: true });
    });
    for (const zone of view.objectives) {
      const screen = zone.cells.map((c) => toScreen(map, side, c));
      const owner = zone.controlledBy;
      const mine = owner === null ? null : owner === side;
      const ink = mine === null ? PALETTE.objective : mine ? PALETTE.mineInk : PALETTE.enemyInk;
      const tint = mine === null ? PALETTE.objective : mine ? PALETTE.mine : PALETTE.enemy;
      for (const [sx, sy] of screen) {
        g.rect(sx * CELL, sy * CELL, CELL, CELL).fill({ color: tint, alpha: 0.14 });
      }
      for (const [sx, sy] of screen) hatch(g, sx * CELL, sy * CELL, CELL, CELL, 9);
      g.stroke({ width: 1, color: ink, alpha: 0.28 });
      outline(g, screen, 2);
      g.stroke({ width: 2.5, color: ink });
      outline(g, screen, 6);
      g.stroke({ width: 1, color: ink, alpha: 0.7 });

      const [lx, ly] = zoneCorner(map, side, zone.cells);
      const mark = new Sprite(this.flag);
      mark.anchor.set(0.5);
      mark.width = FLAG_SIZE;
      mark.height = FLAG_SIZE;
      mark.tint = ink;
      mark.alpha = 0.5;
      mark.position.set(lx + CELL, ly + CELL);
      this.zoneMarks.addChild(mark, zoneStamp(zone.id, mine, ink, lx, ly));
    }
  }

  /** Hors de vue : voile d'encre hachuré, et un filet autour du champ de vision. */
  private drawFog(map: GameMap, side: Side, view: PlayerView): void {
    const g = this.fog;
    g.clear();
    const visible = new Set(view.visibleCells.map((c) => c[1] * map.width + c[0]));
    const hidden: Cell[] = [];
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        if (!visible.has(y * map.width + x)) hidden.push(toScreen(map, side, [x, y]));
      }
    }
    for (const [sx, sy] of hidden) g.rect(sx * CELL, sy * CELL, CELL, CELL);
    g.fill({ color: PALETTE.ink, alpha: 0.2 });
    for (const [sx, sy] of hidden) hatch(g, sx * CELL, sy * CELL, CELL, CELL, 7);
    g.stroke({ width: 1, color: PALETTE.ink, alpha: 0.3 });
    const seen = view.visibleCells.map((c) => toScreen(map, side, c));
    outline(g, seen);
    g.stroke({ width: 1.5, color: PALETTE.ink, alpha: 0.7 });
  }

  private drawEffects(map: GameMap, side: Side, view: PlayerView): void {
    const g = this.effects;
    g.clear();
    for (const effect of view.effects) {
      const screen = effect.cells.map((c) => toScreen(map, side, c));
      if (effect.kind === 'smoke') {
        for (const [sx, sy] of screen) smokeCell(g, sx * CELL, sy * CELL, 1);
      } else {
        for (const [sx, sy] of screen) {
          g.rect(sx * CELL, sy * CELL, CELL, CELL).fill({ color: PALETTE.reveal, alpha: 0.1 });
        }
        dashedOutline(g, screen, 3);
        g.stroke({ width: 2, color: PALETTE.reveal });
      }
    }
  }

  // --- Ordres, cibles, aperçu ------------------------------------------------------------------

  private drawOverlay(scene: BoardScene): void {
    const g = this.overlay;
    g.clear();
    const { map, side } = scene;
    for (const cell of scene.targets) {
      const [cx, cy] = center(map, side, cell);
      if (scene.mode === 'move') {
        g.rect(cx - CELL / 2 + 1, cy - CELL / 2 + 1, CELL - 2, CELL - 2).fill({
          color: PALETTE.mine,
          alpha: 0.16,
        });
        g.circle(cx, cy, 3).fill({ color: PALETTE.mineInk, alpha: 0.75 });
      } else if (scene.mode === 'shoot') {
        g.circle(cx, cy, 10).stroke({ width: 1.5, color: PALETTE.shot, alpha: 0.7 });
      } else {
        g.rect(cx - 15, cy - 15, 30, 30).stroke({ width: 1.5, color: PALETTE.ink, alpha: 0.55 });
      }
    }
    for (const mark of scene.orders) this.drawMark(g, map, side, mark, 1);
    const preview = scene.preview;
    if (preview) {
      if (preview.mark) this.drawMark(g, map, side, preview.mark, 0.5);
      else if (scene.editable) {
        const [cx, cy] = center(map, side, preview.cell);
        cross(g, cx, cy, 7).stroke({ width: 3, color: PALETTE.cursor, cap: 'round' });
      }
    }
    if (scene.cursor) {
      const [px, py] = topLeft(map, side, scene.cursor);
      brackets(g, px, py);
      g.stroke({ width: 3, color: PALETTE.cursor, cap: 'square', join: 'miter' });
    }
  }

  private drawMark(g: Graphics, map: GameMap, side: Side, mark: OrderMark, alpha: number): void {
    const [fx, fy] = center(map, side, mark.from);
    if (mark.kind === 'move' || mark.kind === 'sprint') {
      const points = [[fx, fy] as const, ...mark.path.map((c) => center(map, side, c))];
      if (points.length < 2) return;
      const width = mark.kind === 'sprint' ? 4.5 : 3;
      const last = points[points.length - 1] as readonly [number, number];
      const prev = points[points.length - 2] as readonly [number, number];
      const angle = Math.atan2(last[1] - prev[1], last[0] - prev[0]);
      // Flèche de manœuvre : le trait s'arrête sous la pointe, liseré de papier dessous.
      const tip: [number, number] = [last[0] - Math.cos(angle) * 6, last[1] - Math.sin(angle) * 6];
      const line = [...points.slice(0, -1), tip];
      for (const [stroke, color, a] of [
        [width + 4, PALETTE.paper, alpha * 0.85],
        [width, PALETTE.mineInk, alpha],
      ] as const) {
        g.moveTo(fx, fy);
        for (const [x, y] of line.slice(1)) g.lineTo(x, y);
        g.stroke({ width: stroke, color, alpha: a, cap: 'round', join: 'round' });
      }
      arrowHead(g, tip[0] + Math.cos(angle) * 6, tip[1] + Math.sin(angle) * 6, angle, 15)
        .fill({ color: PALETTE.mineInk, alpha })
        .stroke({ width: 1.5, color: PALETTE.paper, alpha: alpha * 0.85 });
      if (mark.kind === 'sprint') {
        const bx = tip[0] - Math.cos(angle) * 9;
        const by = tip[1] - Math.sin(angle) * 9;
        arrowHead(g, bx, by, angle, 12)
          .fill({ color: PALETTE.mineInk, alpha })
          .stroke({ width: 1.5, color: PALETTE.paper, alpha: alpha * 0.85 });
      }
      return;
    }
    if (!mark.target) return;
    const [tx, ty] = center(map, side, mark.target);
    if (mark.kind === 'shoot') {
      dashed(g, fx, fy, tx, ty, 7, 4);
      g.stroke({ width: 2.2, color: PALETTE.shot, alpha, cap: 'butt' });
      reticle(g, tx, ty, 12);
      g.stroke({ width: 2, color: PALETTE.shot, alpha });
      return;
    }
    const color = mark.kind === 'reveal' ? PALETTE.reveal : PALETTE.ink;
    dashed(g, fx, fy, tx, ty, 5, 4);
    g.stroke({ width: 1.8, color, alpha: alpha * 0.8 });
    const area = mark.area.map((c) => toScreen(map, side, c));
    for (const [sx, sy] of area) {
      g.rect(sx * CELL, sy * CELL, CELL, CELL).fill({
        color: mark.kind === 'reveal' ? PALETTE.reveal : PALETTE.smoke,
        alpha: alpha * (mark.kind === 'reveal' ? 0.14 : 0.6),
      });
    }
    dashedOutline(g, area, 3);
    g.stroke({ width: 2, color, alpha });
  }

  // --- Unités ----------------------------------------------------------------------------------

  private syncTokens(tokens: Map<string, Token>, selected: string | null): void {
    for (const [id, sprite] of this.sprites) {
      if (!tokens.has(id)) {
        sprite.root.destroy({ children: true });
        this.sprites.delete(id);
      }
    }
    for (const token of tokens.values()) {
      let sprite = this.sprites.get(token.id);
      if (!sprite) {
        sprite = this.createSprite(token);
        this.sprites.set(token.id, sprite);
        this.tokens.addChild(sprite.root);
      }
      if (sprite.drawnHp !== token.hp || sprite.drawnDown !== token.down) {
        drawHp(sprite.hp, token);
        sprite.drawnHp = token.hp;
        sprite.drawnDown = token.down;
        sprite.body.tint = token.down ? PALETTE.down : 0xffffff;
        sprite.icon.alpha = token.down ? 0.45 : 1;
      }
      sprite.root.position.set(token.x, token.y);
      sprite.root.alpha = token.alpha;
    }
    this.drawSelection(tokens, selected);
  }

  private createSprite(token: Token): TokenSprite {
    const root = new Container();
    const body = new Graphics();
    unitFrame(body, token.mine);
    const icon = new Sprite(this.icons[token.cls]);
    icon.anchor.set(0.5);
    icon.width = ICON_SIZE;
    icon.height = ICON_SIZE;
    icon.tint = PALETTE.ink;
    const hp = new Graphics();
    root.addChild(body, icon, hp);
    drawHp(hp, token);
    return { root, body, icon, hp, drawnHp: token.hp, drawnDown: token.down };
  }

  /** Unité choisie : cadre bleu autour de sa case, et marques d'alignement sur les bords. */
  private drawSelection(tokens: Map<string, Token>, selected: string | null): void {
    const g = this.selection;
    g.clear();
    const token = selected ? tokens.get(selected) : undefined;
    if (!token || this.playing) return;
    const h = CELL / 2 - 2;
    g.rect(token.x - h, token.y - h, h * 2, h * 2)
      .fill({ color: PALETTE.mine, alpha: 0.18 })
      .stroke({ width: 2.5, color: PALETTE.mineInk });
    g.moveTo(token.x, token.y - h - 5)
      .lineTo(token.x, token.y - h + 3)
      .moveTo(token.x, token.y + h - 3)
      .lineTo(token.x, token.y + h + 5)
      .moveTo(token.x - h - 5, token.y)
      .lineTo(token.x - h + 3, token.y)
      .moveTo(token.x + h - 3, token.y)
      .lineTo(token.x + h + 5, token.y)
      .stroke({ width: 2, color: PALETTE.mineInk });
  }

  // --- Animation -------------------------------------------------------------------------------

  private tick(deltaMs: number): void {
    const p = this.playing;
    if (!p) return;
    const step = p.steps[p.index];
    if (!step) {
      this.finish();
      return;
    }
    p.elapsed += deltaMs;
    const duration = STEP_MS[step.kind];
    const progress = Math.min(1, p.elapsed / duration);
    const tokens = cloneTokens(p.base);
    for (let i = 0; i < p.index; i++) applyStep(tokens, p.map, p.side, p.steps[i] as Step, 1);
    applyStep(tokens, p.map, p.side, step, progress);
    this.syncTokens(tokens, null);
    this.drawFx(p.map, p.side, step, progress);
    if (progress >= 1) {
      // L'étape est acquise : elle devient la base de la suivante.
      applyStep(p.base, p.map, p.side, step, 1);
      p.index += 1;
      p.elapsed = 0;
      this.clearFx();
    }
  }

  private finish(): void {
    const p = this.playing;
    if (!p) return;
    this.app.ticker.stop();
    this.playing = null;
    this.clearFx();
    p.onDone();
    this.requestFrame();
  }

  private clearFx(): void {
    this.fx.clear();
    this.fxText.removeChildren().forEach((c) => {
      c.destroy();
    });
  }

  private drawFx(map: GameMap, side: Side, step: Step, t: number): void {
    const g = this.fx;
    g.clear();
    switch (step.kind) {
      case 'abilities':
        for (const e of step.events) {
          const color =
            e.ability === 'reveal'
              ? PALETTE.reveal
              : e.ability === 'smoke'
                ? PALETTE.ink
                : e.side === side
                  ? PALETTE.mineInk
                  : PALETTE.enemyInk;
          const area = e.cells.map((c) => toScreen(map, side, c));
          if (e.ability === 'smoke') {
            for (const [sx, sy] of area) smokeCell(g, sx * CELL, sy * CELL, t);
          } else {
            for (const [sx, sy] of area) {
              g.rect(sx * CELL, sy * CELL, CELL, CELL).fill({ color, alpha: 0.22 * t });
            }
          }
          if (e.from) {
            const [cx, cy] = center(map, side, e.from);
            g.circle(cx, cy, 16 + 22 * t).stroke({ width: 2.5, color, alpha: 1 - t });
            g.circle(cx, cy, 16 + 10 * t).stroke({ width: 1.5, color, alpha: (1 - t) * 0.6 });
          }
        }
        break;
      case 'shots':
        for (const e of step.events) {
          if (e.type === 'blocked') {
            const [cx, cy] = center(map, side, e.at);
            cross(g, cx, cy, 9).stroke({
              width: 3,
              color: PALETTE.ink,
              alpha: 1 - t * 0.5,
              cap: 'round',
            });
            continue;
          }
          const [ax, ay] = center(map, side, e.from);
          const [bx, by] = center(map, side, e.target);
          // Éclat au départ, traçante, puis impact (éclats) ou tir manqué (poussière).
          if (t < 0.35) {
            const flash = 1 - t / 0.35;
            star(g, ax, ay, 10 + 10 * flash)
              .fill({ color: PALETTE.muzzle, alpha: flash })
              .stroke({ width: 1.2, color: PALETTE.ink, alpha: flash * 0.8 });
          }
          const head = Math.min(1, t * 1.5);
          const tail = Math.max(0, t * 1.5 - 0.45);
          g.moveTo(ax + (bx - ax) * tail, ay + (by - ay) * tail)
            .lineTo(ax + (bx - ax) * head, ay + (by - ay) * head)
            .stroke({ width: 3, color: PALETTE.shot, alpha: 0.95, cap: 'round' });
          if (t > 0.62) {
            const burst = (t - 0.62) / 0.38;
            if (e.hit === false) {
              g.circle(bx, by, 6 + 12 * burst)
                .fill({ color: PALETTE.smoke, alpha: 0.8 * (1 - burst) })
                .stroke({ width: 1, color: PALETTE.ink, alpha: 0.5 * (1 - burst) });
            } else {
              for (let k = 0; k < 8; k++) {
                const angle = (k / 8) * Math.PI * 2 + 0.3;
                const r1 = 8 + 10 * burst;
                const r2 = r1 + 7;
                g.moveTo(bx + Math.cos(angle) * r1, by + Math.sin(angle) * r1).lineTo(
                  bx + Math.cos(angle) * r2,
                  by + Math.sin(angle) * r2,
                );
              }
              g.stroke({ width: 2.2, color: PALETTE.shot, alpha: 1 - burst, cap: 'round' });
            }
          }
        }
        break;
      case 'damage':
        if (this.fxText.children.length === 0) {
          for (const e of step.events) {
            const text = new Text({
              text: `−${e.amount}`,
              style: {
                fontFamily: FONT_MONO,
                fontSize: 17,
                fontWeight: '600',
                fill: PALETTE.shot,
                stroke: { color: PALETTE.paper, width: 4, join: 'round' },
              },
            });
            text.anchor.set(0.5);
            const [cx, cy] = center(map, side, e.at);
            text.position.set(cx, cy - 24);
            this.fxText.addChild(text);
          }
        }
        for (const text of this.fxText.children) {
          text.alpha = 1 - t * 0.5;
          text.y -= 0.5;
        }
        break;
      case 'deaths':
        for (const e of step.events) {
          if (!e.at) continue;
          const [cx, cy] = center(map, side, e.at);
          g.circle(cx, cy, 18 + 10 * t).stroke({ width: 2.5, color: PALETTE.shot, alpha: 1 - t });
          cross(g, cx, cy, 15).stroke({ width: 3.5, color: PALETTE.ink, alpha: t, cap: 'square' });
        }
        break;
      case 'captures':
        for (const e of step.events) {
          const zone = this.scene?.view.objectives.find((o) => o.id === e.zone);
          const mine = e.side === side;
          const area = (zone?.cells ?? []).map((c) => toScreen(map, side, c));
          for (const [sx, sy] of area) {
            g.rect(sx * CELL, sy * CELL, CELL, CELL).fill({
              color: mine ? PALETTE.mine : PALETTE.enemy,
              alpha: 0.45 * (1 - t),
            });
          }
          outline(g, area, -4 * t);
          g.stroke({ width: 3, color: mine ? PALETTE.mineInk : PALETTE.enemyInk, alpha: 1 - t });
        }
        break;
      case 'moves':
        break;
    }
  }
}

// --- Fonctions de dessin et de géométrie -----------------------------------------------------

function topLeft(map: GameMap, side: Side, cell: Cell): [number, number] {
  const [sx, sy] = toScreen(map, side, cell);
  return [sx * CELL, sy * CELL];
}

function center(map: GameMap, side: Side, cell: Cell): [number, number] {
  const [px, py] = topLeft(map, side, cell);
  return [px + CELL / 2, py + CELL / 2];
}

/** Coin haut-gauche, à l'écran, d'une zone d'objectif. */
function zoneCorner(map: GameMap, side: Side, cells: readonly Cell[]): [number, number] {
  let x = Infinity;
  let y = Infinity;
  for (const cell of cells) {
    const [px, py] = topLeft(map, side, cell);
    x = Math.min(x, px);
    y = Math.min(y, py);
  }
  return [x, y];
}

/** Contour en tirets d'un ensemble de cases (zones de compétence). */
function dashedOutline(
  g: Graphics,
  cells: readonly (readonly [number, number])[],
  inset: number,
): void {
  const keys = new Set(cells.map(([x, y]) => `${x},${y}`));
  const has = (x: number, y: number) => keys.has(`${x},${y}`);
  for (const [x, y] of cells) {
    const l = x * CELL + inset;
    const r = (x + 1) * CELL - inset;
    const t = y * CELL + inset;
    const b = (y + 1) * CELL - inset;
    const left = has(x - 1, y) ? x * CELL : l;
    const right = has(x + 1, y) ? (x + 1) * CELL : r;
    const top = has(x, y - 1) ? y * CELL : t;
    const bottom = has(x, y + 1) ? (y + 1) * CELL : b;
    if (!has(x, y - 1)) dashed(g, left, t, right, t, 6, 4);
    if (!has(x, y + 1)) dashed(g, left, b, right, b, 6, 4);
    if (!has(x - 1, y)) dashed(g, l, top, l, bottom, 6, 4);
    if (!has(x + 1, y)) dashed(g, r, top, r, bottom, 6, 4);
  }
}

/**
 * Tampon « OBJ A » posé dans le coin de la zone. Le camp qui la tient y figure par sa forme
 * (rectangle ou losange), dans le tampon : on ne la confond pas avec une unité.
 */
function zoneStamp(id: string, mine: boolean | null, ink: number, x: number, y: number) {
  const stamp = new Container();
  const label = new Text({
    text: t('board.zone.stamp', { id }),
    style: {
      fontFamily: FONT_LABEL,
      fontSize: 13,
      fontWeight: '700',
      letterSpacing: 0.6,
      fill: ink,
    },
  });
  label.position.set(5, 0.5);
  const width = Math.ceil(label.width) + 10 + (mine === null ? 0 : 14);
  const bg = new Graphics();
  bg.rect(0, 0, width, 17).fill(PALETTE.paper).stroke({ width: 1.5, color: ink });
  if (mine !== null) {
    const mx = width - 10;
    if (mine) {
      bg.rect(mx - 5, 4.5, 10, 7)
        .fill(PALETTE.mine)
        .stroke({ width: 1.2, color: PALETTE.ink });
    } else {
      diamond(bg, mx, 8, 5).fill(PALETTE.enemy).stroke({ width: 1.2, color: PALETTE.ink });
    }
  }
  stamp.addChild(bg, label);
  stamp.position.set(x + 9, y + 9);
  return stamp;
}

/** Nuage de fumée sur une case, à l'opacité `t` (0 à 1) : bouffées grises cernées d'encre. */
function smokeCell(g: Graphics, px: number, py: number, t: number): void {
  g.rect(px, py, CELL, CELL).fill({ color: PALETTE.smoke, alpha: 0.45 * t });
  const puffs: [number, number, number][] = [
    [14, 16, 9],
    [31, 14, 8],
    [24, 27, 11],
    [12, 34, 7],
    [36, 33, 8],
  ];
  for (const [dx, dy, r] of puffs) {
    g.circle(px + dx, py + dy, r)
      .fill({ color: PALETTE.smoke, alpha: 0.9 * t })
      .stroke({ width: 1, color: PALETTE.ink, alpha: 0.45 * t });
  }
}

/** Jauge de vie sous le cadre ; une unité hors de combat est barrée d'une croix. */
function drawHp(g: Graphics, token: Token): void {
  g.clear();
  if (token.down) {
    cross(g, 0, 0, 14).stroke({ width: 3, color: PALETTE.ink, cap: 'square' });
    return;
  }
  const width = 30;
  // Sous le rectangle ; sur la pointe basse du losange, qui laisse la place.
  const y = token.mine ? frameBottom(true) + 3 : frameBottom(false) - 1;
  const ratio = Math.max(0, Math.min(1, token.hp / token.maxHp));
  const color = ratio > 0.5 ? PALETTE.hpHigh : ratio > 0.25 ? PALETTE.hpMid : PALETTE.hpLow;
  g.rect(-width / 2, y, width, 5)
    .fill(PALETTE.paper)
    .stroke({ width: 1, color: PALETTE.ink });
  if (ratio > 0) g.rect(-width / 2 + 1, y + 1, (width - 2) * ratio, 3).fill(color);
}

function tokensOf(view: PlayerView, map: GameMap, side: Side): Map<string, Token> {
  const out = new Map<string, Token>();
  for (const unit of [...view.myUnits, ...view.visibleEnemies]) {
    const [x, y] = center(map, side, unit.pos);
    out.set(unit.id, {
      id: unit.id,
      mine: unit.side === side,
      cls: unit.cls,
      x,
      y,
      hp: unit.hp,
      maxHp: UNIT_STATS[unit.cls].maxHp,
      alpha: 1,
      down: false,
    });
  }
  return out;
}

function cloneTokens(tokens: Map<string, Token>): Map<string, Token> {
  return new Map([...tokens].map(([id, t]) => [id, { ...t }]));
}

/** Applique une étape aux jetons affichés, à `t` ∈ [0, 1] de son déroulement. */
function applyStep(
  tokens: Map<string, Token>,
  map: GameMap,
  side: Side,
  step: Step,
  t: number,
): void {
  switch (step.kind) {
    case 'moves':
      for (const e of step.events) {
        if (e.type === 'blocked') {
          const token = tokens.get(e.unitId);
          if (token && t < 1) token.x += Math.sin(t * Math.PI * 6) * 3 * (1 - t);
          continue;
        }
        const points = [...(e.from ? [e.from] : []), ...e.path];
        if (points.length === 0) points.push(e.to);
        // Une unité ennemie qui sort du brouillard apparaît au début du trajet visible.
        const token = tokens.get(e.unitId) ?? newToken(e.unitId, map, side, points[0] as Cell);
        if (!token) continue;
        tokens.set(e.unitId, token);
        const [x, y] = along(map, side, points, t);
        token.x = x;
        token.y = y;
        if (!e.from) token.alpha = Math.min(1, t * 2);
        if (t >= 1 && !sameCell(points[points.length - 1] as Cell, e.to)) {
          [token.x, token.y] = center(map, side, e.to);
        }
      }
      break;
    case 'damage':
      for (const e of step.events) {
        const token = tokens.get(e.unitId);
        if (!token) continue;
        if (t >= 0.5) token.hp = e.hp;
      }
      break;
    case 'deaths':
      for (const e of step.events) {
        const token = tokens.get(e.unitId);
        if (!token) continue;
        token.alpha = 1 - 0.55 * t;
        if (t >= 1) {
          token.down = true;
          token.hp = 0;
        }
      }
      break;
    case 'abilities':
    case 'shots':
    case 'captures':
      break;
  }
}

function newToken(unitId: string, map: GameMap, side: Side, at: Cell): Token | null {
  const cls = unitClassOf(unitId);
  const unitSide = unitSideOf(unitId);
  if (!cls || !unitSide) return null;
  const [x, y] = center(map, side, at);
  const maxHp = UNIT_STATS[cls].maxHp;
  return {
    id: unitId,
    mine: unitSide === side,
    cls,
    x,
    y,
    hp: maxHp,
    maxHp,
    alpha: 0,
    down: false,
  };
}

/** Position le long d'un trajet de cases, à `t` ∈ [0, 1]. */
function along(map: GameMap, side: Side, points: readonly Cell[], t: number): [number, number] {
  const first = points[0] as Cell;
  if (points.length === 1 || t <= 0) return center(map, side, first);
  const last = points[points.length - 1] as Cell;
  if (t >= 1) return center(map, side, last);
  const pos = t * (points.length - 1);
  const i = Math.floor(pos);
  const [ax, ay] = center(map, side, points[i] as Cell);
  const [bx, by] = center(map, side, points[i + 1] as Cell);
  const f = pos - i;
  return [ax + (bx - ax) * f, ay + (by - ay) * f];
}
