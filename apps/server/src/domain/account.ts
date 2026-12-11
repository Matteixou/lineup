/** Profil (F03) et suppression du compte (F04, RGPD). */
import type { MeResponse, PublicProfile } from '@lineup/protocol';
import { isDemoAccount } from './demo';
import { DomainError } from './errors';
import type { MatchService } from './match-service';
import type { Matchmaker } from './matchmaking';
import type { Clock, Logger, UserRecord, UserRepository } from './ports';

/** Nom affiché à la place du pseudo d'un compte supprimé, dans les replays et les classements. */
export const DELETED_PLAYER_NAME = 'Joueur supprimé';

export interface AccountDeps {
  users: UserRepository;
  matchmaker: Matchmaker;
  matches: MatchService;
  clock: Clock;
  logger: Logger;
}

export class AccountService {
  constructor(private readonly deps: AccountDeps) {}

  async profile(user: UserRecord): Promise<MeResponse> {
    return {
      id: user.id,
      username: user.username,
      email: user.email ?? '',
      elo: user.elo,
      role: user.role,
      createdAt: user.createdAt.toISOString(),
      stats: await this.deps.users.stats(user.id),
      activeMatchId: await this.deps.matches.activeMatchOf(user.id),
    };
  }

  async publicProfile(username: string): Promise<PublicProfile> {
    const user = await this.deps.users.findByUsername(username);
    if (!user || user.deletedAt) throw new DomainError('not_found', 'Joueur introuvable.');
    return {
      username: user.username,
      elo: user.elo,
      createdAt: user.createdAt.toISOString(),
      stats: await this.deps.users.stats(user.id),
    };
  }

  /**
   * Quitte la file, abandonne la partie en cours, puis efface l'e-mail et le hash du mot de passe.
   * Le pseudo est remplacé par un identifiant neutre ; l'historique des parties est conservé.
   */
  async delete(userId: string): Promise<void> {
    const user = await this.deps.users.findById(userId);
    if (user && isDemoAccount(user.username)) {
      throw new DomainError(
        'forbidden',
        'Les comptes de démonstration ne peuvent pas être supprimés.',
      );
    }
    await this.deps.matchmaker.leaveIfQueued(userId);
    await this.deps.matches.forfeitActive(userId);
    await this.deps.users.anonymize(userId, new Date(this.deps.clock.now()), `deleted-${userId}`);
    this.deps.logger.info({ userId }, 'compte supprimé');
  }
}
