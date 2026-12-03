#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
export OPENKALS_PRE_DMG_EVIDENCE_DIR="${OPENKALS_PRE_DMG_EVIDENCE_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/software-factory-pre-dmg.XXXXXX")}"
mkdir -p "$OPENKALS_PRE_DMG_EVIDENCE_DIR"

OPENKALS_PRE_DMG_AGENT_CASE=luna-auto node --import tsx packages/desktop/e2e/pre-dmg-agent-auto.mjs
OPENKALS_PRE_DMG_AGENT_CASE=haiku-edits node --import tsx packages/desktop/e2e/pre-dmg-agent-auto.mjs
node --import tsx packages/desktop/e2e/pre-dmg-factory-pr-auto.mjs
printf 'Pre-DMG model evidence: %s\n' "$OPENKALS_PRE_DMG_EVIDENCE_DIR"
