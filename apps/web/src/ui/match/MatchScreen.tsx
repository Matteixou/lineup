import { UNIT_CLASSES, sameCell, type Cell } from '@lineup/engine';
import { Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { client } from '../../client/game-client';
import { useApp } from '../../client/store';
import { Planner, type Mode } from '../../game/planner';
import { buildScene } from '../../game/scene';
import { unitLabel } from '../../game/units';
import { t } from '../../i18n';
import { LazyBoard } from '../board-loader';
import { Dialog } from '../Dialog';
import { useMediaQuery } from '../hooks';
import { Icon } from '../icons';
import { describeCell, orderText } from './describe';
import { EndDialog } from './EndDialog';
import { EventLog } from './EventLog';
import { Hud } from './Hud';
import { UnitPanel } from './UnitPanel';

const ARROWS: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

const MODE_KEYS: Record<string, Mode> = { d: 'move', t: 'shoot', c: 'ability' };

/** Écran de partie : plateau, ordres, journal et fin (F09 à F16). */
export function MatchScreen() {
  const match = useApp((s) => s.match);
  const [hover, setHover] = useState<Cell | null>(null);
  const [boardFocused, setBoardFocused] = useState(false);
  const [boardReady, setBoardReady] = useState(false);
  const [announce, setAnnounce] = useState('');
  // Indication liée au tour où elle a été donnée : un nouveau tour l'efface.
  const [hintState, setHintState] = useState<{ turn: number; text: string } | null>(null);
  const [forfeitOpen, setForfeitOpen] = useState(false);
  const boardRef = useRef<HTMLDivElement>(null);
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');

  const map = match?.map;
  const view = match?.view ?? null;
  const planner = useMemo(() => (map && view ? new Planner(map, view) : null), [map, view]);
  const focus = hover ?? (boardFocused && match ? match.cursor : null);
  const scene = useMemo(
    () => (match ? buildScene(match, planner, focus, boardFocused) : null),
    [match, planner, focus, boardFocused],
  );

  // Le serveur démarre la partie quand les deux plateaux sont prêts (`match:ready`).
  const needsReady = match !== null && boardReady && !match.ready && match.phase === 'loading';
  useEffect(() => {
    if (needsReady) void client.ready();
  }, [needsReady]);

  if (!match || !map) return null;
  const editable = match.phase === 'planning' && !match.locked.mine;
  const hint = hintState?.turn === match.turn ? hintState.text : null;
  const setHint = (text: string | null) => {
    setHintState(text === null ? null : { turn: match.turn, text });
  };

  function current() {
    return useApp.getState().match;
  }

  function select(unitId: string) {
    client.dispatch({ type: 'select', unitId });
    setHint(null);
  }

  function setMode(mode: Mode) {
    client.dispatch({ type: 'mode', mode });
    setHint(null);
  }

  function hold() {
    const m = current();
    if (!m?.selected || !m.view) return;
    const unit = m.view.myUnits.find((u) => u.id === m.selected);
    if (!unit) return;
    client.dispatch({ type: 'clearOrder', unitId: unit.id });
    setAnnounce(t('match.orderSet', { unit: unitLabel(unit.id, m.side), order: t('order.none') }));
  }

  /** Clic ou Entrée sur une case : choisir une unité ou lui donner un ordre. */
  function applyAt(cell: Cell) {
    const m = current();
    if (!m?.view || !planner) return;
    client.dispatch({ type: 'cursor', cell });
    if (m.phase !== 'planning' || m.locked.mine) return;
    const own = m.view.myUnits.find((u) => sameCell(u.pos, cell));
    const unit = m.view.myUnits.find((u) => u.id === m.selected);
    if (own && own.id !== unit?.id && m.mode !== 'ability') {
      select(own.id);
      return;
    }
    if (!unit) return;
    if (own?.id === unit.id && m.mode === 'move') {
      hold();
      return;
    }
    const result = planner.orderAt(unit, m.mode, cell);
    if (!result.ok) {
      setHint(t('order.invalid', { reason: t(`reject.${result.reason}`) }));
      return;
    }
    client.dispatch({ type: 'order', order: result.order });
    setHint(null);
    setAnnounce(
      t('match.orderSet', {
        unit: unitLabel(unit.id, m.side),
        order: orderText(m, unit, result.order),
      }),
    );
  }

  function onKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, select, dialog')) return;
    const m = current();
    if (!m?.view) return;
    const onBoard = target === boardRef.current;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    const index = ['1', '2', '3'].indexOf(key);
    if (index >= 0) {
      const unit = m.view.myUnits.find((u) => u.cls === UNIT_CLASSES[index]);
      if (unit) select(unit.id);
      e.preventDefault();
      return;
    }
    const mode = MODE_KEYS[key];
    if (mode) {
      setMode(mode);
      e.preventDefault();
      return;
    }
    if (key === 'v') {
      void client.submitOrders();
      e.preventDefault();
      return;
    }
    if (!onBoard) return;
    const arrow = ARROWS[key];
    if (arrow) {
      client.dispatch({ type: 'cursorBy', dx: arrow[0], dy: arrow[1] });
      const moved = current();
      if (moved) setAnnounce(describeCell(moved, moved.cursor));
      e.preventDefault();
      return;
    }
    if (key === 'Enter' || key === ' ') {
      applyAt(m.cursor);
      e.preventDefault();
      return;
    }
    if (key === 'Delete' || key === 'Backspace') {
      hold();
      e.preventDefault();
    }
  }

  const status = (() => {
    if (match.phase === 'loading') return t('match.loading');
    if (match.phase === 'resolving')
      return t('match.resolving', { turn: match.animation?.turn ?? match.turn });
    if (match.phase === 'ended') return '';
    if (match.locked.mine) return t('match.orders.waiting');
    return t(match.locked.opponent ? 'match.opponent.locked' : 'match.opponent.thinking');
  })();

  return (
    <main id="main" className="match" tabIndex={-1} data-side={match.side} onKeyDown={onKeyDown}>
      <h2 className="sr-only">{t('match.board')}</h2>
      <Hud />
      <div className="match-body">
        <div className="board-column">
          <div className="board-frame">
            <ol className="ruler ruler-cols" aria-hidden="true">
              {Array.from({ length: map.width }, (_, i) => (
                <li key={i}>{i + 1}</li>
              ))}
            </ol>
            <ol className="ruler ruler-rows" aria-hidden="true">
              {Array.from({ length: map.height }, (_, i) => (
                <li key={i}>{i + 1}</li>
              ))}
            </ol>
            <div
              ref={boardRef}
              className="board"
              role="application"
              tabIndex={0}
              aria-label={t('match.board')}
              aria-describedby="board-help mode-help"
              onFocus={() => {
                setBoardFocused(true);
                setAnnounce(describeCell(match, match.cursor));
              }}
              onBlur={() => {
                setBoardFocused(false);
              }}
            >
              <Suspense fallback={<p className="board-loading">{t('app.loading')}</p>}>
                <LazyBoard
                  map={map}
                  side={match.side}
                  scene={scene}
                  animation={match.animation}
                  reducedMotion={reducedMotion}
                  onCell={applyAt}
                  onHover={(cell) => {
                    setHover((prev) =>
                      (prev && cell && sameCell(prev, cell)) || prev === cell ? prev : cell,
                    );
                  }}
                  onReady={() => {
                    setBoardReady(true);
                  }}
                  onAnimationDone={() => {
                    client.animationDone();
                  }}
                />
              </Suspense>
              {hint ? (
                <p className="board-toast" role="status">
                  {hint}
                </p>
              ) : null}
            </div>
          </div>
          <p id="board-help" className="sr-only">
            {t('match.board.help')}
          </p>
          <p className="sr-only" aria-live="polite">
            {announce}
          </p>
          <Legend />
          <Keys />
        </div>

        <div className="side-column">
          <section
            className={`panel actions phase-${match.phase}${match.locked.mine ? ' locked' : ''}`}
            aria-label={t('match.orders.validate')}
          >
            <div className="actions-head">
              <p className="status" role="status">
                {match.locked.opponent && match.phase === 'planning' ? (
                  <span className="status-dot" aria-hidden="true" />
                ) : null}
                {status}
              </p>
              <button
                className="button small ghost-danger forfeit"
                type="button"
                disabled={match.phase === 'ended'}
                onClick={() => {
                  setForfeitOpen(true);
                }}
              >
                <Icon name="flag" />
                {t('match.forfeit')}
              </button>
            </div>
            <div className="actions-row">
              <button
                className="button primary validate"
                type="button"
                disabled={!editable}
                onClick={() => void client.submitOrders()}
              >
                <Icon name="check" />
                {match.locked.mine ? t('match.orders.validated') : t('match.orders.validate')}
                <kbd aria-hidden="true">V</kbd>
              </button>
              {match.phase === 'resolving' && !reducedMotion ? (
                <button
                  className="button small skip"
                  type="button"
                  onClick={() => {
                    client.animationDone();
                  }}
                >
                  <Icon name="skip" />
                  {t('match.skipAnimation')}
                </button>
              ) : null}
            </div>
          </section>
          <UnitPanel match={match} onSelect={select} onMode={setMode} onHold={hold} />
          <EventLog match={match} />
        </div>
      </div>

      <Dialog
        open={forfeitOpen && match.phase !== 'ended'}
        onClose={() => {
          setForfeitOpen(false);
        }}
        labelledBy="forfeit-title"
        describedBy="forfeit-body"
      >
        <h2 id="forfeit-title">{t('match.forfeit.title')}</h2>
        <p id="forfeit-body">{t('match.forfeit.body')}</p>
        <div className="dialog-actions">
          <button
            className="button"
            type="button"
            onClick={() => {
              setForfeitOpen(false);
            }}
            autoFocus
          >
            {t('common.cancel')}
          </button>
          <button
            className="button danger"
            type="button"
            onClick={() => {
              setForfeitOpen(false);
              void client.forfeit();
            }}
          >
            {t('match.forfeit.confirm')}
          </button>
        </div>
      </Dialog>
      <EndDialog
        match={match}
        onBack={() => {
          client.leaveMatch();
        }}
      />
    </main>
  );
}

