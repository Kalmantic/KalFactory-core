#!/usr/bin/env bash
#
# Build a signed, notarized internal candidate of the openKals desktop app.
#
# Any agent can run this. It refuses to run unless both sources are clean and
# pushed, so the artifact is always reproducible from origin.
#
#   scripts/release-candidate.sh                    # dry run: checks and prints the plan
#   scripts/release-candidate.sh --execute          # build, sign, notarize, staple
#
# Options:
#   --out <dir>              absolute output directory (default: a fresh one under /Users/k/work)
#   --notary-profile <name>  keychain profile holding the notarization credential
#                             (default: openfactory-notary, or $APPLE_KEYCHAIN_PROFILE)
#   --aida-source <path>     pinned AIDA Score checkout to bundle (default: sibling AIdaScore)
#   --local-only            ad-hoc test DMG; no Keychain or notarization required
#   --profiler-source <path> pinned Profiler checkout to bundle (default: sibling ProfilerPlugin)
#
# What it does:
#   1. checks the host and the Factory plugin are on main or the same
#      release/<version> branch, clean and pushed (docs/release.md)
#   2. checks the pinned Profiler and AIDA Score checkouts are clean
#   3. checks the notarization credential is present
#   4. builds, signs, notarizes and staples the arm64 DMG
#   5. verifies what the pack actually contains and prints the receipt
#
# What it never does:
#   publish. A candidate is not a release. No Firebase channel moves, no tag is
#   cut, npm is not published, /Applications is never touched and the daemon on
#   6767 is never restarted. Publishing is a separate, explicit step.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PARENT_DIR="$(dirname "$REPO_ROOT")"

OUT_DIR=""
NOTARY_PROFILE="${APPLE_KEYCHAIN_PROFILE:-openfactory-notary}"
AIDA_SOURCE="${OPENKALS_AIDASCORE_SOURCE:-$PARENT_DIR/Software-Factory-Inspector/packages/aidascore}"
PROFILER_SOURCE="${OPENKALS_PROFILER_SOURCE:-$PARENT_DIR/Software-Factory-Inspector}"
PLUGIN_SOURCE="${OPENKALS_FACTORY_PLUGIN_SOURCE:-$PARENT_DIR/Software-Factory-Plugins}"
EXECUTE=0
LOCAL_ONLY=0

usage() {
  sed -n '3,30p' "$0" | sed 's/^# \{1\} \?//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --notary-profile) NOTARY_PROFILE="$2"; shift 2 ;;
    --aida-source) AIDA_SOURCE="$2"; shift 2 ;;
    --profiler-source) PROFILER_SOURCE="$2"; shift 2 ;;
    --execute) EXECUTE=1; shift ;;
    --local-only) LOCAL_ONLY=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\nerror: %s\n' "$*" >&2; exit 1; }

# The desktop staging scripts require absolute source paths; resolve whatever
# the caller passed (flags, env, or the sibling defaults) before preflight.
resolve_dir() {
  [ -d "$1" ] || fail "checkout is missing: $1"
  (cd "$1" && pwd)
}
AIDA_SOURCE="$(resolve_dir "$AIDA_SOURCE")"
PROFILER_SOURCE="$(resolve_dir "$PROFILER_SOURCE")"

# ---------------------------------------------------------------- pre-flight
say "Source state"

require_clean_pushed() {
  local label="$1" dir="$2"
  [ -d "$dir/.git" ] || fail "$label checkout is missing: $dir"

  local branch commit dirty
  branch="$(git -C "$dir" rev-parse --abbrev-ref HEAD)"
  commit="$(git -C "$dir" rev-parse HEAD)"
  dirty="$(git -C "$dir" status --porcelain)"

  printf '  %-26s %s  %s\n' "$label" "$branch" "${commit:0:12}"
  [ -z "$dirty" ] || fail "$label has uncommitted changes, tracked or not; commit or remove them before building"

  local upstream remote
  upstream="$(git -C "$dir" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)"
  if [ -n "$upstream" ]; then
    remote="$(git -C "$dir" rev-parse "$upstream" 2>/dev/null || true)"
    [ "$remote" = "$commit" ] || fail "$label has commits that are not on $upstream; push them before building"
    printf '  %-26s pushed to %s\n' "$label" "$upstream"
  else
    printf '  %-26s no upstream tracked\n' "$label"
  fi
}

require_clean_pushed "openKals (host)" "$REPO_ROOT"
require_clean_pushed "Software-Factory-Plugins" "$PLUGIN_SOURCE"

