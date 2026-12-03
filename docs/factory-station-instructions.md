# Station Goals and receipts

Read this and update the plugin pack + prompt renderer. Do not put JSON in the Factory Goal. Do not add a harness-wide station `goal` field.

The user's **Factory Goal** is the product sentence only (composer `/goal`, Brief, ledger `goal`). Each station **runs as a Station Goal**: that station's catalog **`instructions`** plus bundled **skill**. The Governor **runs as a Governor Goal**. Prompt labels:

- `Factory goal: {product}`
- `{Keyword} goal:` then the catalog instructions — Discovery, Design, Plan, Architecture, Implementation, Integration, Check, Handoff
- Governor: `Factory goal:` then `Governor goal:` (authorize the plan from the Factory Goal, keep pack roles and independent review, do not write product files)

Do not use a bare `Goal:` line. That collides with the Factory Goal. Floor Watch shows every role's Station Goal on demand, while Recover and diagnostics retain the same prompt charge. Overlay carries `instructions`; WatchTask may copy them. The JSON field stays `instructions`.

Built-in Software application, Pull request, Requirement change, Maintenance, and Simple app templates now carry concise practitioner-inspired defaults in their catalog Station Goal instructions and matching pack skills. They are attributed working principles, not personas or quotes. Discovery uses Jason Cohen's Simple, Lovable, Complete (SLC) lens with Teresa Torres's outcome/opportunity and Marty Cagan's product-risk lenses. Design derives a product-specific direction from users, market, and existing brand; it does not inherit Factory's theme. The changed built-ins have revision 3. A previously prepared run retains its persisted Station Goal; an unlaunched selection of revision 2 must refresh the catalog choice before starting. User-authored template instructions stay user-owned.

The intake PM and Governor use Boris Cherny-inspired working principles: inspect context before planning, choose a small verifiable scope, define concrete checks, and leave concise handoffs. This is a planning lens, not a persona or endorsement. It does not weaken user approval or independent review gates.

## Sequence (no overlap)

Earlier pages are inputs. A later station reads them and fills gaps only. It does not replace jobs, tokens, or a finished slice. When an earlier page is missing, the station writes what it needs and says so instead of waiting; the plugin's [architecture doc](../../Software-Factory-Plugins/docs/architecture.md) owns the handoff block every station gets.

| Role keyword   | Station ids                | Instruction writes (visible)                 | Does not do                    |
| -------------- | -------------------------- | -------------------------------------------- | ------------------------------ |
| Discovery      | `discovery`                | `docs/requirements.md`, `docs/test-cases.md` | App code, design, architecture |
| Design         | `design`                   | `docs/design.md`                             | Requirements, implementation   |
| Plan           | `approach`                 | `docs/plan.md`                               | Code, redesign                 |
| Architecture   | `architecture`             | Architecture notes / existing contract file  | UI rewrite, new product        |
| Implementation | `implementation`           | App + `tests/` for the current slice         | Re-plan, replace design        |
| Integration    | `integration`              | Runnable app, start command                  | New features                   |
| Check          | `*_review`, `checking`     | Verdict only                                 | Author product files           |
| Handoff        | `documentation`, `handoff` | `docs/verification.md`, `docs/handoff.md`    | Rebuild the app                |

Put the Station Goal charge in catalog `instructions` and the matching pack skill (not a harness-wide station `goal` field). Example Discovery charge: decipher the Factory Goal into audience, jobs, constraints, and outcomes; write the two `docs/` pages; do not write app source.

When a station starts, persist a visible **checklist** of what that role will complete to hit its station goal. Update the list as items land. Do not hide it under `.openfactory`.

- Discovery seeds jobs/outcomes in `docs/requirements.md` and `docs/test-cases.md` (that is the run checklist).
- Plan owns `docs/plan.md` as the ordered slice list.
- Other roles add or tick only their rows (Design → `docs/design.md` acceptance list; Implementation → the current slice in `docs/plan.md`; Check → pass/fail against those items).
- Last message is still the station receipt after the checked work exists.

Review checklists describe assessment work, not Maker build tasks. Recording a
failed outcome completes that assessment; the product still fails its acceptance
gate. Keep the plan as input and preserve author checklist rows and ticks.

## Pi session goal context

Managed Pi stations use the bundled first-party session extension. The Factory
goal, role instructions, station id and generation persist as branch data and
enter each turn as user-level task context. Concurrent stations in the same
working directory have separate contexts; there is no shared goal file. Factory
alone schedules continuation, cancellation, retries and receipt acceptance.
No external goal package is installed or required.

