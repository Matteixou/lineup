import { t, type MessageKey } from '../i18n';
import { ApiError, NetworkError } from '../net/api';

const FIELDS = ['username', 'email', 'password'] as const;
export type AuthField = (typeof FIELDS)[number];

const isField = (path: string): path is AuthField => (FIELDS as readonly string[]).includes(path);

/** Message d'erreur d'un appel REST, pour l'afficher à l'utilisateur. */
export function apiErrorText(error: unknown): string {
  if (error instanceof NetworkError) return t('error.network');
  if (!(error instanceof ApiError)) return t('error.unknown');
  switch (error.status) {
    case 401:
      return t('error.invalid_credentials');
    case 409: {
      const field = Object.keys(error.fieldErrors())[0];
      if (field === 'username') return t('error.conflict.username');
      if (field === 'email') return t('error.conflict.email');
      return t('error.conflict');
    }
    case 429:
      return t('error.rate_limited', { seconds: error.retryAfterS ?? 60 });
    case 400:
      return t('auth.errors');
    default:
      return t('error.unknown');
  }
}

/** Erreurs de champ renvoyées par le serveur, traduites avec les textes de l'interface. */
export function apiFieldErrors(error: unknown): Partial<Record<AuthField, string>> {
  if (!(error instanceof ApiError)) return {};
  const out: Partial<Record<AuthField, string>> = {};
  for (const path of Object.keys(error.fieldErrors())) {
    if (!isField(path)) continue;
    out[path] =
      error.status === 409
        ? t(`error.conflict.${path === 'email' ? 'email' : 'username'}`)
        : t(`auth.${path}.invalid` as MessageKey);
  }
  return out;
}
