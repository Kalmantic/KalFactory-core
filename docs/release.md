# Local desktop candidates

Build unpublished arm64 Mac candidates from clean, pushed sources. Never install
into `/Applications`, restart the user's daemon or publish an update as part of
candidate preparation.

## Sources

Clone Software-Factory-Core, Software-Factory-Plugins and Software-Factory-Inspector
as sibling directories. Install Core dependencies and build its workspace stack,
then install the plugins and build Inspector's engine. Keep tracked sources clean
and pushed before packing; do not commit while a pack is running.

```sh
scripts/release-candidate.sh --execute \
  --notary-profile your-existing-keychain-profile \
  --out /absolute/path/to/a-new-candidate-directory
```

The script builds a self-hosted candidate, stages Factory, Bottleneck Inspector,
Linear, OpenWiki and REA, signs with hardened runtime, tests the signed app,
then submits to Apple, staples and records a receipt. It uses no GitHub CI and publishes no packages or channels.

## Before packing

Run the focused source regressions, typecheck, lint and formatting first. For
local cheap-model execution checks, use `npm run qa:pre-dmg:auto`. It pins Codex
to GPT-6-Luna at low reasoning and checks automatic workspace edits plus native
Factory and PR maker/checker graphs. It also checks Haiku 4.5 in Accept File Edits
mode with a $0.12/four-turn session cap. Haiku 4.5 does not support Claude Auto
mode; that combination must fail explicitly rather than switching model or
bypassing approvals.

The harness uses disposable daemon/project state and random ports, preserves the
production daemon, and writes receipts under `OPENKALS_PRE_DMG_EVIDENCE_DIR` or a
new temporary directory. It runs real paid turns only when explicitly invoked.
Its two-station Factory/PR plans cover execution, not the entire planning,
GitHub intake or product/browser-verification flow. Record that scope separately
from exact-package UI acceptance.

For run-until-complete or checkpoint changes, run the sibling Plugins proof with
`npm run proof:checker-browser -- --next-day --luna` and
`npm run proof:checker-browser -- --next-day`. Each uses a real opposite-family
Luna/Haiku Maker to write a fixed source specification, then persists a legacy
checkpoint with expired deadlines and eleven prior Checker attempts. It restarts
a private daemon and requires the exact pinned Checker to finish both browser
phases, with the completed Maker record and captured metadata unchanged. The
outer test deadline and cheap-model dollar/turn caps are test controls. Record
that this covers native engine/file/daemon recovery and fixed product evidence,
without a live planner or unconstrained product-generation claim. Keep user
Stop/pause and explicit finite-limit regressions alongside it. For discovery and
Medic coverage, run `npx tsx packages/desktop/e2e/factory-checkpoint-restart.mjs`
with a fresh evidence directory and `--next-day`, then repeat with a separate
directory and `--next-day --user-paused`. These public-RPC cases use local provider
shims without inference; they verify a real process restart, next-day checkpoint
eligibility, completed Maker preservation and the user-pause fence.

When Checker handoff changes, run `npm run proof:codex-checker` and
`npm run proof:claude-host-correction` from the sibling Plugins checkout. These
bounded Luna and Haiku checks cover Phase 1 and a same-agent target correction;
Luna also receives an active conversation message. Their two-marker fixture
does not establish browser or product acceptance. Run
`npm run proof:checker-browser -- --luna` and `npm run proof:checker-browser`
in Plugins for real two-phase Luna and Haiku checks around host browser evidence.
Preflight the fixture without model calls using
`npm run proof:checker-browser -- --host-only`. The fixture seeds its source
without a live Maker or planner and narrows review guidance to its approved
journey. Six desktop/compact captures cover archive, return and reload states.
It exercises smooth scrolling, exact single-action evidence and a fresh final
Checker under the original station deadline. Keep full generated-app intake
results separate: generation quality can exhaust its budget while the Checker
handoffs themselves succeed.

The fixed-artifact browser proof keeps a private process signal boundary and
uses Codex Full Access or Claude Bypass only inside that fixture. macOS rejects
nesting Codex Auto's native sandbox there (`sandbox_apply: Operation not
permitted`). That proof makes no Auto-mode claim; use the separate Auto harness
above for that evidence. Do not add a production fallback from Auto to Full Access.

The after-sign gate launches the real signed app with a retained owner from an
older installation. Desktop and compact layouts must allow a workspace mutation
without Firebase login, retain the owner, and reject an unapproved browser. It
also checks that no Firebase SDK is packaged. The gate uses temporary app/daemon
state and no model inference. Any failure prevents Apple submission. Disabling
the broader Factory smoke does not skip this gate.

When intake or planner instructions change, run `npm run qa:pre-dmg:intake`
before packing. It exercises the public Build now RPC through real Luna planning
and implementation, an independent Haiku Checker, and host-owned browser
verification. It pins those cheap models, caps Haiku sessions, uses disposable
state and per-runtime signal isolation, and records a terminal Factory receipt.
The test owns its Chrome process outside the signal sandbox; that test adapter
keeps Chrome's native sandbox enabled. It does not use the production daemon or
GitHub CI.

## Local-only testing

When signing credentials are unavailable, use `--local-only --execute` with a
fresh output directory. Source cleanliness/push checks and arm64 constraints
still apply. This creates an ad-hoc-signed test app and verifies its DMG image;
it performs no Apple submission and grants no Gatekeeper/notarization claim.
The receipt marks notarization pending. Use the normal command for a notarized
candidate when the Keychain is available.

## Signing on this Mac

Use an existing Developer ID Application certificate/private-key identity and
notarization Keychain profile. Keep their private material in Keychain. A locked
login keychain can report the profile as missing. Validate access before starting
and keep the login awake through signing and submission.

Native modules must use the platform SDK selected by the developer directory;
the candidate build resolves it with `xcrun -sdk macosx --show-sdk-path`.

## Verify the artifact

Verify the app and DMG signatures, Apple's acceptance, stapling and Gatekeeper.
Mount the exact DMG and test its app using isolated app/daemon state and a random
port. Leave the user's production daemon and its agents untouched. Disable URL
handler registration in automated smoke. Record the artifact SHA-256, plugin
loading, Inspector report, relevant UI checks and any remaining limitations.

The canonical separate-GUI-login/VM smoke remains a distinct acceptance step.
A current-login smoke with temporary data must be recorded as such. Keep
`smokePending` true until the required smoke is satisfied. Never claim a run,
test, signature or notarization succeeded without its evidence.
