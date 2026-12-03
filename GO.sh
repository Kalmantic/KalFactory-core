#!/usr/bin/env bash
# One-line goal briefing for any acting agent. Run this, read what it prints,
# then execute the goal autonomously. Do not wait on the user between steps.
#
#   bash GO.sh
#
set -euo pipefail
cd "$(dirname "$0")"

echo "=== openKals active goal (autonomous execution authorized) ==="
echo
echo "Read these, in order, then act:"
echo "  1. CURRENT_GOAL.md          — objective, order, autonomy contract, constraints"
echo "  2. PENDING_REQUIREMENTS.md  — requirements inventory, evidence state, preserved files"
echo "  3. CODING_AGENT_HANDOFF.md  — live-test harness, prior run outcomes"
echo "  4. TODO.md                  — execution queue"
echo "  5. CLAUDE.md                — repository instructions"
echo
echo "Objective: make multi-agent Factory runs reliably deliver, then ship Playbooks"
echo "(agent-authored reusable multi-agent workflows; users never hand-write YAML)."
echo
echo "Rules that are not optional:"
echo "  - Do not wait on the user. Decide, record the decision, continue."
echo "  - Only stop for: publishing, /Applications install, channel movement,"
echo "    daemon 6767 interference, expensive test models, credential changes,"
echo "    or deleting a preserved file."
echo "  - Cheap models only for live tests (Haiku, Luna-low; Pi/MiniMax Flash/"
echo "    OpenCode Muse only if actually available)."
echo "  - Focused vitest files only; no CI, no full local suite."
echo "  - Land clean pushed main in batches ([skip ci]); no DMG until a batch"
echo "    is meaningful; candidates stay unpublished."
echo "  - Never weaken budgets, ownership fences, or acceptance gates."
echo
echo "Current checkouts:"
git status --short --branch
echo "  factory-plugin:"; git -C ../Software-Factory-Plugins status --short --branch
echo
echo "Next action: see CURRENT_GOAL.md order, step 1."
