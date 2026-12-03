#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

SOURCE_SHA="$(git rev-parse HEAD)"
EXPECTED_SHA="${EXPECTED_HOST_SHA:-$SOURCE_SHA}"
EVIDENCE_DIR="${BATCH0_ANDROID_EVIDENCE_DIR:-$REPO_ROOT/batch0-android-native-evidence}"
STATE_DIR="${BATCH0_ANDROID_STATE_DIR:-${RUNNER_TEMP:-/tmp}/batch0-android-native-state}"
OPENKALS_HOME="$STATE_DIR/openkals-home"
FIXTURE_DIR="$STATE_DIR/fixture-project"
COMMAND_LOG="$EVIDENCE_DIR/logs/commands.log"
ASSERTIONS="$EVIDENCE_DIR/assertions.ndjson"
APP_ID="sh.openkals"
DAEMON_PID=""
RUN_STATUS="failed"

mkdir -p "$EVIDENCE_DIR"/{apk,logs,screenshots,source,tool-versions,agent-device} "$OPENKALS_HOME" "$FIXTURE_DIR"
: >"$COMMAND_LOG"
: >"$ASSERTIONS"

run_logged() {
  printf '$' >>"$COMMAND_LOG"
  printf ' %q' "$@" >>"$COMMAND_LOG"
  printf '\n' >>"$COMMAND_LOG"
  "$@" 2>&1 | tee -a "$COMMAND_LOG"
}

record_assertion() {
  node scripts/batch0-android-native-evidence.mjs record \
    --out "$ASSERTIONS" --id "$1" --status "$2" --detail "$3"
}

wait_for_daemon() {
  node --input-type=module - <<'NODE'
import net from "node:net";
const deadline = Date.now() + 30_000;
while (Date.now() < deadline) {
  const connected = await new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port: 6768 });
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
  if (connected) process.exit(0);
  await new Promise((resolve) => setTimeout(resolve, 250));
}
throw new Error("Isolated daemon did not listen on 127.0.0.1:6768");
NODE
}

start_daemon() {
  local generation="$1"
  env \
    OPENKALS_HOME="$OPENKALS_HOME" \
    OPENKALS_LISTEN="127.0.0.1:6768" \
    OPENKALS_CORS_ORIGINS="*" \
    OPENKALS_LOG_FORMAT="json" \
    node packages/server/dist/scripts/supervisor-entrypoint.js \
    >>"$EVIDENCE_DIR/logs/daemon-${generation}.log" 2>&1 &
  DAEMON_PID="$!"
  wait_for_daemon
}

stop_daemon() {
  if [[ -n "$DAEMON_PID" ]] && kill -0 "$DAEMON_PID" 2>/dev/null; then
    kill -TERM "$DAEMON_PID"
    wait "$DAEMON_PID" || true
  fi
  DAEMON_PID=""
}

finalize() {
  local exit_code="$?"
  stop_daemon
  RUN_STATUS="failed"
  if [[ -f "$OPENKALS_HOME/daemon.log" ]]; then
    cp "$OPENKALS_HOME/daemon.log" "$EVIDENCE_DIR/logs/daemon-file.log"
  fi
  adb logcat -d -v threadtime >"$EVIDENCE_DIR/logs/android-logcat.txt" 2>&1 || true
  node scripts/batch0-android-native-evidence.mjs assert-no-fatals \
    --log "$EVIDENCE_DIR/logs/android-logcat.txt" \
    --out "$EVIDENCE_DIR/logs/fatal-audit.json" \
    && record_assertion fatal_logs passed "Android logcat contains no fatal native or React Native signature." \
    || exit_code=1
  if compgen -G "$EVIDENCE_DIR/screenshots/*.png" >/dev/null; then
    node scripts/batch0-android-native-evidence.mjs audit-colors \
      --screenshots "$EVIDENCE_DIR/screenshots" \
      --out "$EVIDENCE_DIR/color-audit.json" \
      && record_assertion visual_audit passed "Screenshot matrix satisfies theme luminance and Lemon/Tangerine pixel budgets; grayscale derivatives retained." \
      || exit_code=1
  fi
  if [[ "$exit_code" -eq 0 ]]; then RUN_STATUS="passed"; fi
  node scripts/batch0-android-native-evidence.mjs finalize \
    --evidence-dir "$EVIDENCE_DIR" --source-sha "$SOURCE_SHA" --status "$RUN_STATUS" || true
  exit "$exit_code"
}
trap finalize EXIT

[[ "$EXPECTED_SHA" =~ ^[0-9a-f]{40}$ ]]
test "$SOURCE_SHA" = "$EXPECTED_SHA"
! git symbolic-ref -q HEAD
printf '%s\n' "$SOURCE_SHA" >"$EVIDENCE_DIR/source/host-sha.txt"
git status --short >"$EVIDENCE_DIR/source/pre-build-status.txt"
test -z "$(git status --porcelain)"

node --version >"$EVIDENCE_DIR/tool-versions/node.txt"
npm --version >"$EVIDENCE_DIR/tool-versions/npm.txt"
java -version >"$EVIDENCE_DIR/tool-versions/java.txt" 2>&1
adb version >"$EVIDENCE_DIR/tool-versions/adb.txt"
emulator -version >"$EVIDENCE_DIR/tool-versions/emulator.txt" 2>&1
agent-device --version >"$EVIDENCE_DIR/tool-versions/agent-device.txt"
test "$(cat "$EVIDENCE_DIR/tool-versions/agent-device.txt")" = "0.21.16"

