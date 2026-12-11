import { UNIT_CLASSES, UNIT_STATS } from '@lineup/engine';
import type { MatchState } from '../../game/match-state';
import type { Mode } from '../../game/planner';
import { abilityName, classLetter, className, cooldownLeft } from '../../game/units';
import { t } from '../../i18n';
import { orderText } from './describe';

interface UnitPanelProps {
  match: MatchState;
  onSelect: (unitId: string) => void;
  onMode: (mode: Mode) => void;
  onHold: () => void;
}

/** Vos unités et leurs ordres, en HTML : le reflet accessible du plateau. */
export function UnitPanel({ match, onSelect, onMode, onHold }: UnitPanelProps) {
  const view = match.view;
  if (!view) return null;
  const editable = match.phase === 'planning' && !match.locked.mine;
  const selected = view.myUnits.find((u) => u.id === match.selected) ?? null;
  const cooldown = selected ? cooldownLeft(selected, match.turn) : 0;
  const ability = selected ? UNIT_STATS[selected.cls].ability : null;

  let help: string;
  if (!selected) help = t('match.selectUnit');
  else if (match.mode === 'ability')
    help = cooldown > 0 ? t('mode.help.cooldown') : t(`mode.help.${ability ?? 'sprint'}`);
  else help = t(match.mode === 'move' ? 'mode.help.move' : 'mode.help.shoot');

  return (
    <section className="panel unit-panel" aria-labelledby="units-title">
      <h2 id="units-title">{t('match.units')}</h2>
      <ol className="units">
        {UNIT_CLASSES.map((cls, i) => {
          const unit = view.myUnits.find((u) => u.cls === cls);
          const isSelected = unit !== undefined && unit.id === match.selected;
          const stats = UNIT_STATS[cls];
          return (
            <li key={cls} className={`unit${isSelected ? ' selected' : ''}${unit ? '' : ' down'}`}>
              <button
                type="button"
                className="unit-button"
                aria-pressed={isSelected}
                disabled={!unit}
                onClick={() => {
                  if (unit) onSelect(unit.id);
                }}
              >
                <span className="token mine" aria-hidden="true">
                  {classLetter(cls)}
                </span>
                <span className="unit-name">{className(cls)}</span>
                <kbd aria-hidden="true">{i + 1}</kbd>
              </button>
              {unit ? (
                <div className="unit-details">
                  <p className="unit-hp">
                    <meter min={0} max={stats.maxHp} value={unit.hp} aria-hidden="true" />
                    {t('unit.hp', { hp: unit.hp, max: stats.maxHp })}
                  </p>
                  <p className="unit-order">
                    {t('match.order.current', {
                      order: orderText(match, unit, match.orders[unit.id]),
                    })}
                  </p>
                  <p className="muted">
                    {cooldownLeft(unit, match.turn) > 0
                      ? t('unit.ability.cooldown', {
                          ability: abilityName(stats.ability),
                          turns: cooldownLeft(unit, match.turn),
                        })
                      : t('unit.ability.ready', { ability: abilityName(stats.ability) })}
                  </p>
                </div>
              ) : (
                <p className="unit-details muted">{t('unit.dead')}</p>
              )}
            </li>
          );
        })}
      </ol>

      <div className="modes" role="group" aria-label={t('match.orders.mode')}>
        <ModeButton
          mode="move"
          current={match.mode}
          disabled={!editable || !selected}
          onMode={onMode}
          keyHint="D"
        >
          {t('mode.move')}
        </ModeButton>
        <ModeButton
          mode="shoot"
          current={match.mode}
          disabled={!editable || !selected}
          onMode={onMode}
          keyHint="T"
        >
          {t('mode.shoot')}
        </ModeButton>
        <ModeButton
          mode="ability"
          current={match.mode}
          disabled={!editable || !selected || cooldown > 0}
          onMode={onMode}
          keyHint="C"
        >
          {ability ? abilityName(ability) : t('mode.ability')}
        </ModeButton>
        <button
          type="button"
          className="button small"
          disabled={!editable || !selected}
          onClick={onHold}
        >
          {t('mode.hold')} <kbd aria-hidden="true">Suppr</kbd>
        </button>
      </div>
      <p className="hint" id="mode-help">
        {help}
      </p>
    </section>
  );
}

function ModeButton({
  mode,
  current,
  disabled,
  onMode,
  keyHint,
  children,
}: {
  mode: Mode;
  current: Mode;
  disabled: boolean;
  onMode: (mode: Mode) => void;
  keyHint: string;
  children: string;
}) {
  return (
    <button
      type="button"
      className="button small"
      aria-pressed={current === mode}
      disabled={disabled}
      onClick={() => {
        onMode(mode);
      }}
    >
      {children} <kbd aria-hidden="true">{keyHint}</kbd>
    </button>
  );
}
