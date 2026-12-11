import type { Cell, GameMap, Side } from '@lineup/engine';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Animation } from '../game/match-state';
import type { BoardScene } from '../game/scene';
import { t } from '../i18n';
import { BoardRenderer } from '../render/board-renderer';

export interface BoardProps {
  map: GameMap;
  side: Side;
  scene: BoardScene | null;
  animation: Animation | null;
  reducedMotion: boolean;
  onCell: (cell: Cell) => void;
  onHover: (cell: Cell | null) => void;
  onReady: () => void;
  onAnimationDone: () => void;
}

/** Hôte React du rendu PixiJS. Chargé à part (`board-loader`) pour alléger la première page. */
export default function Board({
  map,
  side,
  scene,
  animation,
  reducedMotion,
  onCell,
  onHover,
  onReady,
  onAnimationDone,
}: BoardProps) {
  const host = useRef<HTMLDivElement>(null);
  const [renderer, setRenderer] = useState<BoardRenderer | null>(null);
  const [failed, setFailed] = useState(false);

  const cellEvent = useEffectEvent((cell: Cell) => {
    onCell(cell);
  });
  const hoverEvent = useEffectEvent((cell: Cell | null) => {
    onHover(cell);
  });
  const readyEvent = useEffectEvent(() => {
    onReady();
  });
  const doneEvent = useEffectEvent(() => {
    onAnimationDone();
  });

  const size = map.width;
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    let created: BoardRenderer | null = null;
    BoardRenderer.create(el, size, {
      onCell: (cell) => {
        cellEvent(cell);
      },
      onHover: (cell) => {
        hoverEvent(cell);
      },
    }).then(
      (r) => {
        if (disposed) {
          r.destroy();
          return;
        }
        created = r;
        setRenderer(r);
      },
      () => {
        if (!disposed) setFailed(true);
      },
    );
    return () => {
      disposed = true;
      created?.destroy();
    };
  }, [size]);

  useEffect(() => {
    if (renderer) readyEvent();
  }, [renderer]);

  useEffect(() => {
    if (renderer && scene) renderer.render(scene);
  }, [renderer, scene]);

  useEffect(() => {
    if (!renderer) return;
    if (!animation) {
      renderer.stop();
      return;
    }
    if (reducedMotion) {
      doneEvent();
      return;
    }
    renderer.play(animation, map, side, () => {
      doneEvent();
    });
  }, [renderer, animation, reducedMotion, map, side]);

  return (
    <div className="board-canvas" ref={host}>
      {failed ? (
        <p className="form-error" role="alert">
          {t('match.webgl')}
        </p>
      ) : null}
    </div>
  );
}
