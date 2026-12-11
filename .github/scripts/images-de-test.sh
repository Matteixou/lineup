#!/bin/sh
# Images des conteneurs de test (Testcontainers), téléchargées avant les tests. Docker Hub renvoie
# parfois des erreurs passagères (500 sur son service d'authentification) : trois essais espacés,
# puis le miroir public de Google, retagué sous le nom attendu. Testcontainers ne télécharge pas
# une image déjà présente. Mêmes images que apps/server/scripts/stack.ts.
set -eu
for image in postgres:17-alpine redis:7-alpine; do
  for attempt in 1 2 3; do
    docker pull --quiet "$image" && continue 2
    echo "Docker Hub : échec pour $image (essai $attempt)" >&2
    sleep $((attempt * 10))
  done
  docker pull --quiet "mirror.gcr.io/library/$image"
  docker tag "mirror.gcr.io/library/$image" "$image"
done
