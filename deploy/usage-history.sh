#!/usr/bin/env bash
# Mensajes por servicio de los servicios que ya hay en este servidor,
# comparados con los supuestos. Solo totales; no cambia nada. Ver
# docs/METRICAS-Y-COSTOS.md, «Primer resultado».
#
#   /opt/dispatch/usage-history.sh
set -euo pipefail
cd "${DEPLOY_DIR:-/opt/dispatch}"
TAG="$(cat .tag)"

IMAGE_TAG="$TAG" docker compose --env-file .env -f compose.yml run --rm migrate \
  npm run --silent costos:historial --workspace=@dispatch/shared
