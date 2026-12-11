import {
  WS_NAMESPACE,
  type AckError,
  type ClientAckData,
  type ClientEventName,
  type ClientEventPayload,
  type ServerToClientEvents,
} from '@lineup/protocol';
import { io, type Socket } from 'socket.io-client';

/** Erreur d'un acquittement : celles du serveur, plus l'absence de réponse. */
export type ClientAckError = AckError | { code: 'timeout'; message: string };
export type ClientAck<T> = { ok: true; data?: T } | { ok: false; error: ClientAckError };

type ClientEvents = {
  [E in ClientEventName]: (
    payload: ClientEventPayload<E> | null,
    ack: (ack: ClientAck<ClientAckData[E]>) => void,
  ) => void;
};

export type LineupSocket = Socket<ServerToClientEvents, ClientEvents>;

const ACK_TIMEOUT_MS = 5_000;

/**
 * Socket du namespace de jeu, sur la même origine que la page. Le jeton d'accès est relu à chaque
 * tentative de connexion : une reconnexion après expiration part avec le jeton renouvelé.
 */
export function createSocket(getToken: () => string | null): LineupSocket {
  return io(WS_NAMESPACE, {
    path: '/socket.io',
    transports: ['websocket'],
    autoConnect: false,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5_000,
    auth: (cb) => {
      cb({ token: getToken() });
    },
  });
}

/** Émet un événement et attend son acquittement, ou une erreur `timeout` au bout de 5 s. */
export async function emitWithAck<E extends ClientEventName>(
  socket: LineupSocket,
  event: E,
  payload: ClientEventPayload<E> | null,
): Promise<ClientAck<ClientAckData[E]>> {
  const timed = socket.timeout(ACK_TIMEOUT_MS);
  // Le typage générique de Socket.IO ne suit pas un nom d'événement générique : on le fixe ici.
  const send = timed.emitWithAck.bind(timed) as unknown as (
    event: E,
    payload: ClientEventPayload<E> | null,
  ) => Promise<ClientAck<ClientAckData[E]>>;
  try {
    return await send(event, payload);
  } catch {
    return { ok: false, error: { code: 'timeout', message: 'pas de réponse du serveur' } };
  }
}
