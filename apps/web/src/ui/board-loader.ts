import { lazy } from 'react';

const importBoard = () => import('./Board');

let loading: ReturnType<typeof importBoard> | null = null;

/** Charge le plateau (PixiJS, hors du paquet initial : NF04). Appelé dès l'entrée en file. */
export function loadBoard(): ReturnType<typeof importBoard> {
  loading ??= importBoard();
  return loading;
}

export const LazyBoard = lazy(loadBoard);