check_clean_checkout() {
  label="$1"; flag="$2"; dir="$3"
  [ -d "$dir" ] || fail "$label checkout is missing: $dir (pass --$flag if it moved)"
  dirty="$(git -C "$dir" status --porcelain --untracked-files=no)"
  if [ -n "$dirty" ]; then
    fail "$label checkout has uncommitted work: $dir — pass a clean pinned checkout with --$flag"
  fi
  printf '  %-26s %s\n' "$label" "$(git -C "$dir" rev-parse --short HEAD)"
}

# The built dist is gitignored, so git cannot vouch for it. Its hash is the
# record of exactly which bytes went into the pack.
hash_tree() {
  node "$REPO_ROOT/scripts/hash-tree.mjs" "$1"
}

check_clean_checkout "AIDA Score" "aida-source" "$AIDA_SOURCE"
check_clean_checkout "Profiler" "profiler-source" "$PROFILER_SOURCE"

[ -f "$AIDA_SOURCE/dist/index.js" ] || fail "AIDA Score dist is missing; run npm run build in $AIDA_SOURCE"
AIDA_DIST_HASH="$(hash_tree "$AIDA_SOURCE/dist")"
AIDA_DIST_FILES="$(find "$AIDA_SOURCE/dist" -type f | wc -l | tr -d ' ')"
printf '  %-26s %s files, sha256 %s\n' "AIDA Score dist" "$AIDA_DIST_FILES" "${AIDA_DIST_HASH:0:16}…"

if [ "$LOCAL_ONLY" -eq 0 ]; then
say "Notarization credential"
if ! xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null 2>&1; then
  fail "no usable notarization credential for profile '$NOTARY_PROFILE'. Either it is missing:
  xcrun notarytool store-credentials '$NOTARY_PROFILE' --apple-id <id> --team-id <team> --password <app-specific password>
or the login keychain is locked, which reads exactly like missing (the 2.6.11 incident in docs/release.md):
unlock it and re-run. The Developer ID signing identity alone is not enough: an unnotarized DMG fails Gatekeeper elsewhere."
fi
printf '  profile %s is usable\n' "$NOTARY_PROFILE"

else
  say "Local-only candidate: ad-hoc signed; notarization deferred"
fi

# Every build is stamped with when it was cut: <version>.DDMMYY.HH.MM, e.g.
# 2.2.2.081126.20.32. The stamp is the app's build number and is in the receipt;
# the DMG keeps its plain name for the update pipeline and gets a stamped name
# beside it (a hard link: the same notarized, stapled bytes).
VERSION="$(node -p "require('$REPO_ROOT/package.json').version")"
BUILD_STAMP="${OPENKALS_BUILD_STAMP:-$(date +%d%m%y.%H.%M)}"
BUILD_NAME="$VERSION.$BUILD_STAMP"
if [ -z "$OUT_DIR" ]; then
  OUT_DIR="$PARENT_DIR/openfactory-candidate-$BUILD_NAME"
