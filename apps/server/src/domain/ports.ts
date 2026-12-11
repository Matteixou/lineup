/**
 * Ports du domaine (architecture hexagonale, cahier des charges section 5).
 *
 * Le domaine ne connaît ni Fastify, ni Prisma, ni Redis, ni Socket.IO, ni l'horloge système :
 * tout passe par ces interfaces. Les adaptateurs de `src/adapters` les implémentent, et les tests
 * unitaires les remplacent par des versions en mémoire avec une horloge manuelle.
 */
import type { GameState, Order, Side, TurnOrders } from '@lineup/engine';
import type { ServerEventName, ServerEventPayload } from '@lineup/protocol';

// --- Système ------------------------------------------------------------------------------------

export interface Clock {
  /** Epoch en millisecondes. */
  now(): number;
}

/** Minuteries nommées : programmer une clé déjà programmée remplace l'ancienne tâche. */
export interface Scheduler {
  schedule(key: string, delayMs: number, task: () => Promise<void>): void;
  cancel(key: string): void;
}

/** Aléa et empreintes cryptographiques (jamais Math.random). */
export interface Crypto {
  uuid(): string;
  /** Graine de partie : entier 63 bits en décimal (tient dans un bigint PostgreSQL). */
  matchSeed(): string;
  /** Jeton opaque de 256 bits, encodé en base64url. */
  opaqueToken(): string;
  sha256(text: string): string;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

export interface AccessClaims {
  userId: string;
  username: string;
}

export interface AccessTokens {
  sign(claims: AccessClaims): Promise<{ token: string; expiresIn: number }>;
  /** Renvoie null pour un jeton invalide, expiré ou falsifié. */
  verify(token: string): Promise<AccessClaims | null>;
}

/** Sous-ensemble de pino utilisé par le domaine. */
export interface Logger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/** Verrou exclusif par clé : toutes les mutations d'une partie passent par le même verrou. */
export interface Locks {
  withLock<T>(key: string, fn: () => Promise<T>): Promise<T>;
}

/** Envoi d'un événement à toutes les connexions d'un utilisateur, et présence en ligne. */
export interface Notifier {
  send<E extends ServerEventName>(userId: string, event: E, payload: ServerEventPayload<E>): void;
  /** Au moins une connexion ouverte : sert à ignorer une déconnexion déjà compensée. */
  isOnline(userId: string): Promise<boolean>;
}

// --- Comptes ------------------------------------------------------------------------------------

export type Role = 'player' | 'admin';

export interface UserRecord {
  id: string;
  username: string;
  email: string | null;
  passwordHash: string | null;
  elo: number;
  role: Role;
  bannedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
}

export interface UserStats {
  played: number;
  wins: number;
  losses: number;
  draws: number;
}

export interface UserRepository {
  /** Lève une `DomainError('conflict')` si le pseudo ou l'e-mail est déjà pris. */
  create(data: { username: string; email: string; passwordHash: string }): Promise<UserRecord>;
  findById(id: string): Promise<UserRecord | null>;
  findByEmail(email: string): Promise<UserRecord | null>;
  findByUsername(username: string): Promise<UserRecord | null>;
  stats(id: string): Promise<UserStats>;
  /** RGPD : efface e-mail et hash, remplace le pseudo, supprime les jetons de rafraîchissement. */
  anonymize(id: string, at: Date, tombstone: string): Promise<void>;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface RefreshTokenRepository {
  create(data: {
    id: string;
    userId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
  }): Promise<void>;
  findByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;
  /** Révoque un jeton encore actif ; false s'il l'était déjà (réutilisation concurrente). */
  revoke(id: string, at: Date): Promise<boolean>;
  revokeFamily(familyId: string, at: Date): Promise<void>;
}

/** Compteur d'échecs avec blocage (force brute sur la connexion). */
export interface AttemptLimiter {
  /** Millisecondes de blocage restantes, 0 si la clé n'est pas bloquée. */
  blockedFor(key: string): Promise<number>;
  /** Compte un échec ; bloque la clé `blockMs` quand `limit` échecs tombent dans `windowMs`. */
  recordFailure(key: string, limit: number, windowMs: number, blockMs: number): Promise<void>;
  reset(key: string): Promise<void>;
}

// --- Parties ------------------------------------------------------------------------------------

export interface LivePlayer {
  userId: string;
  username: string;
  /** ELO au début de la partie. */
  elo: number;
}

/** Partie en cours, gardée dans Redis (`match:{id}:state`) : survit à un redémarrage (NF07). */
export interface LiveMatch {
  id: string;
  ranked: boolean;
  seed: string;
  players: Record<Side, LivePlayer>;
  phase: 'waiting_ready' | 'planning';
  ready: Record<Side, boolean>;
  /** Échéance de la phase en cours (epoch ms) : chargement, puis planification du tour. */
  deadline: number;
  /** Début de la déconnexion de chaque camp, null s'il est connecté. */
  disconnectedAt: Record<Side, number | null>;
  state: GameState;
}

/**
 * Mesures de la boucle de jeu, exportées en Prometheus (NF01, NF02). Durées en millisecondes.
 * « Verrouillage » : réception des ordres du second joueur, ou échéance du tour.
 */
export interface MatchMetrics {
  turnResolved(durations: { resolutionMs: number; broadcastMs: number }): void;
  matchEnded(outcome: 'finished' | 'aborted'): void;
}

export const noopMatchMetrics: MatchMetrics = {
  turnResolved: () => undefined,
  matchEnded: () => undefined,
};

export interface LiveMatchStore {
  load(matchId: string): Promise<LiveMatch | null>;
  save(match: LiveMatch): Promise<void>;
  /** Supprime l'état, les ordres en attente et l'entrée dans la liste des parties actives. */
  delete(matchId: string): Promise<void>;
  /** Parties en cours, pour les reprendre au démarrage du serveur. */
  listActive(): Promise<string[]>;
  /** Enregistre les ordres d'un camp ; false si ce camp a déjà soumis ce tour (une seule soumission). */
  submitOrders(matchId: string, turn: number, side: Side, orders: Order[]): Promise<boolean>;
  orders(matchId: string, turn: number): Promise<Partial<Record<Side, Order[]>>>;
  clearOrders(matchId: string, turn: number): Promise<void>;
  /** Réserve `user:{id}:active_match` ; false si l'utilisateur a déjà une partie en cours. */
  claimActiveMatch(userId: string, matchId: string): Promise<boolean>;
  activeMatch(userId: string): Promise<string | null>;
  /** Libère la réservation, seulement si elle désigne encore cette partie. */
  releaseActiveMatch(userId: string, matchId: string): Promise<void>;
}

export interface QueueEntry {
  userId: string;
  username: string;
  elo: number;
  ranked: boolean;
  ip: string;
  joinedAt: number;
}

export interface QueueStore {
  /** false si l'utilisateur est déjà dans la file. */
  add(entry: QueueEntry): Promise<boolean>;
  /** false si l'utilisateur n'était pas dans la file. */
  remove(userId: string): Promise<boolean>;
  get(userId: string): Promise<QueueEntry | null>;
  entries(): Promise<QueueEntry[]>;
}

export type DbEndReason = 'elimination' | 'objectives' | 'turn_limit' | 'forfeit' | 'draw';

export interface NewMatchRecord {
  id: string;
  mapId: string;
  mapVersion: number;
  rulesVersion: number;
  seed: string;
  ranked: boolean;
  startedAt: Date;
  players: { userId: string; side: Side; eloBefore: number }[];
}

export interface TurnRecord {
  matchId: string;
  turnNumber: number;
  orders: TurnOrders;
  stateHash: string;
  resolvedAt: Date;
}

export interface MatchClosing {
  matchId: string;
  status: 'finished' | 'aborted';
  winnerUserId: string | null;
  endReason: DbEndReason | null;
  turnsPlayed: number;
  endedAt: Date;
  players: { userId: string; eloDelta: number; eloAfter: number; score: number }[];
}

export interface ReplayRecord {
  id: string;
  mapId: string;
  mapVersion: number;
  rulesVersion: number;
  seed: string;
  status: 'in_progress' | 'finished' | 'aborted';
  ranked: boolean;
  winnerUserId: string | null;
  endReason: DbEndReason | null;
  turnsPlayed: number;
  players: {
    userId: string;
    side: Side;
    eloBefore: number;
    eloAfter: number | null;
    score: number;
  }[];
  turns: { turnNumber: number; orders: TurnOrders; stateHash: string }[];
}

export interface MatchRepository {
  create(match: NewMatchRecord): Promise<void>;
  appendTurn(turn: TurnRecord): Promise<void>;
  /**
   * Clôt la partie en une seule transaction (partie, joueurs, ELO), à condition qu'elle soit
   * encore en cours. Renvoie false si elle était déjà close : la fin de partie est idempotente.
   */
  close(closing: MatchClosing): Promise<boolean>;
  replay(matchId: string): Promise<ReplayRecord | null>;
}