run_logged npm run build:server
run_logged npm run build:app-deps
run_logged npm run build:terminal-webview --workspace=@openkals/app
(
  cd packages/app
  run_logged env APP_VARIANT=production OPENKALS_DISTRIBUTION=official \
    npx expo prebuild --platform android --clean --non-interactive
  grep -A12 'release {' android/app/build.gradle >"$EVIDENCE_DIR/apk/signing-config.txt"
  grep -q 'signingConfig signingConfigs.debug' "$EVIDENCE_DIR/apk/signing-config.txt"
  ./android/gradlew -p android --version >"$EVIDENCE_DIR/tool-versions/gradle.txt"
  run_logged env APP_VARIANT=production OPENKALS_DISTRIBUTION=official \
    ./android/gradlew -p android app:assembleRelease --no-daemon --max-workers=1 \
    -Dorg.gradle.parallel=false -Dorg.gradle.jvmargs=-Xmx3072m \
    -PreactNativeArchitectures=x86_64
)

APK_SOURCE="packages/app/android/app/build/outputs/apk/release/app-release.apk"
APK="$EVIDENCE_DIR/apk/open-Factory-official-release-x86_64.apk"
test -f "$APK_SOURCE"
cp "$APK_SOURCE" "$APK"
run_logged apksigner verify --verbose --print-certs "$APK"
apksigner verify --print-certs "$APK" >"$EVIDENCE_DIR/apk/certificate.txt"
grep -q 'CN=Android Debug' "$EVIDENCE_DIR/apk/certificate.txt"
aapt dump badging "$APK" >"$EVIDENCE_DIR/apk/badging.txt"
grep -q "package: name='sh.openkals'" "$EVIDENCE_DIR/apk/badging.txt"
grep -q "application-label:'open-Factory'" "$EVIDENCE_DIR/apk/badging.txt"
record_assertion apk_release passed "Official production release APK built locally for x86_64 with evidence-only Android debug signing."

if [[ -n "$(adb shell pm path "$APP_ID" | tr -d '\r')" ]]; then
  echo "Fresh emulator unexpectedly already contains $APP_ID" >&2
  exit 1
fi
run_logged adb install "$APK"
record_assertion fresh_install passed "Installed once on a fresh emulator without replacement flags."
run_logged adb reverse tcp:6768 tcp:6768
adb shell getprop ro.build.version.sdk >"$EVIDENCE_DIR/tool-versions/android-api.txt"
test "$(tr -d '\r' <"$EVIDENCE_DIR/tool-versions/android-api.txt")" = "35"
adb shell wm size >"$EVIDENCE_DIR/tool-versions/android-display.txt"
adb logcat -c

FLOW_DIR="$REPO_ROOT/packages/app/e2e/mobile/agent-device/batch0-android-native"
replay_flow() {
  local name="$1"
  run_logged agent-device replay "$FLOW_DIR/$name.android.ad" \
    --env "APP_ID=$APP_ID" --env "EVIDENCE_DIR=$EVIDENCE_DIR" --timeout 120000
}

run_logged adb shell cmd uimode night no
run_logged adb shell am force-stop "$APP_ID"
replay_flow fresh-profile
record_assertion fresh_light passed "Fresh profile rendered in system Light mode with native scanner entry visible."

replay_flow scanner
record_assertion scanner passed "Native QR scanner permission surface rendered from the public onboarding action."

run_logged adb shell cmd uimode night yes
run_logged adb shell am force-stop "$APP_ID"
replay_flow fresh-system-dark
record_assertion fresh_dark passed "System-following fresh profile rendered after Android switched to Dark mode."

run_logged adb shell cmd uimode night no
run_logged adb shell am force-stop "$APP_ID"
replay_flow save-appearance
record_assertion saved_theme_high_text passed "Selected explicit Dark and 21 px UI text through Appearance."

run_logged adb shell am force-stop "$APP_ID"
replay_flow appearance-persisted
record_assertion renderer_restart_persistence passed "Renderer restart retained explicit Dark and 21 px UI text."
record_assertion invalid_theme_fallback not_reachable "No public native control can store an invalid theme identifier; internal storage was not mutated."

run_logged adb shell pm clear "$APP_ID"
start_daemon 1
printf '# Batch 0 Android fixture\n' >"$FIXTURE_DIR/README.md"
run_logged env OPENKALS_HOME="$OPENKALS_HOME" \
  node packages/cli/dist/index.js workspace create --isolation local \
  --path "$FIXTURE_DIR" --title "Batch 0 Android" --host 127.0.0.1:6768 --json
replay_flow connect-terminal
record_assertion compact_terminal passed "Public direct connection opened the compact workspace and executed a terminal command."

stop_daemon
start_daemon 2
run_logged adb shell am force-stop "$APP_ID"
replay_flow daemon-restart-persisted
record_assertion daemon_restart_persistence passed "The exact saved host/workspace returned after the isolated daemon restarted on port 6768."

git status --short >"$EVIDENCE_DIR/source/post-run-status.txt"
test -z "$(git status --porcelain)"