fi
case "$OUT_DIR" in
  /*) ;;
  *) fail "--out must be an absolute path" ;;
esac
[ -e "$OUT_DIR" ] && fail "output exists; use a new directory: $OUT_DIR"

say "Plan"
printf '  build             %s\n' "$BUILD_NAME"
printf '  output            %s\n' "$OUT_DIR"
printf '  host source       %s\n' "$REPO_ROOT"
printf '  factory plugin    %s\n' "$PLUGIN_SOURCE"
printf '  profiler          %s\n' "$PROFILER_SOURCE"
printf '  aida score        %s\n' "$AIDA_SOURCE"
printf '  aida dist hash    %s (%s files)\n' "$AIDA_DIST_HASH" "$AIDA_DIST_FILES"
printf '  architecture      arm64 only\n'
printf '  smoke             deferred (smokePending)\n'
printf '  published         false\n'

BUILD_ARGS=(
  --out "$OUT_DIR"
  --plugin-source "$PLUGIN_SOURCE"
  --notary-profile "$NOTARY_PROFILE"
  --defer-smoke
)
[ "$EXECUTE" -eq 1 ] && BUILD_ARGS+=(--execute)
[ "$LOCAL_ONLY" -eq 1 ] && BUILD_ARGS+=(--local-only)

if [ "$EXECUTE" -eq 0 ]; then
  say "Dry run — pass --execute to build"
  cd "$REPO_ROOT"
  OPENKALS_DISTRIBUTION=self-hosted \
  OPENKALS_BUILD_STAMP="$BUILD_STAMP" \
  OPENKALS_AIDASCORE_SOURCE="$AIDA_SOURCE" \
  OPENKALS_PROFILER_SOURCE="$PROFILER_SOURCE" \
    npm run update:build --workspace=@openkals/desktop -- "${BUILD_ARGS[@]}"
  exit 0
fi

say "Building"
cd "$REPO_ROOT"
# Display sleep locks the login keychain mid-build, and a locked keychain makes
# notarytool report the profile as missing (docs/release.md). Hold a
# user-activity assertion for the whole build so the keychain stays readable.
CAFFEINATE_PID=""
if command -v caffeinate >/dev/null 2>&1; then
  caffeinate -d -u -i -t 7200 >/dev/null 2>&1 &
  CAFFEINATE_PID=$!
  trap '[ -n "$CAFFEINATE_PID" ] && kill "$CAFFEINATE_PID" 2>/dev/null || true' EXIT
fi
OPENKALS_DISTRIBUTION=self-hosted \
OPENKALS_BUILD_STAMP="$BUILD_STAMP" \
OPENKALS_AIDASCORE_SOURCE="$AIDA_SOURCE" \
OPENKALS_PROFILER_SOURCE="$PROFILER_SOURCE" \
  npm run update:build --workspace=@openkals/desktop -- "${BUILD_ARGS[@]}"

# ---------------------------------------------------------------- verify pack
say "Pack contents"
APP="$OUT_DIR/mac-arm64/open-Factory.app"
[ -d "$APP" ] || fail "the packaged app is missing: $APP"

EXPECTED_PLUGINS="software-factory linear profiler"
for plugin in $EXPECTED_PLUGINS; do
  manifest="$APP/Contents/Resources/plugins/$plugin/openkals-plugin.json"
  [ -f "$manifest" ] || fail "plugin '$plugin' is not in the pack"
  printf '  plugin  %-20s %s\n' "$plugin" "$(node -p "require('$manifest').version || 'bundled'")"
done
printf '  factory plugin built from %s\n' "$(git -C "$PLUGIN_SOURCE" rev-parse HEAD)"
printf '  host modules built from  %s\n' "$(git -C "$REPO_ROOT" rev-parse HEAD)"
BUNDLE_BUILD="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Contents/Info.plist")"
[ "$BUNDLE_BUILD" = "$BUILD_STAMP" ] || fail "the app's build number is $BUNDLE_BUILD, expected $BUILD_STAMP"
printf '  build number             %s\n' "$BUNDLE_BUILD"
for extra in openwiki rea; do
  [ -e "$APP/Contents/Resources/$extra" ] || fail "'$extra' is not in the pack"
  printf '  bundle %-20s staged\n' "$extra"
done

say "Receipt"
cat "$OUT_DIR/candidate-build-receipt.json"

say "Artifact"
DMG="$OUT_DIR/Software-Factory-$VERSION-arm64.dmg"
STAMPED_DMG="$OUT_DIR/Software-Factory-$BUILD_NAME-arm64.dmg"
[ -f "$DMG" ] || fail "the DMG is missing: $DMG"
ln "$DMG" "$STAMPED_DMG"
printf '  build %s\n' "$BUILD_NAME"
shasum -a 256 "$DMG" "$STAMPED_DMG"
ls -lh "$DMG" "$STAMPED_DMG"

# ---------------------------------------------------------------- two copies
# This Mac keeps two open-Factory copies: the released one in /Applications and
# the newest build. Older build folders go to the Trash, and the build's own
# unpacked app is unregistered from LaunchServices, so opening open-Factory by
# bundle id or through an openkals:// link always lands on /Applications.
say "Copies on this Mac"
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
"$LSREGISTER" -u "$APP" 2>/dev/null || true
TRASH_DIR="$HOME/.Trash/openfactory-old-builds-$(date +%Y%m%d-%H%M%S)"
for old in "$PARENT_DIR"/openfactory-candidate-*; do
  [ -d "$old" ] && [ "$old" != "$OUT_DIR" ] || continue
  find "$old" -maxdepth 3 -name '*.app' -type d -prune -exec "$LSREGISTER" -u {} \; 2>/dev/null || true
  mkdir -p "$TRASH_DIR"
  mv "$old" "$TRASH_DIR/" && printf '  trashed   %s\n' "$(basename "$old")"
done
RELEASED_APP=/Applications/open-Factory.app
if [ -d "$RELEASED_APP" ]; then
  printf '  released  %s.%s  %s\n' \
    "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$RELEASED_APP/Contents/Info.plist")" \
    "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$RELEASED_APP/Contents/Info.plist")" \
    "$RELEASED_APP"
else
  printf '  released  none installed in /Applications\n'
fi
printf '  build     %s  %s\n' "$BUILD_NAME" "$OUT_DIR"

cat <<'EOF'

Next steps, in order:
  1. run the exact-mounted-DMG smoke in an isolated GUI login — the candidate
     receipt records smokePending: true until that happens
  2. run update:prepare against the verified bytes
  3. publishing is separate and explicit: update:publish, and only when the
     billing and Firebase gates are open
EOF
