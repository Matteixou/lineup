# syntax=docker/dockerfile:1
# Front construit, servi par Caddy, qui termine aussi le HTTPS et relaie /api et /socket.io vers le
# serveur de jeu (deploy/Caddyfile). Contexte de build : la racine du dépôt.
ARG NODE_IMAGE=node:24-alpine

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

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
