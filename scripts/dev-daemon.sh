#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PATH="$SCRIPT_DIR/../node_modules/.bin:$PATH"

source "$SCRIPT_DIR/dev-home.sh"

export OPENKALS_LISTEN="${OPENKALS_LISTEN:-127.0.0.1:6768}"
configure_dev_openkals_home

if [ -z "${OPENKALS_LOCAL_MODELS_DIR}" ]; then
  export OPENKALS_LOCAL_MODELS_DIR="$HOME/.openkals/models/local-speech"
  mkdir -p "$OPENKALS_LOCAL_MODELS_DIR"
fi

echo "══════════════════════════════════════════════════════"
echo "  open-Factory Dev Daemon"
echo "══════════════════════════════════════════════════════"
echo "  Home:    ${OPENKALS_HOME}"
echo "  Models:  ${OPENKALS_LOCAL_MODELS_DIR}"
echo "  Listen:  ${OPENKALS_LISTEN}"
echo "══════════════════════════════════════════════════════"

export OPENKALS_CORS_ORIGINS="${OPENKALS_CORS_ORIGINS:-*}"
export OPENKALS_NODE_INSPECT="${OPENKALS_NODE_INSPECT:---inspect=0}"

if [ "${OPENKALS_SKIP_DEV_SERVER_BUILD:-0}" = "1" ]; then
  exec npm run dev:server:watch
fi

exec sh -c 'npm run build:server-deps && npm run dev:server:watch'
