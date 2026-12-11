# syntax=docker/dockerfile:1
# Front construit, servi par Caddy, qui termine aussi le HTTPS et relaie /api et /socket.io vers le
# serveur de jeu (deploy/Caddyfile). Contexte de build : la racine du dépôt.
ARG NODE_IMAGE=node:24-alpine
ARG CADDY_VERSION=2.11.9

# Caddy recompilé avec xcaddy : la version 2.11.9 embarque klauspost/compress 1.20.1 et
# golang.org/x/net 0.60.0, qui ont des failles corrigées (scan Trivy de la CI). Les versions
# corrigées sont imposées ici ; à retirer quand une version de Caddy les inclura.
FROM caddy:${CADDY_VERSION}-builder-alpine AS caddy
ARG CADDY_VERSION
RUN xcaddy build "v${CADDY_VERSION}" \
    --replace github.com/klauspost/compress=github.com/klauspost/compress@v1.20.3 \
    --replace golang.org/x/net=golang.org/x/net@v0.62.0

FROM ${NODE_IMAGE} AS build
RUN npm install --global pnpm@12.28.0 && npm cache clean --force
ENV CI=true
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/config/package.json packages/config/
COPY packages/engine/package.json packages/engine/
COPY packages/protocol/package.json packages/protocol/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter "@lineup/web..."
COPY maps maps
COPY packages packages
COPY apps/web apps/web
RUN pnpm --filter @lineup/web build

FROM caddy:${CADDY_VERSION}-alpine
# Paquets Alpine à jour (busybox, openssl) : l'image de Caddy peut avoir du retard sur les correctifs.
RUN apk upgrade --no-cache
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
