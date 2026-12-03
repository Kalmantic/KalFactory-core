#!/bin/sh
set -eu
cd "$(dirname "$0")"

if command -v rustup >/dev/null 2>&1; then
  RUSTC_BIN="$(rustup which rustc 2>/dev/null || true)"
  if [ -n "${RUSTC_BIN}" ]; then
    PATH="$(dirname "${RUSTC_BIN}"):${PATH}"
    export PATH
  fi
fi

exec npx tauri dev
