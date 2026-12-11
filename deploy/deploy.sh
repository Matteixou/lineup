#!/bin/sh
# Déploie une version sur le VPS, appelé par la CI par SSH (voir docs/deploiement.md).
#   deploy.sh <étiquette des images> <URL de santé publique>
# Tire les images, relance la pile (les migrations passent avant le serveur), puis vérifie
# /api/v1/health. En cas d'échec, revient à la version précédente.
# Limite : une migration déjà appliquée n'est pas annulée ; elles doivent rester rétrocompatibles.
set -eu
cd "$(dirname "$0")"

TAG="$1"
HEALTH_URL="$2"
PREVIOUS="$(cat .deployed 2>/dev/null || true)"

up() {
  export IMAGE_TAG="$1"
  docker compose -f docker-compose.prod.yml pull --quiet web server migrate
  docker compose -f docker-compose.prod.yml up -d --remove-orphans
}

healthy() {
  attempt=0
  while [ "$attempt" -lt 30 ]; do
    if curl -fsS -o /dev/null "$HEALTH_URL"; then return 0; fi
    attempt=$((attempt + 1))
    sleep 2
  done
  return 1
}

if up "$TAG" && healthy; then
  echo "$TAG" > .deployed
  echo "version $TAG en ligne"
  exit 0
fi

echo "échec du déploiement de $TAG" >&2
if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$TAG" ]; then
  echo "retour à la version $PREVIOUS" >&2
  if up "$PREVIOUS" && healthy; then echo "version $PREVIOUS rétablie" >&2; fi
fi
exit 1
