import { useId } from 'react';
import type { UnitClass } from '@lineup/engine';
import { GAME_ICONS, type GameIconName } from '../assets/game-icons';
import { t } from '../i18n';

/**
 * Icônes de game-icons.net (CC BY 3.0, crédit dans le pied de page) et symboles de la carte.
 * Couleurs par attributs de présentation ou `currentColor` : aucun style inline, conformément
 * à la CSP. Toujours décoratifs (`aria-hidden`) : le texte voisin porte le sens.
 */
export type IconName = Exclude<GameIconName, UnitClass | 'objective'>;

function GameIcon({ name, className }: { name: GameIconName; className: string }) {
  return (
    <svg className={className} viewBox="0 0 512 512" aria-hidden="true" focusable="false">
      <path fill="currentColor" d={GAME_ICONS[name]} />
    </svg>
  );
}

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return <GameIcon name={name} className={className ? `icon ${className}` : 'icon'} />;
}

/** Silhouette d'une classe, la même que dans les cadres du plateau (render/board-renderer.ts). */
export function Emblem({ cls }: { cls: UnitClass }) {
  return <GameIcon name={cls} className="emblem" />;
}

/**
 * Symbole d'une unité, comme sur le plateau : cadre rectangulaire bleu (vous) ou losange
 * orange (adversaire), silhouette de la classe au centre.
 */
export function UnitToken({
  cls,
  mine = true,
  down = false,
}: {
  cls: UnitClass;
  mine?: boolean;
  down?: boolean;
}) {
  return (
    <span className={`token ${mine ? 'mine' : 'enemy'}${down ? ' down' : ''}`} aria-hidden="true">
      <Emblem cls={cls} />
    </span>
  );
}

/** Marque du jeu : un cadre ami et un losange ennemi face à face, de part et d'autre d'une ligne. */
export function Logo() {
  return (
    <svg className="logo-mark" viewBox="0 0 44 24" aria-hidden="true" focusable="false">
      <rect x="1" y="6" width="17" height="12" fill="#5fb0ff" />
      <path d="M22 2v20" stroke="#ece5d3" strokeWidth="2" />
      <path d="M34.5 3.5 43 12l-8.5 8.5L26 12Z" fill="#ff9f43" />
    </svg>
  );
}

const PAPER = '#eee5cf';
const INK = '#2b2a26';
const OCHRE = '#8a5a0e';
const CELL = 48;

/** Cadre d'unité de la mini-carte, centré en (x, y). */
function MapUnit({ x, y, cls, mine }: { x: number; y: number; cls: UnitClass; mine: boolean }) {
  const scale = 23 / 512;
  const bar = mine ? 15 : 18;
  return (
    <g transform={`translate(${x} ${y})`}>
      {mine ? (
        <rect x="-18" y="-12" width="36" height="24" fill="#5fb0ff" stroke={INK} strokeWidth="2" />
      ) : (
        <path d="M0-19 19 0 0 19-19 0Z" fill="#ff9f43" stroke={INK} strokeWidth="2" />
      )}
      <path transform={`translate(-11.5 -11.5) scale(${scale})`} fill={INK} d={GAME_ICONS[cls]} />
      <rect x="-15" y={bar} width="30" height="5" fill={PAPER} stroke={INK} />
      <rect x="-14" y={bar + 1} width="28" height="3" fill="#3e7d3a" />
    </g>
  );
}

