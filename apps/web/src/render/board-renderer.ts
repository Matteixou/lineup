// Sans `unsafe-eval` dans la CSP, PixiJS doit utiliser ses shaders précompilés.
import 'pixi.js/unsafe-eval';
import {
  Application,
  Container,
  Graphics,
  Rectangle,
  Text,
  type FederatedPointerEvent,
} from 'pixi.js';
import {
  UNIT_STATS,
  sameCell,
  type Cell,
  type GameMap,
  type PlayerView,
  type Side,
  type UnitClass,
} from '@lineup/engine';
import type { Animation } from '../game/match-state';
import type { BoardScene, OrderMark } from '../game/scene';
import { buildTimeline, type Step } from '../game/timeline';
import { classLetter, fromScreen, toScreen, unitClassOf, unitSideOf } from '../game/units';
import { CELL, PALETTE } from './palette';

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
  hp: Graphics;
  label: Text;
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
 * Rendu WebGL du plateau (PixiJS 8). Il ne connaît ni le réseau ni les règles : il dessine la
 * scène calculée par `buildScene` et joue l'animation d'un tour à partir des événements filtrés.
 */
export class BoardRenderer {
  private readonly terrain = new Graphics();
  private readonly fog = new Graphics();
  private readonly effects = new Graphics();
  private readonly overlay = new Graphics();
  private readonly fx = new Graphics();
  private readonly fxText = new Container();
  private readonly tokens = new Container();
  private readonly sprites = new Map<string, TokenSprite>();
  private readonly zoneLabels = new Container();
  private scene: BoardScene | null = null;
  private terrainKey = '';
  private playing: Playing | null = null;

  private constructor(
    private readonly app: Application,
    private readonly callbacks: BoardCallbacks,
  ) {
    const stage = app.stage;
    stage.addChild(
      this.terrain,
      this.zoneLabels,
      this.effects,
      this.fog,
      this.overlay,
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
  }

  static async create(
    host: HTMLElement,
    size: number,
    callbacks: BoardCallbacks,
  ): Promise<BoardRenderer> {
    const app = new Application();
    await app.init({
      width: size * CELL,
      height: size * CELL,
      background: PALETTE.background,
      antialias: true,
      resolution: Math.min(2, globalThis.devicePixelRatio || 1),
      autoDensity: true,
      preference: 'webgl',
    });
    app.stage.hitArea = new Rectangle(0, 0, size * CELL, size * CELL);
    app.canvas.setAttribute('aria-hidden', 'true');
    host.appendChild(app.canvas);
    return new BoardRenderer(app, callbacks);
  }

  destroy(): void {
    this.playing = null;
    this.app.destroy({ removeView: true }, { children: true });
  }

  /** Dessine la scène. Pendant une animation, seuls le terrain et le brouillard suivent. */
  render(scene: BoardScene): void {
    this.scene = scene;
    this.drawTerrain(scene.map, scene.side, scene.view);
    this.drawFog(scene.map, scene.side, scene.view);
    this.drawEffects(scene.map, scene.side, scene.view);
    if (this.playing) return;
    this.drawOverlay(scene);
    this.syncTokens(tokensOf(scene.view, scene.map, scene.side), scene.selected);
  }

  /** Joue l'animation d'un tour (F12), puis appelle `onDone`. */
  play(animation: Animation, map: GameMap, side: Side, onDone: () => void): void {
    const steps = buildTimeline(animation.events);
    this.overlay.clear();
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
  }

  /** Interrompt l'animation sans rappeler `onDone` (l'appelant l'a déjà passée). */
  stop(): void {
    if (!this.playing) return;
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

  // --- Terrain, brouillard, effets -------------------------------------------------------------

  private drawTerrain(map: GameMap, side: Side, view: PlayerView): void {
    const control = view.objectives.map((o) => o.controlledBy ?? '-').join('');
    const key = `${map.id}:${map.version}:${side}:${control}`;
    if (key === this.terrainKey) return;
    this.terrainKey = key;
    const g = this.terrain;
    g.clear();
    g.rect(0, 0, map.width * CELL, map.height * CELL).fill(PALETTE.floor);
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        const [px, py] = topLeft(map, side, [x, y]);
        const tile = map.tiles[y]?.[x];
        if (tile === '#') {
          g.rect(px + 2, py + 2, CELL - 2, CELL - 2).fill(PALETTE.wallShadow);
          g.rect(px, py, CELL - 2, CELL - 2).fill(PALETTE.wall);
          g.rect(px, py, CELL - 2, 3).fill(PALETTE.wallLight);
          g.rect(px, py, 3, CELL - 2).fill(PALETTE.wallLight);
        } else if (tile === '+') {
          g.roundRect(px + 7, py + 10, CELL - 14, CELL - 20, 6).fill(PALETTE.cover);
          g.rect(px + 10, py + CELL / 2 - 1, CELL - 20, 2).fill(PALETTE.coverLine);
        }
      }
    }
    // Quadrillage discret.
    for (let i = 0; i <= map.width; i++) {
      g.moveTo(i * CELL, 0).lineTo(i * CELL, map.height * CELL);
    }
    for (let i = 0; i <= map.height; i++) {
      g.moveTo(0, i * CELL).lineTo(map.width * CELL, i * CELL);
    }
    g.stroke({ width: 1, color: PALETTE.grid, alpha: 0.9 });

    this.zoneLabels.removeChildren().forEach((c) => {
      c.destroy();
    });
    for (const zone of view.objectives) {
      for (const cell of zone.cells) {
        const [px, py] = topLeft(map, side, cell);
        g.rect(px + 1, py + 1, CELL - 2, CELL - 2).fill({ color: PALETTE.objective, alpha: 0.13 });
        g.rect(px + 3, py + 3, CELL - 6, CELL - 6).stroke({
          width: 2,
          color: PALETTE.objective,
          alpha: 0.75,
        });
      }
      const [lx, ly] = zoneCorner(map, side, zone.cells);
      const label = new Text({
        text: zone.id,
        style: {
          fontFamily: 'system-ui, sans-serif',
          fontSize: 13,
          fontWeight: '700',
          fill: PALETTE.objective,
        },
      });
      label.position.set(lx + 6, ly + 4);
      this.zoneLabels.addChild(label);
      if (zone.controlledBy) {
        const mine = zone.controlledBy === side;
        const cx = lx + CELL * 2 - 14;
        const cy = ly + 14;
        const color = mine ? PALETTE.mine : PALETTE.enemy;
        if (mine) g.circle(cx, cy, 7).fill(color).stroke({ width: 2, color: PALETTE.ink });
        else diamond(g, cx, cy, 8).fill(color).stroke({ width: 2, color: PALETTE.ink });
      }
    }
  }

