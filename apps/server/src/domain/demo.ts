/**
 * Comptes de démonstration (cahier des charges, section 11 : « 2 comptes de démo ») : un visiteur
 * joue contre lui-même dans deux onglets sans s'inscrire. Créés au démarrage quand DEMO_PASSWORD
 * est défini ; personne ne peut les supprimer, puisque leurs identifiants sont publics.
 */
import type { AuthService } from './auth';
import type { Logger, UserRepository } from './ports';

export const DEMO_ACCOUNTS = [
  { username: 'demo1', email: 'demo1@lineup.example' },
  { username: 'demo2', email: 'demo2@lineup.example' },
] as const;

const DEMO_USERNAMES = new Set<string>(DEMO_ACCOUNTS.map((account) => account.username));

export function isDemoAccount(username: string): boolean {
  return DEMO_USERNAMES.has(username);
}

/** Crée les comptes de démo qui manquent ; un compte existant est laissé tel quel. */
export async function ensureDemoAccounts(deps: {
  auth: AuthService;
  users: UserRepository;
  password: string;
  logger: Logger;
}): Promise<number> {
  let created = 0;
  for (const account of DEMO_ACCOUNTS) {
    if (await deps.users.findByEmail(account.email)) continue;
    await deps.auth.register({ ...account, password: deps.password });
    created++;
  }
  if (created > 0) deps.logger.info({ created }, 'comptes de démo créés');
  return created;
}