The host option `factoryManagedGoalContext: true` is explicit for Factory-created
Pi agents. It disables discovered extensions while explicitly loading the bundled
session extension; ordinary Pi chats retain their existing extensions. Required
MCP servers or configured extra extension flags fail before Factory Pi launch,
because their isolated loading is not yet supported. Factory settings explains
this limitation, exposes Pi diagnostics, and offers **Enable Pi** only when Pi is
disabled. Enabling changes host configuration only after the user presses it.

Pi is a transport rather than an independent vendor. Factory admits exact models
only when host catalog metadata supplies the matching native provider/model id
and bundled goal-support marker. Direct Anthropic, OpenAI, and Google bindings
use the same independence classes as their existing vendor providers. Unknown
and proxy vendors are excluded. Exact qualified binding classes persist in the
assembly and are checked again for plan authorization and restored review tasks;
a generic `pi` class cannot authorize independent review.

## Persistent receipt examples

Ship fill-in files in the bundled pack so every install has them (skills attach with the plugin):

- `skills/receipts/writer.ok.json` → `{"ok":true}`
- `skills/receipts/checker.accept.json` → `{"verdict":"accept","blocking":[]}`
- `skills/receipts/checker.reject.json` → `{"verdict":"reject","blocking":["…"]}`

State the same object inline in each skill markdown (discovery, design, approach, implementation, checker, …). Do not point a station at the file: it is in the pack, not the station's workspace, and an agent ran `find /` looking for it.

`renderStationPrompt`: after the skill, `Factory goal: {product}`, then `{Keyword} goal:` and that station's `instructions`. Last lines: when your files exist, the last message is exactly the receipt example. No extra keys. Codex and Claude stations also send `/goal` before that prompt. Normal stations use `{Keyword} goal: {instructions}`.

Simple app Makers use a short handoff-completion goal: their code, documentation, Maker-owned checklist items and passing local checks must be evidenced before the writer receipt. Address Checker findings when supplied; an initial build has none. Preserve pending Host/browser and independent-review rows. Their downstream receipts are not Maker handoff prerequisites. Each Then still names a workspace-relative test file; planned Host scenario definitions satisfy that mapping, while their execution stays pending until the Host receipt. Keep the Maker's test instruction scoped the same way: an unconditional request for executable browser tests contradicts this ownership and can trap the native completion hook before the Host step. Do not delete or relabel unmet rows to end a native goal.

The mandatory two-phase app Checker uses a short review-completion goal: Phase 1 finishes with a requirement-backed rejection or a valid host-verification request; Phase 2 finishes with an evidence-backed accept or reject after Factory supplies the immutable host receipt. A rejection completes the review without passing the product. Future Host/browser and review checklist rows stay pending until their evidence exists; Phase 1 must not send the Maker back merely to tick them. Unsupported pass claims still fail review. Use the short phase-specific completion condition for the native goal: native hooks can otherwise keep a read-only reviewer running until a Maker build checklist passes.

Claude and Codex receive the full rendered station request and explicit assigned directory in system context at creation, before native goal activation starts work. The same canonical request remains the ordinary task message. An ordinary message alone arrives too late to guide the first autonomous goal actions; keep the current Checker phase in both contexts. Factory selects the phase from the pack and station state. Do not infer it from provider prose or clear the goal to advance. Native goal setup runs out of band before the ordinary station message, so the provider goal slot shows the current objective. Factory requires the host's native Codex goal-control capability for Codex stations. A validated receipt completes only its owned station or review phase; Factory confirms native completion and a stopped turn before handing off. Unknown ownership or settlement blocks restart and linked replacement even when the agent displays idle. Preserve newer user goals and the successful conversation. This completion does not pass the product acceptance gate. Claude starts working as soon as it sets the goal; its local confirmation acknowledges setup, while the later result completes work. Waiting for completion as setup makes a slow writer look like a failed command. Keep work events visible during setup. A stopped Claude owner does not prove its Bash, MCP or other external processes stopped; unconfirmed cleanup retains the writer and blocks replay.

Check Phase 1 is not that accept receipt. Until a host receipt is in context, the last message is the host-verification envelope (`needs_host_verification` + `hostVerificationRequest` with `schemaVersion` 1 and `kind` `host_browser_request`, actions `fill`/`click`/`reload`/`expect_visible`/… — `fill` carries `value`, `expect_text` carries `contains`, `expect_checked` carries `equals`). Phase 2 uses the accept/reject receipts. Do not dump JSON Schema.

`WRITER_RECEIPT_CONTINUATION` sends `{"ok":true}`, not “a nonempty JSON receipt.”

