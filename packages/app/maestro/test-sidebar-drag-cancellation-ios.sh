#!/usr/bin/env bash
# iOS native regression harness for sidebar drag cancellation and recovery.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
FLOW_TEMPLATE="$REPO_ROOT/packages/app/maestro/sidebar-drag-cancellation-regression.yaml"
FLOW_TEMPLATE_DIR="$REPO_ROOT/packages/app/maestro"
OUT_DIR="/tmp/openkals-sidebar-drag-cancellation-$(date +%s)"
CLIENT_EXPORTS="$REPO_ROOT/packages/client/dist/daemon-client.js"
RELAY_EXPORTS="$REPO_ROOT/node_modules/@openkals/relay/dist/e2ee.js"
FIXTURE_ROOT=""
PROJECT_IDS_FILE="$OUT_DIR/project-ids.json"

export OPENKALS_MAESTRO_APP_ID="${OPENKALS_MAESTRO_APP_ID:-sh.openkals.debug}"
export OPENKALS_MAESTRO_DIRECT_ENDPOINT="${OPENKALS_MAESTRO_DIRECT_ENDPOINT:-127.0.0.1:6767}"
export OPENKALS_MAESTRO_DAEMON_WS_URL="${OPENKALS_MAESTRO_DAEMON_WS_URL:-ws://127.0.0.1:6767/ws}"
export OPENKALS_MAESTRO_DAEMON_HEALTH_URL="${OPENKALS_MAESTRO_DAEMON_HEALTH_URL:-http://127.0.0.1:6767/api/health}"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

require_command git
require_command curl
require_command maestro
require_command node
require_command perl
require_command xcrun

if [ ! -f "$CLIENT_EXPORTS" ] || [ ! -f "$RELAY_EXPORTS" ]; then
  echo "Missing client or relay build artifacts." >&2
  echo "Run: npm run build:server" >&2
  exit 1
fi

if ! curl --fail --silent --show-error --max-time 3 "$OPENKALS_MAESTRO_DAEMON_HEALTH_URL" >/dev/null; then
  echo "openKals daemon is unavailable at $OPENKALS_MAESTRO_DAEMON_HEALTH_URL" >&2
  exit 1
fi

FIXTURE_ROOT="$(mktemp -d /tmp/openkals-sidebar-drag-fixture-XXXXXX)"
export OPENKALS_MAESTRO_DRAG_A_NAME="000-openkals-drag-a-$(basename "$FIXTURE_ROOT")"
export OPENKALS_MAESTRO_DRAG_B_NAME="001-openkals-drag-b-$(basename "$FIXTURE_ROOT")"
export OPENKALS_MAESTRO_DRAG_Z_NAME="zzz-openkals-drag-z-$(basename "$FIXTURE_ROOT")"

mkdir -p "$OUT_DIR/flows"

if [ -z "${OPENKALS_MAESTRO_IOS_UDID:-}" ]; then
  export OPENKALS_MAESTRO_IOS_UDID
  OPENKALS_MAESTRO_IOS_UDID="$({ xcrun simctl list devices booted -j || true; } | node -e '
    let input = "";
    process.stdin.on("data", (chunk) => (input += chunk));
    process.stdin.on("end", () => {
      const devices = Object.values(JSON.parse(input).devices ?? {}).flat();
      const booted = devices.find((device) => device.state === "Booted");
      if (booted?.udid) process.stdout.write(booted.udid);
    });
  ')"
fi

if [ -z "$OPENKALS_MAESTRO_IOS_UDID" ]; then
  echo "No booted iOS simulator found." >&2
  exit 1
fi

render_flow() {
  local source="$1"
  local target="$2"
  perl -0pe '
    s/^appId: sh\.openkals$/appId: $ENV{OPENKALS_MAESTRO_APP_ID}/m;
    s/\$\{OPENKALS_MAESTRO_APP_ID\}/$ENV{OPENKALS_MAESTRO_APP_ID}/g;
    s/\$\{OPENKALS_MAESTRO_DIRECT_ENDPOINT\}/$ENV{OPENKALS_MAESTRO_DIRECT_ENDPOINT}/g;
    s/\$\{OPENKALS_MAESTRO_DRAG_A_NAME\}/$ENV{OPENKALS_MAESTRO_DRAG_A_NAME}/g;
    s/\$\{OPENKALS_MAESTRO_DRAG_B_NAME\}/$ENV{OPENKALS_MAESTRO_DRAG_B_NAME}/g;
    s/\$\{OPENKALS_MAESTRO_DRAG_Z_NAME\}/$ENV{OPENKALS_MAESTRO_DRAG_Z_NAME}/g;
  ' "$source" > "$target"
}

