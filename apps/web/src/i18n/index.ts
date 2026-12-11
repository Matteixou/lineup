import { fr, type MessageKey, type Messages } from './fr';

export type { MessageKey } from './fr';

const messages: Messages = fr;

/** Texte de l'interface, avec ses paramètres `{nom}` remplacés. */
export function t(key: MessageKey, params: Record<string, string | number> = {}): string {
  return messages[key].replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

/** Nombre signé, avec le vrai signe moins : « +16 », « −16 », « 0 ». */
export function signed(n: number): string {
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${-n}`;
  return '0';
}