Accept a markdown-fenced copy of that **same** object so one fence does not fail the station. Extra keys such as optional `paths` still complete. Do not fail a landed writer for a missing essay JSON. `incomplete_handoff` is for a missing receipt after continuation, not a fence or extra key.

Browser scenarios cover observable UI promises. Source-only asset/dependency checks and Markdown file checks belong to source review and the Host baseline. A mixed file/UI outcome still needs its browser scenario; excluding a source-only outcome from browser coverage does not pass it.

Targets use `by test_id` plus `value`, or `by role` plus `name`, nested under `target` or flattened on the step. `alert` and `status` may omit `name`. At most 16 steps per scenario, 32 across the request. Roles are `button`, `link`, `textbox`, `combobox`, `spinbutton`, `checkbox`, `radio`, `alert`, `status`, `heading`, or `region`.

Hidden `.openfactory/` stays operational (ids, revision, lease, checkpoint, digests). Do not write briefs there.

## Out of scope

Fat `intent-contract` rewrite. Changing the user's Factory `goal`.

## Tests

These cases recorded Floor Factory behavior for the F10 cut. A heading string in isolation is not a pass. Targeted only — see the [historical roadmap](../ROADMAP_HISTORY_2026-09.md).

### Station Goals

**F10-S1 Station prompt.** Given a station with catalog `instructions`. When `renderStationPrompt` runs. Then the send contains `Factory goal: {product}`, then `{Keyword} goal:` and those instructions, then the exact receipt object. Never a bare `Goal:` line. Discovery, Plan, Implementation, and Check each get their keyword plus charge. Encoded in `skill-renderer.test.ts`.

**F10-S2 Keyword map.** Given pack roles and Simple app ids (`station_maker`, `station_checker`). When Floor or prompt asks for a heading. Then Maker is Implementation goal, Checker is Check goal, Governor is Governor goal. Encoded in `station-role.test.ts`.

**F10-S3 Watch cards.** Given overlay or ledger `instructions`. When Watch paints. Then each role card keeps its charge collapsed; opening it shows `{Keyword} goal` plus the charge (tick-suffix stripped). Old overlays without `instructions` keep the seat fallback. Encoded in `watch-squads.test.ts` and the Watch client tests.

**F10-S4 Simple app charges.** Given catalog Simple app. When Maker and Checker card charges open. Then Maker body is “Build the app and tests/ …” (no re-plan). Checker body is “Verdict only …” (no product files). Encoded in `watch-squads.test.ts` and `app-maker-checker.contract.test.ts`.

**F10-S5 Ledger copy.** Given a planned station with `instructions`. When `projectFloorSnapshot` builds Watch. Then Governor carries the authorize-plan charge and the worker copies Station Goal instructions. Encoded in `project-floor.test.ts`.

**F10-S6 Recover overlay.** Given a live overlay merge (Recover / diagnostics). When `applyOverlay` keeps tasks. Then Station Goal and Governor Goal `instructions` survive on Watch tasks. Encoded in `floor-overlay.test.ts`.

**F10-S7 Visible checklist.** Given a station start. When `persistStationRoleChecklist` runs. Then that role’s `docs/` pages gain `## Checklist`; existing ticks stay; a read-station revert keeps `docs/`. Check ticks belong on the Factory repo. Encoded in `station-checklist.test.ts`.

### Governor Goal

**F10-G1 Plan send.** Given Governor plan emit. When the host `send` runs. Then the text contains `Factory goal: {product}` then `Governor goal:` (authorize the plan, keep pack roles and independent review, do not write product files). Never `Goal: {product}`. Encoded in `governor.test.ts`.

**F10-G2 Recovery send.** Given a stalled station. When Maya recovery `send` runs. Then the same Factory goal then Governor goal labels. Encoded in `governor.test.ts`.

**F10-G3 Watch Governor card.** Given no overlay instructions on the Governor task. When Watch paints. Then the card still shows Governor goal plus the authorize-plan charge. Encoded in `watch-squads.test.ts`.

### Visible docs

**F10-D1 Disk pages.** Given a finished Factory. When delivery materializes knowledge. Then `docs/brief.md`, `requirements.md`, `design.md`, `plan.md`, `test-cases.md`, `verification.md`, and `handoff.md` exist. Machine JSON stays under `.openfactory`. Encoded in `visible-docs.test.ts`.

**F10-D2 Findings on disk.** Given Maker vs Checker catches. When `docs/verification.md` upserts. Then a **Maker and Checker findings** section names both hosts, independence, the finding text, and resolved|open|exhausted. Author narrative outside that section stays. Encoded in `visible-docs.test.ts`.