  private drawFog(map: GameMap, side: Side, view: PlayerView): void {
    const g = this.fog;
    g.clear();
    const visible = new Set(view.visibleCells.map((c) => c[1] * map.width + c[0]));
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        if (visible.has(y * map.width + x)) continue;
        const [px, py] = topLeft(map, side, [x, y]);
        g.rect(px, py, CELL, CELL);
      }
    }
    g.fill({ color: PALETTE.fog, alpha: 0.58 });
  }

  private drawEffects(map: GameMap, side: Side, view: PlayerView): void {
    const g = this.effects;
    g.clear();
    for (const effect of view.effects) {
      for (const cell of effect.cells) {
        const [px, py] = topLeft(map, side, cell);
        if (effect.kind === 'smoke') {
          g.rect(px, py, CELL, CELL).fill({ color: PALETTE.smoke, alpha: 0.35 });
          g.circle(px + 16, py + 18, 11).fill({ color: PALETTE.smoke, alpha: 0.45 });
          g.circle(px + 31, py + 28, 13).fill({ color: PALETTE.smoke, alpha: 0.45 });
        } else {
          g.rect(px + 4, py + 4, CELL - 8, CELL - 8).stroke({
            width: 2,
            color: PALETTE.reveal,
            alpha: 0.8,
          });
        }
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
          color: PALETTE.light,
          alpha: 0.07,
        });
        g.circle(cx, cy, 4).fill({ color: PALETTE.light, alpha: 0.55 });
      } else if (scene.mode === 'shoot') {
        g.circle(cx, cy, 13).stroke({ width: 2, color: PALETTE.light, alpha: 0.45 });
      } else {
        g.rect(cx - 17, cy - 17, 34, 34).stroke({ width: 2, color: PALETTE.light, alpha: 0.4 });
      }
    }
    for (const mark of scene.orders) this.drawMark(g, map, side, mark, 0.95);
    const preview = scene.preview;
    if (preview) {
      if (preview.mark) this.drawMark(g, map, side, preview.mark, 0.5);
      else if (scene.editable) {
        const [cx, cy] = center(map, side, preview.cell);
        g.moveTo(cx - 8, cy - 8)
          .lineTo(cx + 8, cy + 8)
          .moveTo(cx + 8, cy - 8)
          .lineTo(cx - 8, cy + 8);
        g.stroke({ width: 3, color: PALETTE.light, alpha: 0.55 });
      }
    }
    if (scene.cursor) {
      const [px, py] = topLeft(map, side, scene.cursor);
      g.rect(px + 1.5, py + 1.5, CELL - 3, CELL - 3).stroke({ width: 3, color: PALETTE.light });
    }
  }

  private drawMark(g: Graphics, map: GameMap, side: Side, mark: OrderMark, alpha: number): void {
    const [fx, fy] = center(map, side, mark.from);
    if (mark.kind === 'move' || mark.kind === 'sprint') {
      g.moveTo(fx, fy);
      for (const cell of mark.path) {
        const [x, y] = center(map, side, cell);
        g.lineTo(x, y);
      }
      g.stroke({ width: mark.kind === 'sprint' ? 5 : 3, color: PALETTE.mine, alpha });
      const end = mark.path[mark.path.length - 1];
      if (end) {
        const [ex, ey] = center(map, side, end);
        g.circle(ex, ey, 9).stroke({ width: 3, color: PALETTE.mine, alpha });
      }
      return;
    }
    if (!mark.target) return;
    const [tx, ty] = center(map, side, mark.target);
    if (mark.kind === 'shoot') {
      g.moveTo(fx, fy)
        .lineTo(tx, ty)
        .stroke({ width: 2, color: PALETTE.light, alpha: alpha * 0.8 });
      g.circle(tx, ty, 12).stroke({ width: 2, color: PALETTE.light, alpha });
      g.moveTo(tx - 17, ty)
        .lineTo(tx - 7, ty)
        .moveTo(tx + 7, ty)
        .lineTo(tx + 17, ty);
      g.moveTo(tx, ty - 17)
        .lineTo(tx, ty - 7)
        .moveTo(tx, ty + 7)
        .lineTo(tx, ty + 17);
      g.stroke({ width: 2, color: PALETTE.light, alpha });
      return;
    }
    const color = mark.kind === 'reveal' ? PALETTE.reveal : PALETTE.smoke;
    g.moveTo(fx, fy)
      .lineTo(tx, ty)
      .stroke({ width: 2, color, alpha: alpha * 0.7 });
    for (const cell of mark.area) {
      const [px, py] = topLeft(map, side, cell);
      g.rect(px + 2, py + 2, CELL - 4, CELL - 4)
        .fill({ color, alpha: alpha * 0.18 })
        .stroke({ width: 2, color, alpha });
    }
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
        sprite.body.tint = token.down ? 0x777777 : 0xffffff;
      }
      sprite.root.position.set(token.x, token.y);
      sprite.root.alpha = token.alpha;
      sprite.root.scale.set(token.id === selected ? 1.1 : 1);
    }
    this.drawSelection(tokens, selected);
  }

  private drawSelection(tokens: Map<string, Token>, selected: string | null): void {
    const token = selected ? tokens.get(selected) : undefined;
    if (!token || this.playing) return;
    this.overlay.circle(token.x, token.y, 22).stroke({ width: 3, color: PALETTE.light });
  }

  private createSprite(token: Token): TokenSprite {
    const root = new Container();
    const body = new Graphics();
    const color = token.mine ? PALETTE.mine : PALETTE.enemy;
    if (token.mine) body.circle(0, 0, 16).fill(color).stroke({ width: 2, color: PALETTE.ink });
    else diamond(body, 0, 0, 19).fill(color).stroke({ width: 2, color: PALETTE.ink });
    const label = new Text({
      text: classLetter(token.cls),
      style: {
        fontFamily: 'system-ui, sans-serif',
        fontSize: 16,
        fontWeight: '800',
        fill: PALETTE.ink,
      },
    });
    label.anchor.set(0.5);
    label.position.set(0, 1);
    const hp = new Graphics();
    root.addChild(body, label, hp);
    drawHp(hp, token);
    return { root, body, hp, label, drawnHp: token.hp, drawnDown: token.down };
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
    this.playing = null;
    this.clearFx();
    p.onDone();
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
                ? PALETTE.smoke
                : PALETTE.light;
          for (const cell of e.cells) {
            const [px, py] = topLeft(map, side, cell);
            g.rect(px + 2, py + 2, CELL - 4, CELL - 4).fill({ color, alpha: 0.45 * t });
          }
          if (e.from) {
            const [cx, cy] = center(map, side, e.from);
            g.circle(cx, cy, 14 + 18 * t).stroke({ width: 3, color, alpha: 1 - t });
          }
        }
        break;
      case 'shots':
        for (const e of step.events) {
          if (e.type === 'blocked') {
            const [cx, cy] = center(map, side, e.at);
            g.moveTo(cx - 10, cy - 10)
              .lineTo(cx + 10, cy + 10)
              .moveTo(cx + 10, cy - 10)
              .lineTo(cx - 10, cy + 10);
            g.stroke({ width: 3, color: PALETTE.light, alpha: 1 - t * 0.5 });
            continue;
          }
          const [ax, ay] = center(map, side, e.from);
          const [bx, by] = center(map, side, e.target);
          const head = Math.min(1, t * 1.4);
          g.moveTo(ax, ay)
            .lineTo(ax + (bx - ax) * head, ay + (by - ay) * head)
            .stroke({ width: 2, color: PALETTE.light, alpha: 0.85 });
          if (t > 0.7) {
            const burst = (t - 0.7) / 0.3;
            const color = e.hit === false ? PALETTE.smoke : PALETTE.objective;
            g.circle(bx, by, 6 + 12 * burst).fill({ color, alpha: 0.8 * (1 - burst) });
          }
        }
        break;
      case 'damage':
        if (this.fxText.children.length === 0) {
          for (const e of step.events) {
            const text = new Text({
              text: `−${e.amount}`,
              style: {
                fontFamily: 'system-ui, sans-serif',
                fontSize: 18,
                fontWeight: '800',
                fill: PALETTE.light,
                stroke: { color: PALETTE.ink, width: 4 },
              },
            });
            text.anchor.set(0.5);
            const [cx, cy] = center(map, side, e.at);
            text.position.set(cx, cy - 20);
            this.fxText.addChild(text);
          }
        }
        for (const text of this.fxText.children) {
          text.alpha = 1 - t * 0.6;
          text.y -= 0.4;
        }
        break;
      case 'deaths':
        for (const e of step.events) {
          if (!e.at) continue;
          const [cx, cy] = center(map, side, e.at);
          g.moveTo(cx - 14, cy - 14)
            .lineTo(cx + 14, cy + 14)
            .moveTo(cx + 14, cy - 14)
            .lineTo(cx - 14, cy + 14);
          g.stroke({ width: 4, color: PALETTE.light, alpha: t });
        }
        break;
      case 'captures':
        for (const e of step.events) {
          const zone = this.scene?.view.objectives.find((o) => o.id === e.zone);
          const color = e.side === side ? PALETTE.mine : PALETTE.enemy;
          for (const cell of zone?.cells ?? []) {
            const [px, py] = topLeft(map, side, cell);
            g.rect(px + 2, py + 2, CELL - 4, CELL - 4).fill({ color, alpha: 0.5 * (1 - t) });
          }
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

function diamond(g: Graphics, cx: number, cy: number, r: number): Graphics {
  return g.poly([cx, cy - r, cx + r, cy, cx, cy + r, cx - r, cy]);
}

function drawHp(g: Graphics, token: Token): void {
  g.clear();
  if (token.down) return;
  const width = 34;
  const ratio = Math.max(0, Math.min(1, token.hp / token.maxHp));
  g.rect(-width / 2, 20, width, 6).fill(PALETTE.hpBack);
  g.rect(-width / 2 + 1, 21, (width - 2) * ratio, 4).fill(PALETTE.light);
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
