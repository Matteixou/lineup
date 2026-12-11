/** Dépôts PostgreSQL (Prisma 7, pilote `pg`). Requêtes paramétrées uniquement. */
import { PrismaPg } from '@prisma/adapter-pg';
import type { TurnOrders } from '@lineup/engine';
import { DomainError } from '../../domain/errors';
import type {
  DbEndReason,
  MatchClosing,
  MatchRepository,
  NewMatchRecord,
  RefreshTokenRecord,
  RefreshTokenRepository,
  ReplayRecord,
  TurnRecord,
  UserRecord,
  UserRepository,
  UserStats,
} from '../../domain/ports';
import { Prisma, PrismaClient } from '../../generated/prisma/client';
import type {
  EndReason as DbEndReasonEnum,
  MatchStatus,
  User as DbUser,
} from '../../generated/prisma/client';

export function createPrisma(databaseUrl: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
}

const toUser = (u: DbUser): UserRecord => ({
  id: u.id,
  username: u.username,
  email: u.email,
  passwordHash: u.passwordHash,
  elo: u.elo,
  role: u.role === 'ADMIN' ? 'admin' : 'player',
  bannedAt: u.bannedAt,
  deletedAt: u.deletedAt,
  createdAt: u.createdAt,
});

/** Champ d'une violation d'unicité (P2002), quel que soit le format d'erreur du pilote. */
function conflictField(error: Prisma.PrismaClientKnownRequestError): string {
  const meta = JSON.stringify(error.meta ?? {});
  if (meta.includes('email')) return 'email';
  if (meta.includes('username')) return 'username';
  return 'unknown';
}

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly db: PrismaClient) {}

  async create(data: {
    username: string;
    email: string;
    passwordHash: string;
  }): Promise<UserRecord> {
    try {
      return toUser(await this.db.user.create({ data }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const field = conflictField(error);
        const label = field === 'email' ? 'Cet e-mail' : 'Ce pseudo';
        throw new DomainError('conflict', `${label} est déjà utilisé.`, { field });
      }
      throw error;
    }
  }

  async findById(id: string): Promise<UserRecord | null> {
    const user = await this.db.user.findUnique({ where: { id } });
    return user && toUser(user);
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const user = await this.db.user.findUnique({ where: { email } });
    return user && toUser(user);
  }

  async findByUsername(username: string): Promise<UserRecord | null> {
    const user = await this.db.user.findUnique({ where: { username } });
    return user && toUser(user);
  }

  async stats(id: string): Promise<UserStats> {
    const finished = { userId: id, match: { status: 'FINISHED' as MatchStatus } };
    const [played, wins, draws] = await Promise.all([
      this.db.matchPlayer.count({ where: finished }),
      this.db.match.count({ where: { status: 'FINISHED', winnerId: id } }),
      this.db.matchPlayer.count({
        where: { userId: id, match: { status: 'FINISHED', endReason: 'DRAW' } },
      }),
    ]);
    return { played, wins, draws, losses: played - wins - draws };
  }

  async anonymize(id: string, at: Date, tombstone: string): Promise<void> {
    await this.db.$transaction([
      this.db.user.update({
        where: { id },
        data: { username: tombstone, email: null, passwordHash: null, deletedAt: at },
      }),
      this.db.refreshToken.deleteMany({ where: { userId: id } }),
    ]);
  }
}

export class PrismaRefreshTokenRepository implements RefreshTokenRepository {
  constructor(private readonly db: PrismaClient) {}

  async create(data: {
    id: string;
    userId: string;
    tokenHash: string;
    familyId: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.db.refreshToken.create({ data });
  }

  async findByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    return this.db.refreshToken.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, familyId: true, expiresAt: true, revokedAt: true },
    });
  }

  async revoke(id: string, at: Date): Promise<boolean> {
    const { count } = await this.db.refreshToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: at },
    });
    return count === 1;
  }

  async revokeFamily(familyId: string, at: Date): Promise<void> {
    await this.db.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: at },
    });
  }
}

const END_REASONS: Record<DbEndReason, DbEndReasonEnum> = {
  elimination: 'ELIMINATION',
  objectives: 'OBJECTIVES',
  turn_limit: 'TURN_LIMIT',
  forfeit: 'FORFEIT',
  draw: 'DRAW',
};

const fromEndReason = (reason: DbEndReasonEnum | null): DbEndReason | null =>
  reason === null ? null : (reason.toLowerCase() as DbEndReason);

export class PrismaMatchRepository implements MatchRepository {
  constructor(private readonly db: PrismaClient) {}

  async create(match: NewMatchRecord): Promise<void> {
    await this.db.match.create({
      data: {
        id: match.id,
        mapId: match.mapId,
        mapVersion: match.mapVersion,
        rulesVersion: match.rulesVersion,
        seed: BigInt(match.seed),
        ranked: match.ranked,
        startedAt: match.startedAt,
        players: { create: match.players },
      },
    });
  }

  async appendTurn(turn: TurnRecord): Promise<void> {
    await this.db.$transaction([
      this.db.matchTurn.create({
        data: {
          matchId: turn.matchId,
          turnNumber: turn.turnNumber,
          orders: turn.orders,
          stateHash: turn.stateHash,
          resolvedAt: turn.resolvedAt,
        },
      }),
      this.db.match.update({
        where: { id: turn.matchId },
        data: { turnsPlayed: turn.turnNumber },
      }),
    ]);
  }

  async close(closing: MatchClosing): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      // Condition sur le statut : une partie n'est close (et l'ELO appliqué) qu'une seule fois.
      const { count } = await tx.match.updateMany({
        where: { id: closing.matchId, status: 'IN_PROGRESS' },
        data: {
          status: closing.status === 'finished' ? 'FINISHED' : 'ABORTED',
          winnerId: closing.winnerUserId,
          endReason: closing.endReason && END_REASONS[closing.endReason],
          turnsPlayed: closing.turnsPlayed,
          endedAt: closing.endedAt,
        },
      });
      if (count !== 1) return false;
      for (const player of closing.players) {
        await tx.matchPlayer.update({
          where: { matchId_userId: { matchId: closing.matchId, userId: player.userId } },
          data: { eloAfter: player.eloAfter, score: player.score },
        });
        if (player.eloDelta !== 0) {
          await tx.user.update({
            where: { id: player.userId },
            data: { elo: { increment: player.eloDelta } },
          });
        }
      }
      return true;
    });
  }

  async replay(matchId: string): Promise<ReplayRecord | null> {
    const match = await this.db.match.findUnique({
      where: { id: matchId },
      include: {
        players: { orderBy: { side: 'asc' } },
        turns: { orderBy: { turnNumber: 'asc' } },
      },
    });
    if (!match) return null;
    return {
      id: match.id,
      mapId: match.mapId,
      mapVersion: match.mapVersion,
      rulesVersion: match.rulesVersion,
      seed: match.seed.toString(),
      status: match.status.toLowerCase() as ReplayRecord['status'],
      ranked: match.ranked,
      winnerUserId: match.winnerId,
      endReason: fromEndReason(match.endReason),
      turnsPlayed: match.turnsPlayed,
      players: match.players.map((p) => ({
        userId: p.userId,
        side: p.side,
        eloBefore: p.eloBefore,
        eloAfter: p.eloAfter,
        score: p.score,
      })),
      turns: match.turns.map((t) => ({
        turnNumber: t.turnNumber,
        orders: t.orders as unknown as TurnOrders,
        stateHash: t.stateHash,
      })),
    };
  }
}