for project_name in \
  "$OPENKALS_MAESTRO_DRAG_A_NAME" \
  "$OPENKALS_MAESTRO_DRAG_B_NAME" \
  "$OPENKALS_MAESTRO_DRAG_Z_NAME"; do
  project_path="$FIXTURE_ROOT/$project_name"
  mkdir -p "$project_path"
  git -C "$project_path" init >/dev/null
  git -C "$project_path" checkout -b main >/dev/null 2>&1 || true
  git -C "$project_path" config user.name "openKals Maestro"
  git -C "$project_path" config user.email "maestro@openkals.local"
  printf '# Sidebar drag cancellation fixture\n' > "$project_path/README.md"
  git -C "$project_path" add README.md
  git -C "$project_path" commit -m "Initial commit" >/dev/null
done

cleanup() {
  if [ -s "$PROJECT_IDS_FILE" ]; then
    REPO_ROOT="$REPO_ROOT" PROJECT_IDS_FILE="$PROJECT_IDS_FILE" node --input-type=module <<'NODE' || true
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";

const moduleUrl = pathToFileURL(`${process.env.REPO_ROOT}/packages/client/dist/daemon-client.js`).href;
const { DaemonClient } = await import(moduleUrl);
const projectIds = JSON.parse(await readFile(process.env.PROJECT_IDS_FILE, "utf8"));
const client = new DaemonClient({
  url: process.env.OPENKALS_MAESTRO_DAEMON_WS_URL,
  clientId: `maestro-sidebar-drag-cleanup-${Date.now()}`,
  clientType: "cli",
  webSocketFactory: (url, options) => new WebSocket(url, { headers: options?.headers }),
});

try {
  await client.connect();
  for (const projectId of projectIds) {
    await client.removeProject(projectId).catch(() => undefined);
  }
} finally {
  await client.close().catch(() => undefined);
}
NODE
  fi
  rm -rf "$FIXTURE_ROOT"
}
trap cleanup EXIT

REPO_ROOT="$REPO_ROOT" FIXTURE_ROOT="$FIXTURE_ROOT" PROJECT_IDS_FILE="$PROJECT_IDS_FILE" node --input-type=module <<'NODE'
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import WebSocket from "ws";

const moduleUrl = pathToFileURL(`${process.env.REPO_ROOT}/packages/client/dist/daemon-client.js`).href;
const { DaemonClient } = await import(moduleUrl);
const projectNames = [
  process.env.OPENKALS_MAESTRO_DRAG_A_NAME,
  process.env.OPENKALS_MAESTRO_DRAG_B_NAME,
  process.env.OPENKALS_MAESTRO_DRAG_Z_NAME,
];
const client = new DaemonClient({
  url: process.env.OPENKALS_MAESTRO_DAEMON_WS_URL,
  clientId: `maestro-sidebar-drag-setup-${Date.now()}`,
  clientType: "cli",
  webSocketFactory: (url, options) => new WebSocket(url, { headers: options?.headers }),
});

try {
  await client.connect();
  const projectIds = [];
  for (const projectName of projectNames) {
    const payload = await client.addProject(`${process.env.FIXTURE_ROOT}/${projectName}`);
    if (payload.error || !payload.project) {
      throw new Error(payload.error ?? `addProject returned no project for ${projectName}`);
    }
    projectIds.push(payload.project.id);
    await writeFile(process.env.PROJECT_IDS_FILE, JSON.stringify(projectIds));
  }
} finally {
  await client.close().catch(() => undefined);
}
NODE

FLOW="$OUT_DIR/sidebar-drag-cancellation-regression.rendered.yaml"
render_flow "$FLOW_TEMPLATE" "$FLOW"
render_flow "$FLOW_TEMPLATE_DIR/flows/dev-client.yaml" "$OUT_DIR/flows/dev-client.yaml"
render_flow "$FLOW_TEMPLATE_DIR/flows/connect-direct-if-welcome.yaml" "$OUT_DIR/flows/connect-direct-if-welcome.yaml"

echo "Running sidebar drag cancellation regression on $OPENKALS_MAESTRO_IOS_UDID"
echo "Artifacts: $OUT_DIR"
(cd "$OUT_DIR" && maestro test "$FLOW" --udid "$OPENKALS_MAESTRO_IOS_UDID")