/** Extrait de carte d'état-major, décoratif, pour l'écran de connexion. */
export function BoardArt() {
  const id = useId();
  const hatch = `${id}-hatch`;
  const fog = `${id}-fog`;
  const zone = `${id}-zone`;
  const buildings: [number, number][] = [
    [1, 1],
    [1, 2],
    [4, 0],
    [0, 4],
    [1, 4],
  ];
  return (
    <svg className="board-art" viewBox="0 0 288 240" aria-hidden="true" focusable="false">
      <defs>
        <pattern id={hatch} width="5" height="5" patternUnits="userSpaceOnUse">
          <path d="M-1 6 6-1M-1 1 1-1M4 6 6 4" stroke={INK} strokeOpacity="0.55" />
        </pattern>
        <pattern id={fog} width="7" height="7" patternUnits="userSpaceOnUse">
          <rect width="7" height="7" fill={INK} fillOpacity="0.2" />
          <path d="M-1 8 8-1M-1 1 1-1M6 8 8 6" stroke={INK} strokeOpacity="0.3" />
        </pattern>
        <pattern id={zone} width="9" height="9" patternUnits="userSpaceOnUse">
          <path d="M-1 10 10-1M-1 1 1-1M8 10 10 8" stroke={OCHRE} strokeOpacity="0.3" />
        </pattern>
      </defs>
      <rect width="288" height="240" fill={PAPER} />
      {/* Relief : courbes de niveau, les maîtresses plus épaisses. */}
      <g fill="none" stroke="#9a6a3a" strokeOpacity="0.45">
        <path d="M-10 150C40 120 90 138 120 170S170 236 196 250" />
        <path d="M-10 172C30 150 74 160 100 186S140 240 160 252" />
        <path d="M-10 196C22 182 52 190 72 210S100 246 112 254" strokeWidth="1.8" />
        <path d="M-10 128C52 92 110 112 144 150S196 230 232 252" />
        <path d="M150-10C170 26 214 42 298 30" />
        <path d="M120-10C140 44 206 70 298 58" strokeWidth="1.8" />
        <path d="M96-10C110 60 200 100 298 88" />
      </g>
      <g stroke={INK} strokeOpacity="0.2">
        {Array.from({ length: 5 }, (_, i) => (
          <path key={`v${i}`} d={`M${(i + 1) * CELL} 0v240`} />
        ))}
        {Array.from({ length: 4 }, (_, i) => (
          <path key={`h${i}`} d={`M0 ${(i + 1) * CELL}h288`} />
        ))}
      </g>
      <rect x="240" y="0" width="48" height="240" fill={`url(#${fog})`} />
      <rect x="146" y="98" width="92" height="92" fill={OCHRE} fillOpacity="0.12" />
      <rect x="146" y="98" width="92" height="92" fill={`url(#${zone})`} />
      <rect x="146" y="98" width="92" height="92" fill="none" stroke={OCHRE} strokeWidth="2.5" />
      <rect x="150" y="102" width="84" height="84" fill="none" stroke={OCHRE} strokeWidth="1" />
      <g transform="translate(155 107)">
        <rect width="40" height="17" fill={PAPER} stroke={OCHRE} strokeWidth="1.5" />
        <text
          x="20"
          y="13"
          fill={OCHRE}
          fontFamily="'Barlow Condensed', sans-serif"
          fontSize="13"
          fontWeight="700"
          textAnchor="middle"
        >
          {t('board.zone.stamp', { id: 'B' })}
        </text>
      </g>
      {buildings.map(([x, y]) => (
        <g key={`${x}-${y}`}>
          <rect x={x * CELL} y={y * CELL} width={CELL} height={CELL} fill="#9c927c" />
          <rect x={x * CELL} y={y * CELL} width={CELL} height={CELL} fill={`url(#${hatch})`} />
        </g>
      ))}
      <g fill="none" stroke={INK} strokeWidth="2">
        <path d="M49 49h46v94H49Z" />
        <path d="M193 1h46v46h-46Z" />
        <path d="M1 193h94v46H1Z" />
      </g>
      {[9, 19, 29, 39].map((x) => (
        <circle key={`b${x}`} cx={144 + x} cy={29} r="5.5" fill="#7d8c4a" stroke={INK} />
      ))}
      {[14, 24, 34].map((x) => (
        <circle key={`t${x}`} cx={144 + x} cy={20} r="5" fill="#7d8c4a" stroke={INK} />
      ))}
      {/* Ordre de mouvement : flèche de manœuvre vers l'objectif. */}
      <path
        d="M72 168H118V128"
        fill="none"
        stroke={PAPER}
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M72 168H118V128"
        fill="none"
        stroke="#1f5fa8"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M118 112 125 130 118 126 111 130Z" fill="#1f5fa8" stroke={PAPER} strokeWidth="1.5" />
      <MapUnit x={72} y={168} cls="assault" mine />
      <MapUnit x={24} y={120} cls="scout" mine />
      <MapUnit x={216} y={72} cls="sentinel" mine={false} />
      <rect x="1" y="1" width="286" height="238" fill="none" stroke={INK} strokeWidth="2" />
    </svg>
  );
}
