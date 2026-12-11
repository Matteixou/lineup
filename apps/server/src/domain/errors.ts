import { ErrorCode, type AckError } from '@lineup/protocol';

/** Codes d'erreur du domaine : ceux du protocole WebSocket, plus ceux propres à l'API REST. */
export type DomainErrorCode =
  ErrorCode | 'conflict' | 'invalid_credentials' | 'not_found' | 'forbidden';

export interface DomainErrorDetails {
  /** Champ en conflit (pseudo ou e-mail déjà pris). */
  field?: string;
  /** Délai avant de pouvoir réessayer, pour l'en-tête Retry-After. */
  retryAfterMs?: number;
}

/** Erreur attendue, causée par la requête du client : jamais journalisée comme une panne. */
export class DomainError extends Error {
  constructor(
    readonly code: DomainErrorCode,
    message: string,
    readonly details: DomainErrorDetails = {},
  ) {
    super(message);
    this.name = 'DomainError';
  }
}

/** Traduit une erreur en acquittement WebSocket, sans divulguer le détail d'une panne. */
export function toAckError(error: unknown): AckError {
  if (error instanceof DomainError) {
    const parsed = ErrorCode.safeParse(error.code);
    if (parsed.success) return { code: parsed.data, message: error.message };
  }
  return { code: 'internal', message: 'Erreur interne du serveur.' };
}