**F10-D3 Floor Brief and Wiki.** Given those `docs/` pages. When Floor Wiki and Brief open. Then Wiki says visible pages live in `docs/`. Brief shows the Factory Goal product sentence. Click `factory-stage-brief`, not the Wiki page tab whose name also starts with Brief (`docs/brief.md`). Encoded in live `software-factory-station-goals.local.spec.ts` and `factory-floor-tabs.test.ts`.

### Maker vs Checker findings

**F10-V1 Codex vs Claude after accept.** Given Codex authored and Claude bounced, then accept. When Verification and Watch render. Then Named misses are empty. Named findings, both Watch cards, and the pair Observation keep the catch summary. Status is resolved. Copy is not “Checker accepted.” Encoded in `verification-board.test.ts`.

**F10-V2 Claude vs Codex after accept.** Same as F10-V1 with hosts reversed, plus `docs/verification.md` markdown. Encoded in `verification-board.test.ts`.

**F10-V3 OpenCode vs Claude first pass.** Given OpenCode Maker and Claude Checker with no bounce. When Verification renders. Then both hosts and `independent` appear on Named findings and pair Creator/Reviewer. Encoded in `verification-board.test.ts`.

**F10-V4 OpenCode vs Claude after bounce-accept.** Given a bounce then accept. When Verification and Watch render. Then the catch summary stays on Named findings, pair Observation, and both Maker and Checker cards. Encoded in `verification-board.test.ts`.

**F10-V5 Compact and wide share rows.** Given `verificationPairRows`. When compact stacks Creator / Reviewer / Observation / Fix and wide paints the table. Then both consume the same rows (both hosts and the finding text). Encoded in `verification-board.test.ts` plus `factory-panes.client.tsx` `VerificationPairTable`.

**F10-V6 Exhausted stays open.** Given checking exhausted. When Verification summarizes. Then Named misses still list the finding. Encoded in `verification-board.test.ts`.

### Occupancy and delivery copy

**F10-O1 WORKING.** Given a live Maker host turn. When Floor and the sidebar paint. Then WORKING and occupancy match. Checker overlay `started` with an idle host does not occupy and does not paint WORKING. Encoded in `watch-squads.test.ts` and `machine-instances.test.ts`.

**F10-O2 Missing runnable.** Given stations completed without a runnable receipt. When Floor offers the next run. Then the title is “Stations finished. Delivery is not done.” Recover names the host check. Encoded in `factory-next-run.test.ts`.

### Isolated live Floor

**F10-LIVE.** Given catalog Simple app, OpenCode Maker + Claude Checker, disposable `~/OpenkTest/factory-e2e`, isolated daemon (never 6767). When the Factory runs to verified. Then:

1. Watch keeps Governor goal, Implementation goal, and Check goal compact by default; opening each shows its full catalog charge.
2. Snapshot Factory Goal contains the product sentence and does not carry a station charge.
3. Disk `docs/` pages exist (F10-D1). `docs/verification.md` records OpenCode → Claude catches when any exist.
4. Verification default surface names both hosts; pair table names OpenCode and Claude; catch summaries stay; “Checker accepted.” is absent.
5. Floor Watch still shows the catch on **both** Maker and Checker cards after Verification.
6. Wiki and Brief pass F10-D3.

Encoded in `packages/app/e2e/browser/software-factory-station-goals.local.spec.ts`. `npm run test:e2e:factory-local` from `packages/app`. Delivery wait polls `factory.snapshot`; if the Floor tab closes, the spec opens a new page after verified.

Host-browser parse still accepts flattened role locators and unnamed `alert`/`status` targets so a live Checker persistence journey can reach host Chrome. The verification worktree restores to the Maker capture before host Chrome so a live Checker tick cannot fake a missing-Chrome blocker.

### F11 verification

**F11-V1 Docs are the evidence.** Given outcomes and acceptance text in `docs/test-cases.md` Then lines. When the Checker and the host browser run. Then they judge that text. Hidden JSON keeps ids and revision. A fat statement body is not required when those Then lines exist. An old run whose contract already has statement and evidence, and whose docs have no Then lines, stays readable. `docs-intent.test.ts`, `host-browser-verification.test.ts`, `visible-docs.test.ts`, and `verification-board.test.ts` stay green.

**F11-V2 Host timeout stays visible.** Given host Chrome or the final review passes the station timeout. When Verification renders. Then Named misses still list “Host check timed out. The app did not become ready in time.” The receipt uses that sentence. Wide, compact, and product-look checks stay required. Do not accept delivery because the wait ended. Encoded in `start-preview.test.ts` and `verification-board.test.ts`.
