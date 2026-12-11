/**
 * Namespace Socket.IO /ws/v1 : file d'attente et parties (cahier des charges, section 7).
 *
 * - Poignée de main authentifiée par le JWT d'accès (`auth.token`).
 * - Chaque événement est validé par Zod, puis traité par le domaine, et reçoit un acquittement.
 * - Le camp et l'utilisateur viennent de la session du socket, jamais du message.
 * - Anti-inondation : plus de 10 messages par seconde, ou un message de plus de 16 Ko, déconnecte.
 */
import type { Server as HttpServer } from 'node:http';
import {
  MAX_MESSAGE_BYTES,
  MAX_MESSAGES_PER_SECOND,
  WS_NAMESPACE,
  parseClientEvent,
  type Ack,
  type ClientAckData,
  type ClientEventName,
  type ClientEventPayload,
  type ClientToServerEvents,
  type ServerEventName,
  type ServerEventPayload,
  type ServerToClientEvents,
} from '@lineup/protocol';
import type { Logger as PinoLogger } from 'pino';
import { Server, type Namespace, type Socket } from 'socket.io';
import type { AuthService } from '../../domain/auth';
import { DomainError, toAckError } from '../../domain/errors';
import type { MatchService } from '../../domain/match-service';
import type { Matchmaker } from '../../domain/matchmaking';
import type { Notifier } from '../../domain/ports';

export interface SocketData {
  userId: string;
  username: string;
  ip: string;
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- pas d'événements inter-serveurs
type InterServerEvents = {};
export type LineupNamespace = Namespace<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;
type LineupSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;
export type LineupIo = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

const userRoom = (userId: string): string => `user:${userId}`;

export function createSocketServer(httpServer: HttpServer, corsOrigin: string): LineupIo {
  return new Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>(
    httpServer,
    {
      maxHttpBufferSize: MAX_MESSAGE_BYTES,
      serveClient: false,
      cors: { origin: corsOrigin, credentials: true },
    },
  );
}

/** Notifier branché après la création du namespace (le domaine est construit avant). */
export class SocketNotifier implements Notifier {
  private namespace: LineupNamespace | null = null;

  attach(namespace: LineupNamespace): void {
    this.namespace = namespace;
  }

  send<E extends ServerEventName>(userId: string, event: E, payload: ServerEventPayload<E>): void {
    if (!this.namespace) return;
    // Le typage générique des événements de Socket.IO ne suit pas un nom d'événement générique.
    const room = this.namespace.to(userRoom(userId)) as unknown as {
      emit(event: string, payload: unknown): boolean;
    };
    room.emit(event, payload);
  }

  async isOnline(userId: string): Promise<boolean> {
    if (!this.namespace) return false;
    return (await this.namespace.in(userRoom(userId)).fetchSockets()).length > 0;
  }
}

/** IP du client, sans le préfixe IPv4-mappé ; X-Forwarded-For derrière un proxy de confiance. */
function clientIp(socket: LineupSocket, trustProxy: boolean): string {
  const forwarded = socket.handshake.headers['x-forwarded-for'];
  const first = typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : undefined;
  const ip = trustProxy && first ? first : socket.handshake.address;
  return ip.replace(/^::ffff:/, '');
}

export interface GatewayDeps {
  io: LineupIo;
  notifier: SocketNotifier;
  auth: AuthService;
  matchmaker: Matchmaker;
  matches: MatchService;
  logger: PinoLogger;
  trustProxy: boolean;
  /** Vrai pendant l'arrêt du serveur : les sockets fermés par le serveur ne sont pas des départs. */
  isShuttingDown: () => boolean;
}

export function attachGateway(deps: GatewayDeps): LineupNamespace {
  const { auth, matchmaker, matches, logger } = deps;
  const namespace: LineupNamespace = deps.io.of(WS_NAMESPACE);
  deps.notifier.attach(namespace);

  namespace.use((socket, next) => {
    const token: unknown = (socket.handshake.auth as Record<string, unknown>).token;
    if (typeof token !== 'string') {
      next(new Error('unauthorized'));
      return;
    }
    auth.authenticate(token).then(
      (user) => {
        socket.data = {
          userId: user.id,
          username: user.username,
          ip: clientIp(socket, deps.trustProxy),
        };
        next();
      },
      () => {
        next(new Error('unauthorized'));
      },
    );
  });

  namespace.on('connection', (socket) => {
    const { userId, ip } = socket.data;
    const log = logger.child({ userId, socketId: socket.id });
    void socket.join(userRoom(userId));
    limitRate(socket, log);
    matches.connected(userId).catch((error: unknown) => {
      log.error({ err: error }, 'reprise de connexion impossible');
    });

    const on = <E extends ClientEventName>(
      event: E,
      handler: (data: ClientEventPayload<E>) => Promise<unknown>,
    ): void => {
      socket.on(event, ((...args: unknown[]) => {
        const last = args.at(-1);
        const ack =
          typeof last === 'function'
            ? (args.pop() as (ack: Ack<ClientAckData[E]>) => void)
            : () => undefined;
        const parsed = parseClientEvent(event, args[0]);
        if (!parsed.ok) {
          ack(parsed.ack);
          return;
        }
        handler(parsed.data).then(
          (data) => {
            ack(data === undefined ? { ok: true } : { ok: true, data: data as ClientAckData[E] });
          },
          (error: unknown) => {
            if (!(error instanceof DomainError))
              log.error({ err: error, event }, 'événement en échec');
            ack({ ok: false, error: toAckError(error) });
          },
        );
      }) as never);
    };

    on('queue:join', (data) => matchmaker.join(userId, data.ranked, ip));
    on('queue:leave', () => matchmaker.leave(userId));
    on('match:ready', (data) => matches.ready(userId, data.matchId));
    on('turn:orders', (data) => matches.submitOrders(userId, data));
    on('match:forfeit', (data) => matches.forfeit(userId, data.matchId));
    on('match:resume', (data) => matches.resume(userId, data.matchId));

    socket.on('disconnect', () => {
      // Arrêt du serveur : rien à enregistrer. Au redémarrage, la reprise ouvre un délai de grâce
      // identique pour les deux joueurs, et la file d'attente est vidée.
      if (deps.isShuttingDown()) return;
      void (async () => {
        // Un autre onglet reste ouvert : l'utilisateur n'est pas parti.
        if ((await namespace.in(userRoom(userId)).fetchSockets()).length > 0) return;
        await matchmaker.leaveIfQueued(userId);
        await matches.disconnected(userId);
      })().catch((error: unknown) => {
        log.error({ err: error }, 'traitement de la déconnexion impossible');
      });
    });
  });

  return namespace;
}

/** Fenêtre fixe d'une seconde : au-delà de 10 messages, le socket est coupé. */
function limitRate(socket: LineupSocket, log: PinoLogger): void {
  let windowStart = Date.now();
  let count = 0;
  socket.use((_packet, next) => {
    const now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      count = 0;
    }
    count++;
    if (count > MAX_MESSAGES_PER_SECOND) {
      log.warn({ count }, 'débit dépassé : socket déconnecté');
      socket.disconnect(true);
      return;
    }
    next();
  });
}
