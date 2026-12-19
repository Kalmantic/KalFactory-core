#!/usr/bin/env bash
# One command on an Apple Silicon Mac: install only what is missing, build the
# unsigned arm64 DMG, and print its path. Full Xcode is not required.
# GitHub Actions is not used. KalFactory-plugins and KalFactory-inspector are
# not fetched: this pack does not bundle them.
set -euo pipefail

ROOT_NAME="openkals"
CLONE_URL="https://github.com/Kalmantic/KalFactory-core.git"
CLONE_DIR="${HOME}/KalFactory-core"
mode="dmg"

say() {
  printf '\n==> %s\n' "$1"
}

fail() {
  printf '\nKalFactory R Edition stopped: %s\n' "$1" >&2
  exit 1
}

if [[ "${1:-}" == "--check" ]]; then
  cat <<'EOF'
On an Apple Silicon Mac this script:
- installs Homebrew only when it is missing
- installs Node 22 only when it is missing or older than 22.20
- installs the Xcode Command Line Tools only when git is missing
- builds the unsigned arm64 DMG and prints its path

Run it with:
  ./mac-setup.sh --dmg
  npm run mac:dmg

Full Xcode is not used. GitHub Actions is not used.
The DMG is packages/desktop/release/github/KalFactory-R-Edition-mac-arm64.dmg
EOF
  exit 0
fi

if [[ "${1:-}" == "--open" ]]; then
  mode="open"
elif [[ -n "${1:-}" && "${1:-}" != "--dmg" ]]; then
  fail "unknown option ${1}. Run ./mac-setup.sh --dmg"
fi

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  fail "KalFactory R Edition for Mac is an Apple Silicon app. This machine is $(uname -s) $(uname -m). Run ./mac-setup.sh --dmg on an Apple Silicon Mac."
fi

if ! command -v git >/dev/null 2>&1; then
  say "git is missing. Asking macOS for the Command Line Tools, not the full Xcode app."
  xcode-select --install || true
  fail "after the Command Line Tools finish installing, run this script again."
fi

if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [[ -f "${source_dir}/package.json" ]] && grep -q "\"name\": \"${ROOT_NAME}\"" "${source_dir}/package.json"; then
    cd "${source_dir}"
  fi
fi

if [[ ! -f package.json ]] || ! grep -q "\"name\": \"${ROOT_NAME}\"" package.json; then
  if [[ ! -d "${CLONE_DIR}/.git" ]]; then
    say "Cloning KalFactory R Edition into ${CLONE_DIR}"
    git clone "${CLONE_URL}" "${CLONE_DIR}"
  else
    say "Using the checkout at ${CLONE_DIR}"
  fi
  cd "${CLONE_DIR}"
fi

export PATH="/opt/homebrew/bin:${PATH}"

if ! command -v brew >/dev/null 2>&1; then
  say "Installing Homebrew"
  NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  export PATH="/opt/homebrew/bin:${PATH}"
fi

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 20) ? 0 : 1)'
}

if ! node_ok; then
  say "Installing Node 22"
  brew install node@22
  brew link --overwrite --force node@22 || true
  export PATH="$(brew --prefix node@22)/bin:${PATH}"
fi

if ! node_ok; then
  fail "Node 22.20 or newer is still not on PATH. Open a new terminal and run ./mac-setup.sh --dmg again."
fi

say "Node $(node -v) is ready"
say "Installing npm dependencies. This takes a few minutes."
npm ci

say "Building the unsigned KalFactory R Edition arm64 DMG"
if [[ "$mode" == "open" ]]; then
  node scripts/mac-app.mjs --open
else
  node scripts/mac-app.mjs
fi
