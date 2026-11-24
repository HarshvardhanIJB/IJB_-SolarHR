#!/bin/sh
# Starts one role of the SolarHR image, chosen by SOLARHR_ROLE (web by default).
# `exec` replaces this shell, so signals and exit codes belong to the server itself.
set -e
cd "$(dirname "$0")/.."

role="${SOLARHR_ROLE:-web}"
case "$role" in
  web)
    export NODE_OPTIONS="--max-old-space-size=320"
    cd apps/web
    exec node node_modules/next/dist/bin/next start -H 0.0.0.0 -p "${PORT:-3000}"
    ;;
  worker)
    export NODE_OPTIONS="--max-old-space-size=192"
    cd apps/worker
    exec node --import tsx src/main.ts
    ;;
  *)
    echo "SOLARHR_ROLE must be 'web' or 'worker' (got '$role'). Set it on this service's Variables tab and deploy the change." >&2
    exit 1
    ;;
esac
