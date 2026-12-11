# syntax=docker/dockerfile:1
# Image du serveur de jeu. Contexte de build : la racine du dépôt.
#   build    dépendances complètes, client Prisma généré, bundle esbuild (dist/main.mjs)
#   migrate  CLI Prisma seule : `prisma migrate deploy`, lancé avant chaque démarrage du serveur
#   runtime  Node, le bundle et le seul module natif (argon2) ; utilisateur non root
# npm, corepack et yarn viennent de l'image de base et ne servent pas à l'exécution : ils sont retirés
# des images finales, avec leurs dépendances (le scan Trivy de la CI y trouvait des failles de tar).
ARG NODE_IMAGE=node:24-alpine
ARG NODE_TOOLS="/usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
  /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg"

FROM ${NODE_IMAGE} AS build
RUN npm install --global pnpm@12.28.0 && npm cache clean --force
ENV CI=true
WORKDIR /repo
# Manifestes d'abord : la couche des dépendances reste en cache tant qu'ils ne changent pas.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/config/package.json packages/config/
COPY packages/engine/package.json packages/engine/
COPY packages/protocol/package.json packages/protocol/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/prisma.config.ts apps/server/
COPY apps/server/prisma apps/server/prisma
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@lineup/server..."
COPY maps maps
COPY packages packages
COPY apps/server apps/server
RUN pnpm --filter @lineup/server build \
 && mkdir -p /out/node_modules/@node-rs \
 && cp -R apps/server/dist /out/dist \
 && native="$(readlink -f apps/server/node_modules/@node-rs/argon2)" \
 && cp -RL "$native" "$(dirname "$native")"/argon2-linux-* /out/node_modules/@node-rs/

FROM ${NODE_IMAGE} AS migrate
ARG NODE_TOOLS
WORKDIR /migrate
# Même version que la dépendance `prisma` de apps/server/package.json.
RUN npm install --no-fund --no-audit prisma@7.10.1 && npm cache clean --force \
 && rm -rf $NODE_TOOLS /root/.npm
COPY apps/server/prisma.config.ts ./
COPY apps/server/prisma prisma
USER node
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM ${NODE_IMAGE} AS runtime
ARG NODE_TOOLS
RUN rm -rf $NODE_TOOLS
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4000
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/main.mjs"]
