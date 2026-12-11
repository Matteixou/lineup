/**
 * Contrat partagé entre le client et le serveur : API REST /api/v1 et namespace WebSocket /ws/v1.
 *
 * Les schémas Zod valident la FORME des messages reçus d'un client considéré comme hostile.
 * Les RÈGLES (portée, ligne de vue, recharge, propriétaire de l'unité) sont vérifiées ensuite
 * par le moteur. Les types du moteur font foi : chaque schéma est vérifié contre eux à la compilation.
 */
import type {
  Cell as EngineCell,
  EndReason,
  GameMap,
  Order as EngineOrder,
  PlayerView,
  RejectReason,
  Score,
  Side,
  TurnEvent,
} from '@lineup/engine';
import { z } from 'zod';

export type {
  EndReason,
  GameMap,
  MatchResult,
  ObjectiveState,
  PlayerView,
  RejectReason,
  Score,
  Side,
  TurnEvent,
  Unit,
  ViewEffect,
} from '@lineup/engine';

/** Préfixe de l'API REST. */
export const API_PREFIX = '/api/v1';
/** Namespace Socket.IO des parties et de la file d'attente. */
export const WS_NAMESPACE = '/ws/v1';
/** Taille maximale d'un message WebSocket (cahier des charges, section 8). */
export const MAX_MESSAGE_BYTES = 16 * 1024;
/** Débit maximal par socket, au-delà duquel le serveur déconnecte. */
export const MAX_MESSAGES_PER_SECOND = 10;

// --- REST -------------------------------------------------------------------------------------

/** Pseudo : 3 à 20 caractères alphanumériques (règles de gestion, section 3). */
export const Username = z
  .string()
  .regex(/^[A-Za-z0-9]{3,20}$/, 'le pseudo doit faire 3 à 20 caractères alphanumériques');
export const Email = z.email('e-mail invalide').max(254);
/** Au moins 10 caractères ; le plafond borne le coût du hachage Argon2id. */
export const Password = z
  .string()
  .min(10, 'le mot de passe doit faire au moins 10 caractères')
  .max(128, 'le mot de passe doit faire au plus 128 caractères');

export const RegisterBody = z.strictObject({
  username: Username,
  email: Email,
  password: Password,
});
export type RegisterBody = z.infer<typeof RegisterBody>;

/** À la connexion, on ne révèle pas la politique de mot de passe : seules les bornes sont vérifiées. */
export const LoginBody = z.strictObject({
  email: z.string().min(1).max(254),
  password: z.string().min(1).max(128),
});
export type LoginBody = z.infer<typeof LoginBody>;

export interface PublicUser {
  id: string;
  username: string;
}

/** Réponse de /auth/login et /auth/refresh. Le jeton de rafraîchissement part en cookie httpOnly. */
export interface AuthResponse {
  accessToken: string;
  tokenType: 'Bearer';
  /** Durée de vie du jeton d'accès, en secondes. */
  expiresIn: number;
  user: PublicUser;
}

export interface PlayerStats {
  played: number;
  wins: number;
  losses: number;
  draws: number;
}

/** GET /demo : les deux comptes de démonstration et leur mot de passe, public par nature. */
export interface DemoAccounts {
  accounts: { username: string; email: string }[];
  password: string;
}

/** GET /me : profil privé (F03). */
export interface MeResponse {
  id: string;
  username: string;
  email: string;
  elo: number;
  role: 'player' | 'admin';
  createdAt: string;
  stats: PlayerStats;
  /** Partie en cours, pour la reprendre après un rechargement de page (F14). */
  activeMatchId: string | null;
}

/** GET /users/{username} : profil public. */
export interface PublicProfile {
  username: string;
  elo: number;
  createdAt: string;
  stats: PlayerStats;
}

/** Erreur au format RFC 9457 (application/problem+json). */
export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  /** Erreurs de validation, champ par champ. */
  errors?: { path: string; message: string }[];
}

// --- WebSocket : client → serveur ---------------------------------------------------------------

const coordinate = z.number().int().min(0).max(63);
export const Cell = z.tuple([coordinate, coordinate]);
export const UnitId = z.string().min(1).max(32);
export const MatchId = z.uuid();

export const Order = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), unitId: UnitId, path: z.array(Cell).min(1).max(6) }),
  z.object({ type: z.literal('shoot'), unitId: UnitId, target: Cell }),
  z.object({ type: z.literal('ability'), unitId: UnitId, target: Cell.optional() }),
  z.object({ type: z.literal('hold'), unitId: UnitId }),
]);
export type Order = z.infer<typeof Order>;

export const QueueJoin = z.strictObject({ ranked: z.boolean() });
export const MatchReady = z.strictObject({ matchId: MatchId });
export const TurnOrdersMessage = z.strictObject({
  matchId: MatchId,
  turn: z.number().int().min(1).max(1000),
  orders: z.array(Order).max(3),
});
export const MatchForfeit = z.strictObject({ matchId: MatchId });
export const MatchResume = z.strictObject({ matchId: MatchId });

/** Charge utile de chaque événement émis par le client. `queue:leave` n'en a pas. */
export const ClientEvents = {
  'queue:join': QueueJoin,
  'queue:leave': z.null().optional(),
  'match:ready': MatchReady,
  'turn:orders': TurnOrdersMessage,
  'match:forfeit': MatchForfeit,
  'match:resume': MatchResume,
} as const;
export type ClientEventName = keyof typeof ClientEvents;
export type ClientEventPayload<E extends ClientEventName> = z.infer<(typeof ClientEvents)[E]>;

