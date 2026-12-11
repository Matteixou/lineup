/**
 * Documentation OpenAPI 3.1 de l'API REST, servie sur GET /api/v1/openapi.json. Les corps de requête
 * viennent des schémas Zod partagés avec le front (une seule source de vérité) ; les réponses
 * reprennent les types de @lineup/protocol. Un test vérifie que chaque route est documentée.
 * Le contrat WebSocket est décrit dans docs/protocole.md.
 */
import { API_PREFIX, LoginBody, RegisterBody } from '@lineup/protocol';
import { z } from 'zod';
import pkg from '../../../package.json' with { type: 'json' };

type Schema = Record<string, unknown>;

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: Schema) => ({ 'application/json': { schema } });
const problem = (description: string) => ({
  description,
  content: { 'application/problem+json': { schema: ref('Problem') } },
});
const ok = (description: string, schema?: Schema) =>
  schema ? { description, content: json(schema) } : { description };
const object = (
  properties: Record<string, Schema>,
  required = Object.keys(properties),
): Schema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const string: Schema = { type: 'string' };
const integer: Schema = { type: 'integer' };
const dateTime: Schema = { type: 'string', format: 'date-time' };

const BEARER = [{ bearer: [] }];
const REFRESH_COOKIE = [{ refreshCookie: [] }];

/** Le document, construit une fois au démarrage. */
export function openApiDocument(version: string = pkg.version): Schema {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Lineup : API REST',
      version,
      description:
        'Comptes, session et profils. Les parties se jouent en temps réel sur Socket.IO : voir ' +
        'docs/protocole.md. Erreurs au format RFC 9457 (application/problem+json).',
      license: { name: 'Projet portfolio' },
    },
    servers: [{ url: API_PREFIX }],
    tags: [
      { name: 'Authentification', description: 'Inscription, connexion, session (F01, F02)' },
      { name: 'Profil', description: 'Profil privé et public, suppression du compte (F03, F04)' },
      { name: 'Service', description: 'Santé, comptes de démo, cette documentation' },
    ],
    paths: {
      '/auth/register': {
        post: {
          tags: ['Authentification'],
          summary: 'Créer un compte (F01)',
          requestBody: { required: true, content: json(ref('RegisterBody')) },
          responses: {
            201: ok('Compte créé', ref('PublicUser')),
            400: problem('Corps invalide, détail par champ dans `errors`'),
            409: problem('Pseudo ou e-mail déjà pris (champ dans `errors`)'),
          },
        },
      },
      '/auth/login': {
        post: {
          tags: ['Authentification'],
          summary: 'Se connecter (F02)',
          description:
            "Renvoie un jeton d'accès (JWT, 15 min) et pose le cookie de rafraîchissement " +
            '`lineup_rt` (httpOnly, SameSite=Strict, Path=/api/v1/auth).',
          requestBody: { required: true, content: json(ref('LoginBody')) },
          responses: {
            200: ok('Connecté', ref('AuthResponse')),
            400: problem('Corps invalide'),
            401: problem('E-mail ou mot de passe incorrect (même message dans les deux cas)'),
            429: problem('Trop de tentatives : en-tête Retry-After'),
          },
        },
      },
      '/auth/refresh': {
        post: {
          tags: ['Authentification'],
          summary: 'Renouveler la session',
          description:
            'Fait tourner le jeton de rafraîchissement. Un ancien jeton rejoué révoque toute la famille.',
          security: REFRESH_COOKIE,
          responses: {
            200: ok('Nouvelle session', ref('AuthResponse')),
            401: problem('Cookie absent, expiré ou révoqué'),
          },
        },
      },
      '/auth/logout': {
        post: {
          tags: ['Authentification'],
          summary: 'Se déconnecter',
          security: BEARER,
          responses: {
            204: ok('Session révoquée, cookie effacé'),
            401: problem('Jeton absent ou invalide'),
          },
        },
      },
      '/me': {
        get: {
          tags: ['Profil'],
          summary: 'Profil privé (F03)',
          security: BEARER,
          responses: {
            200: ok('Profil', ref('MeResponse')),
            401: problem('Jeton absent ou invalide'),
          },
        },
        delete: {
          tags: ['Profil'],
          summary: 'Supprimer son compte (F04, RGPD)',
          description:
            "Efface l'e-mail et le hash du mot de passe ; le pseudo devient neutre dans l'historique.",
          security: BEARER,
          responses: {
            204: ok('Compte supprimé'),
            401: problem('Jeton absent ou invalide'),
            403: problem('Compte de démonstration : il ne peut pas être supprimé'),
          },
        },
      },
      '/users/{username}': {
        get: {
          tags: ['Profil'],
          summary: 'Profil public',
          parameters: [{ name: 'username', in: 'path', required: true, schema: string }],
          responses: {
            200: ok('Profil public, sans e-mail', ref('PublicProfile')),
            404: problem('Joueur inconnu'),
          },
        },
      },
      '/health': {
        get: {
          tags: ['Service'],
          summary: 'Santé du service (base et Redis)',
          responses: {
            200: ok('Tout répond', ref('Health')),
            503: ok('Base ou Redis injoignable', ref('Health')),
          },
        },
      },
      '/demo': {
        get: {
          tags: ['Service'],
          summary: 'Comptes de démonstration',
          responses: {
            200: ok('Les deux comptes et leur mot de passe, publics', ref('DemoAccounts')),
            404: problem('Pas de compte de démo sur ce serveur'),
          },
        },
      },
      '/openapi.json': {
        get: {
          tags: ['Service'],
          summary: 'Ce document',
          responses: { 200: ok('Document OpenAPI 3.1', { type: 'object' }) },
        },
      },
    },
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        refreshCookie: { type: 'apiKey', in: 'cookie', name: 'lineup_rt' },
      },
      schemas: {
        RegisterBody: z.toJSONSchema(RegisterBody, { io: 'input' }),
        LoginBody: z.toJSONSchema(LoginBody, { io: 'input' }),
        PublicUser: object({ id: { type: 'string', format: 'uuid' }, username: string }),
        AuthResponse: object({
          accessToken: string,
          tokenType: { const: 'Bearer' },
          expiresIn: { ...integer, description: "Durée de vie du jeton d'accès, en secondes" },
          user: ref('PublicUser'),
        }),
        PlayerStats: object({ played: integer, wins: integer, losses: integer, draws: integer }),
        MeResponse: object({
          id: { type: 'string', format: 'uuid' },
          username: string,
          email: { type: 'string', format: 'email' },
          elo: integer,
          role: { enum: ['player', 'admin'] },
          createdAt: dateTime,
          stats: ref('PlayerStats'),
          activeMatchId: { type: ['string', 'null'], format: 'uuid' },
        }),
        PublicProfile: object({
          username: string,
          elo: integer,
          createdAt: dateTime,
          stats: ref('PlayerStats'),
        }),
        DemoAccounts: object({
          accounts: {
            type: 'array',
            items: object({ username: string, email: { type: 'string', format: 'email' } }),
          },
          password: string,
        }),
        Health: object({
          status: { enum: ['ok', 'degraded'] },
          database: { type: 'boolean' },
          redis: { type: 'boolean' },
        }),
        Problem: object(
          {
            type: string,
            title: string,
            status: integer,
            detail: string,
            instance: string,
            errors: {
              type: 'array',
              items: object({ path: string, message: string }),
            },
          },
          ['type', 'title', 'status'],
        ),
      },
    },
  };
}