function Legend() {
  return (
    <ul className="legend" aria-label={t('match.legend')}>
      <li>
        <span className="shape mine" aria-hidden="true" />
        {t('match.legend.mine')}
      </li>
      <li>
        <span className="shape enemy" aria-hidden="true" />
        {t('match.legend.enemy')}
      </li>
      <li>
        <span className="swatch fog" aria-hidden="true" />
        {t('match.legend.fog')}
      </li>
      <li>
        <span className="swatch cover" aria-hidden="true" />
        {t('match.legend.cover')}
      </li>
      <li>
        <span className="swatch objective" aria-hidden="true" />
        {t('match.legend.objective')}
      </li>
    </ul>
  );
}

/** Rappel visuel des raccourcis ; la version complète est lue avec le plateau (#board-help). */
function Keys() {
  const keys: [string, string][] = [
    ['1 2 3', t('match.keys.unit')],
    ['D', t('match.keys.move')],
    ['T', t('match.keys.shoot')],
    ['C', t('match.keys.ability')],
    ['← ↑ → ↓', t('match.keys.aim')],
    [t('match.keys.enter'), t('match.keys.apply')],
    ['V', t('match.keys.validate')],
  ];
  return (
    <ul className="keys" aria-hidden="true">
      {keys.map(([key, label]) => (
        <li key={key}>
          <kbd>{key}</kbd>
          {label}
        </li>
      ))}
    </ul>
  );
}
