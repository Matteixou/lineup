import type { Side, TurnEvent, GameMap } from '@lineup/engine';
import { t } from '../i18n';
import { displayCell, unitLabel } from './units';

type EventOf<K extends TurnEvent['type']> = Extract<TurnEvent, { type: K }>;

/** Étapes de l'animation d'un tour, dans l'ordre de la résolution (section 2 du cahier). */
export type Step =
  | { kind: 'abilities'; events: EventOf<'ability'>[] }
  | { kind: 'moves'; events: (EventOf<'moved'> | EventOf<'blocked'>)[] }
  | { kind: 'shots'; events: (EventOf<'shot'> | EventOf<'blocked'>)[] }
  | { kind: 'damage'; events: EventOf<'damaged'>[] }
  | { kind: 'deaths'; events: EventOf<'killed'>[] }
  | { kind: 'captures'; events: EventOf<'captured'>[] };

/** Regroupe les événements filtrés d'un tour en étapes animées l'une après l'autre (F12). */
export function buildTimeline(events: readonly TurnEvent[]): Step[] {
  const steps: Step[] = [
    { kind: 'abilities', events: [] },
    { kind: 'moves', events: [] },
    { kind: 'shots', events: [] },
    { kind: 'damage', events: [] },
    { kind: 'deaths', events: [] },
    { kind: 'captures', events: [] },
  ];
  const [abilities, moves, shots, damage, deaths, captures] = steps as [
    Extract<Step, { kind: 'abilities' }>,
    Extract<Step, { kind: 'moves' }>,
    Extract<Step, { kind: 'shots' }>,
    Extract<Step, { kind: 'damage' }>,
    Extract<Step, { kind: 'deaths' }>,
    Extract<Step, { kind: 'captures' }>,
  ];
  for (const e of events) {
    switch (e.type) {
      case 'ability':
        abilities.events.push(e);
        break;
      case 'moved':
        moves.events.push(e);
        break;
      case 'blocked':
        (e.action === 'move' ? moves : shots).events.push(e);
        break;
      case 'shot':
        shots.events.push(e);
        break;
      case 'damaged':
        damage.events.push(e);
        break;
      case 'killed':
        deaths.events.push(e);
        break;
      case 'captured':
        captures.events.push(e);
        break;
    }
  }
  return steps.filter((s) => s.events.length > 0);
}

/** Phrase du journal pour un événement, du point de vue du joueur `side`. */
export function describeEvent(map: GameMap, side: Side, e: TurnEvent): string {
  const at = (cell: Parameters<typeof displayCell>[2]) => displayCell(map, side, cell);
  switch (e.type) {
    case 'ability': {
      const unit = unitLabel(e.unitId, side);
      if (e.ability === 'sprint') return t('event.ability.sprint', { unit });
      if (e.ability === 'reveal') return t('event.ability.reveal', { unit, ...at(e.target) });
      return e.unitId === null
        ? t('event.ability.smoke.unknown', at(e.target))
        : t('event.ability.smoke', { unit, ...at(e.target) });
    }
    case 'moved':
      return t(e.from === null && e.side !== side ? 'event.movedFromFog' : 'event.moved', {
        unit: unitLabel(e.unitId, side),
        ...at(e.to),
      });
    case 'blocked':
      return t(e.action === 'move' ? 'event.blocked.move' : 'event.blocked.shoot', {
        unit: unitLabel(e.unitId, side),
      });
    case 'shot': {
      const key = e.hit === undefined ? 'event.shot' : e.hit ? 'event.shot.hit' : 'event.shot.miss';
      return t(key, { unit: unitLabel(e.unitId, side), ...at(e.target) });
    }
    case 'damaged':
      return t(e.covered ? 'event.damaged.covered' : 'event.damaged', {
        unit: unitLabel(e.unitId, side),
        amount: e.amount,
        hp: e.hp,
      });
    case 'killed':
      return t('event.killed', { unit: unitLabel(e.unitId, side) });
    case 'captured':
      return t('event.captured', {
        zone: e.zone,
        side: t(e.side === side ? 'event.side.mine' : 'event.side.enemy'),
      });
  }
}