export const ErrorCode = z.enum([
  'invalid_payload',
  'unauthorized',
  'not_in_match',
  'wrong_phase',
  'wrong_turn',
  'already_submitted',
  'deadline_passed',
  'rate_limited',
  'already_in_queue',
  'not_in_queue',
  'already_in_match',
  'internal',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export interface AckError {
  code: ErrorCode;
  message: string;
}

/** Acquittement renvoyé pour chaque événement client, avec une donnée éventuelle. */
export type Ack<T = undefined> = { ok: true; data?: T } | { ok: false; error: AckError };

/** Valide la charge utile d'un événement client ; renvoie un acquittement d'erreur prêt à l'emploi. */
export function parseClientEvent<E extends ClientEventName>(
  event: E,
  payload: unknown,
): { ok: true; data: ClientEventPayload<E> } | { ok: false; ack: Ack } {
  const result = ClientEvents[event].safeParse(payload);
  if (result.success) return { ok: true, data: result.data as ClientEventPayload<E> };
  return {
    ok: false,
    ack: { ok: false, error: { code: 'invalid_payload', message: z.prettifyError(result.error) } },
  };
}

// --- WebSocket : serveur → client ---------------------------------------------------------------

export interface Opponent {
  username: string;
  elo: number;
}

/** Envoyé toutes les 5 s pendant l'attente ; aussi renvoyé dans l'acquittement de `queue:join`. */
export interface QueueStatus {
  position: number;
  waitedMs: number;
  eloRange: number;
}

export interface MatchFound {
  matchId: string;
  side: Side;
  ranked: boolean;
  opponent: Opponent;
  map: GameMap;
  /** Échéance (epoch ms) pour envoyer `match:ready`, sinon la partie est annulée. */
  readyDeadline: number;
  /** Heure du serveur à l'envoi (epoch ms) : le client en déduit le décalage de son horloge. */
  serverNow: number;
}

export interface TurnStart {
  matchId: string;
  turn: number;
  /** Fin de la planification (epoch ms, horloge du serveur). */
  deadline: number;
  /** Heure du serveur à l'envoi (epoch ms). */
  serverNow: number;
  view: PlayerView;
}

export interface TurnOpponentLocked {
  matchId: string;
  turn: number;
}

/** Ordre du joueur refusé par le moteur et remplacé par « tenir la position ». */
export interface RejectedOwnOrder {
  order: unknown;
  reason: RejectReason;
}

export interface TurnResolved {
  matchId: string;
  turn: number;
  /** Événements filtrés par la vision du joueur, dans l'ordre de la résolution. */
  events: TurnEvent[];
  view: PlayerView;
  score: Score;
  rejected: RejectedOwnOrder[];
}

export interface MatchOpponentDisconnected {
  matchId: string;
  graceMs: number;
}

export interface MatchOpponentReconnected {
  matchId: string;
}

export interface MatchEnd {
  matchId: string;
  winner: Side | null;
  reason: EndReason | 'aborted';
  /** Variation d'ELO du destinataire (0 hors partie classée). */
  eloDelta: number;
  score: Score;
  /** Identifiant du replay ; null si la partie a été annulée avant de commencer. */
  replayId: string | null;
}

/** Réponse à `match:resume` : de quoi redessiner la partie après une reconnexion (F14). */
export interface MatchSnapshot {
  matchId: string;
  side: Side;
  ranked: boolean;
  phase: 'waiting_ready' | 'planning';
  turn: number;
  deadline: number;
  /** Heure du serveur à l'envoi (epoch ms). */
  serverNow: number;
  view: PlayerView;
  map: GameMap;
  opponent: Opponent;
  ready: boolean;
  locked: { mine: boolean; opponent: boolean };
}

/** Événements émis par le serveur, pour typer les sockets côté serveur et côté client. */
export interface ServerToClientEvents {
  'queue:status': (payload: QueueStatus) => void;
  'match:found': (payload: MatchFound) => void;
  'turn:start': (payload: TurnStart) => void;
  'turn:opponent_locked': (payload: TurnOpponentLocked) => void;
  'turn:resolved': (payload: TurnResolved) => void;
  'match:opponent_disconnected': (payload: MatchOpponentDisconnected) => void;
  'match:opponent_reconnected': (payload: MatchOpponentReconnected) => void;
  'match:end': (payload: MatchEnd) => void;
}
export type ServerEventName = keyof ServerToClientEvents;
export type ServerEventPayload<E extends ServerEventName> = Parameters<ServerToClientEvents[E]>[0];

/** Données renvoyées dans l'acquittement de chaque événement client. */
export interface ClientAckData {
  'queue:join': QueueStatus;
  'queue:leave': undefined;
  'match:ready': undefined;
  'turn:orders': undefined;
  'match:forfeit': undefined;
  'match:resume': MatchSnapshot;
}

/**
 * Signature des événements client pour Socket.IO. La charge utile est `unknown` côté serveur :
 * elle n'a de type qu'après validation par `parseClientEvent`.
 */
export type ClientToServerEvents = {
  [E in ClientEventName]: (payload: unknown, ack: (ack: Ack<ClientAckData[E]>) => void) => void;
};

// --- Vérifications de compatibilité avec le moteur (compilation seulement) --------------------

type Assert<T extends true> = T;
type Extends<A, B> = [A] extends [B] ? true : false;
export type _CellMatchesEngine = Assert<Extends<z.infer<typeof Cell>, EngineCell>>;
export type _OrderMatchesEngine = Assert<Extends<Order, EngineOrder>>;
