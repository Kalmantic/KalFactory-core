# Factory Builder

Status: 0.78 conversational intake refinement  
The bundled `Software-Factory-Plugins` repository owns this implementation.

Host impact: optional host-owned agent conversation capability for workspace panels

## Decision

Factory Builder is the reusable-template authoring surface inside the Software Factory plugin. It uses the plugin's packs, provider discovery, native engine, recovery, and Factory Floor. The first release does not add an openKals workflow domain or another plugin.

A **Factory template** is a reusable definition. A **Factory** is one execution pinned to a template revision.

Two editing surfaces have different ownership:

| Surface          | Opens from                         | Changes                                                     | Lifetime               |
| ---------------- | ---------------------------------- | ----------------------------------------------------------- | ---------------------- |
| Factory Builder  | New Factory template library       | Stations, roles, instructions, models, checks, dependencies | Reusable host template |
| Adjust run order | Factory Floor before plan approval | Extra precedence between stations in the formed plan        | One Factory run        |

Run order keeps pack relationships locked and can remove only precedence it added. It is a full-page Factory Floor surface with one vertical reading path, not a modal or side inspector. The required workflow appears first and optional waits for the selected station follow it. A clean graph has only **Back**; **Save and return** appears after a change. It does not add stations, tune models, or update the source template.

## 0.77 boundary

0.77 includes:

- a template library in New Factory;
- immutable built-ins and user-owned clones;
- one responsive, vertically ordered graph editor on wide and compact layouts;
- add, duplicate, remove, order, and configure stations within the selected execution profile;
- Auto, Prefer, and Require provider/model choices;
- server validation against graph, host, and pack constraints;
- saved user drafts with revision history;
- target-aware Factory preparation;
- compilation into the existing `FactoryPlan` and `native.v1` engine;
- an immutable template snapshot for every run;
- the existing Floor for approval, execution, stop, resume, recovery, and evidence.

The release does not include:

- execution of `general.v1` templates;
- arbitrary station types, conditional edges, drawn retry loops, or human approval stations;
- per-station hosts or cross-host scheduling;
- editing an active Factory topology;
- published revisions, import/export, or schedules tied to a template revision;
- a free-drag canvas.

## User flow

1. New Factory asks for a short idea and a project folder. Simple app is the default; templates and customization remain secondary.
2. **Continue** prepares the project and opens **Plan Factory**, a conversation with one planning agent. It does not start the Maker or Checker.
3. The host's existing agent chat handles typing, voice transcription, document attachments, model controls, permissions, and history. The planner clarifies the intended user outcome and maintains a brief; it is instructed not to build the app.
4. Documents are copied into intake-owned storage before their message is sent. If capture fails, keep the draft and show the error. Attachment snapshots survive removal of the upload source.
5. **Review brief** opens a full-page, editable copy of the current brief. The user can return to the conversation without losing it. Unsupported non-document attachments remain available to the planner, with that handoff limitation stated in the UI.
6. **Start Factory** approves the displayed brief and document snapshot. The server checks the intake revision, brief digest, and idle planner before starting once. An active turn, changed brief, or missing document blocks start with an actionable error.
7. Start revalidates providers and the pinned workflow, then runs Maker → Checker on Floor. The original idea and approved brief remain available in intake history.
8. Floor remains the place to monitor, steer, stop, restart, and recover execution. Reloading Plan Factory restores the planning session; it does not start a Factory.

New PR and scheduled Factory launches keep their existing direct-start contracts. The conversational path is for interactive New Factory creation.

### Intake ownership and verification

The host owns the conversation component and rejects agents outside the selected workspace. The plugin owns project preparation, planner identity, canonical brief, captured documents, and explicit approval. Use a separate intake record; do not turn a partially described idea into a running Factory ledger.

Prepare is idempotent. Repeated capture deduplicates bytes without overwriting different files with the same name. Approval is serialized and durable so retries cannot launch a second Factory. Closing the view leaves the draft session recoverable.

Verify short idea → chat, a document attachment, a follow-up change, editable review, and one approved Maker–Checker start. Check that no execution station starts before approval, failed document capture retains the composer draft, stale review is rejected, and reload restores the conversation at desktop and compact widths. Voice reuses the existing dictation path; a visible microphone alone is not proof of recording/transcription behavior.

## Template library

The library shows execution availability on every card.

| Built-in             | Profile                | Target           | 0.77 action    |
| -------------------- | ---------------------- | ---------------- | -------------- |
| Simple app           | `app-maker-checker.v1` | New project      | Use template   |
| Software application | `software-delivery.v1` | New project      | Use template   |
| Pull request         | `software-delivery.v1` | Pull request     | Use template   |
| Maintenance          | `software-delivery.v1` | Existing project | Use template   |
| Marketing            | `general.v1`           | New project      | Hidden preview |
| Blank                | `general.v1`           | New project      | Hidden preview |

Built-ins are read-only and can run without creating a saved copy. The library selects Simple app by default and has one primary **Continue** action. **Build your own** creates a user template with a `basedOn` reference and starts from Simple app: one Maker, one Checker, and one required Maker-to-Checker review path. The primary library shows runnable lines only. Marketing and Blank remain code-owned previews until `general.v1` has an executor; the library reports that more templates are being prepared instead of presenting dead actions.

Saved templates belong to the selected host. Changing hosts reloads the host's library and provider catalog. Every station in a run executes on that host.

## Targets

The target is part of the template and is inherited by a clone. 0.77 does not expose a target switch in the editor.

- **New project** creates an empty Git workspace under the selected parent and opens `factory-planning`.
- **Existing project** requires an existing project path, reuses that Git project, and opens `factory-planning`.
- **Pull request** requires a pull request URL, creates an isolated worktree, and opens `factory-pr`.

New PR remains a separate sidebar shortcut. Host **New project** remains outside Factory Builder.

## Builder

The builder uses one page and one scroll owner at every width. Factory details come first, followed by the vertical stage graph, the selected station, and validation. Compact layout keeps the same reading order instead of adding tabs or horizontal graph scrolling. There are no Start or Finish cards because they are not configurable stations.

The common station controls are name and model choice. Role, authority, instructions, optional dependencies, ordering, duplication, and removal live under **Advanced station details**. A pack-owned role or required review is shown as locked status, not as a disabled button.

The editor supports:

- template name and description;
- adding a supported station purpose;
- duplicating and removing non-required station instances;
- station name and instructions;
- station model choice;
- dependencies through **Runs after** for profiles whose graph is user-authored;
- Checker review targets through **Checks** for profiles whose review graph is user-authored;
- card order inside a rank.

Card order is presentation metadata. Dependencies determine execution order.

Every runnable template must contain at least one Maker, at least one Checker, and a dependency path from a Maker to a Checker that checks it. In a Simple app clone, the canonical `maker` and `checker` stations and their direct review/dependency relation form the stable core gate. Duplicating either station never transfers required status away from that pair. The core gate cannot be removed or role-changed. Additional stations, checks, and dependencies can be added, reordered, or removed. Runnable software templates bind stations to pack roles; role and authority come from that binding. Preview templates can edit role and authority, but remain non-runnable.

Simple app manages its safe handoff automatically instead of exposing graph switches. Makers run in one explicit sequence, then Checkers run in one explicit sequence. Every Checker is downstream of every Maker and reviews the terminal Maker output. Duplicating a Maker or Checker places the copy after its source and before that source's successors. This prevents isolated Maker worktrees from competing as the final product writer and prevents parallel Checkers from racing the shared visual-verification evidence.

## Model choices

- **Auto** uses normal team formation for the station.
- **Prefer** uses the selected provider/model when it is healthy and advertised; otherwise normal formation supplies an eligible fallback.
- **Require** uses only the selected provider/model and blocks start when it is unavailable.

A station choice overrides the template default. Provider availability in the editor is advisory because host catalogs can change. Start resolves choices again. The run snapshot records the resolved plan, while the template snapshot preserves the authored policy.

Checkers always use separate agent sessions. Existing assurance policy reports independent or single-path review from the resolved provider classes.

## Validation and gates

The server owns validation. The client may prevent edits that immediately create a loop, then displays the authoritative result.

A syntactically valid user draft can be saved with semantic findings. Create Factory requires a saved template with `valid: true` and `runnable: true`.

Blocking findings include:

- duplicate or invalid station identities;
- missing, duplicate, self-referencing, or cyclic dependencies;
- disconnected stations;
- a Checker without one supported Maker target, Verify authority, or a dependency path from that Maker;
- a Maker with review targets;
- a missing or incompatible pack role or authority;
- a removed required maker-checker gate;
- a required provider/model unavailable on the host.

Warnings include high apparent parallelism, a missing preferred model, and a preview execution profile. A missing Maker, Checker, or valid review path is an error. A preview profile makes the template non-runnable even when the graph has no errors.

Software delivery keeps the required pack roles and maker-checker assurance. The current required review gates are:

- approach reviewed before implementation;
- architecture reviewed before implementation for Software application;
- implementation or integration independently checked before delivery.

For user-facing work, Integration and Product check must run the app in a real browser. They exercise the primary interaction at wide desktop and compact mobile widths, cover an empty or error state, and record screenshot paths and viewports. Missing browser tooling produces blocking `visual_inspection_unavailable`. Source review, unit tests, and HTTP probes do not replace this gate.

## Contracts

`FactoryTemplateV1` owns authored intent:

- identity, revision, name, description, and origin;
- `app-maker-checker.v1`, `software-delivery.v1`, or `general.v1` execution profile;
- one target: `new_workspace`, `existing_workspace`, or `pull_request`;
- a default model choice;
- station definitions;
- success dependencies;
- ranked layout and concurrency/time limits.

Each station has a stable id, display name, Maker or Checker role, instructions, authority, execution binding, review targets, and optional model override. A binding is either a software pack role or a general station. Layout cannot alter dependencies.

Compilation produces the existing `FactoryPlan`. Template dependencies become explicit station `dependsOn` values. Repeated pack roles receive distinct runtime identities while retaining their source role, skill, authority, and policy behavior. The plan records the template id, revision, and digest.

The immutable run snapshot contains the complete normalized template and a `sha256:` digest. Loading rejects an unreadable snapshot or a digest mismatch.

## Execution

```text
saved runnable template
  → prepare target and persist planning intake
  → open Plan Factory and refine the brief with voice, text, and documents
  → review the current brief and explicitly approve
  → reload host provider catalog
  → validate and resolve execution pack
  → compile model choices and explicit dependencies
  → authorize pack and assurance policy
  → create Factory ledger and immutable template snapshot
  → run through native.v1
  → checkpoint and project on Factory Floor
```

`app-maker-checker.v1` is the narrow runnable line for user-authored Factories. It compiles exactly the authored Maker and Checker stations and requires host-owned test, documentation, interaction, empty/error-state, wide, and compact evidence before delivery. `software-delivery.v1` wraps the larger software packs, Governor, BoundExecutor, worktree isolation, recovery, verification, and receipts. Pull request and Maintenance resolve to `pull-request.v1`; Software application resolves to `software-application.v1`.

`general.v1` needs its own artifact handoff, completion output, review/revision policy, and prompt renderer before Marketing or Blank can run. It must not inherit software-only Git, architecture, OpenWiki, product-look, or runnable-receipt assumptions.

## Persistence

Bundled built-ins are code-owned. User templates are host-owned:

```text
$OPENKALS_HOME/plugins/software-factory/templates/<template-id>/
  draft.json
  revisions/<digest>.json
```

Save compares the submitted revision with `draft.json`, increments it, and atomically writes both files. Mutations are serialized so concurrent writers cannot both claim the same revision or template id. Built-in ids are reserved. Built-ins cannot be saved or deleted.

An unreadable current draft stays visible under **Needs attention**. A digest-verified older revision can be restored only as a new copy; restore never overwrites the damaged folder. A corrupt occupied id cannot be reused by a revision-zero save. Invalid ids are rejected before filesystem access. Drafts that parse but lack the minimum Maker–Checker structure remain editable and cannot create a Factory.

Create Factory writes a pending pin keyed by the prepared workspace path:

```text
<git-common-dir>/openkals/pending-templates/<workspace-hash>.json
```

Start copies that content into the Factory-owned snapshot:

```text
<git-common-dir>/openkals/factories/<factory-id>/template-snapshot.v1.json
```

The pending and Factory files contain normalized template content plus its digest. The Factory snapshot is immutable and follows the existing ledger through stop, resume, and recovery.

## Plugin interfaces

Template authoring uses plugin-local RPCs:

```text
factory.template.list
factory.template.problems.list
factory.template.validate
factory.template.save
factory.template.clone
factory.template.restore
factory.template.delete
factory.template.pending.get
```

Recovery problems and the pending template pack use additive RPCs. Do not extend the strict `factory.template.list` or `factory.preflight` outputs during a plugin reload; an old client bundle can overlap a new plugin process.

Interactive creation uses `factory.intake.prepare`, `get`, `capture`, `review`, and `approve`. Approval delegates to the existing launch service with the prepared workspace, approved goal, pinned template, and captured documents. Direct PR and scheduled launches keep `factory.launch`. No openKals wire-protocol change is required.

The run-scoped order editor keeps its existing boundaries:

```text
factory.builder.get
factory.builder.save
```

It accepts only a forming Factory before plan approval and stores additive precedence against the formed plan fingerprint.

## Failure behavior

- A stale save returns `stale_template_revision`; the last saved draft remains intact.
- A damaged occupied id returns `template_recovery_required`; it is never overwritten by a new draft.
- Invalid edits stay in the client and may be saved as a draft, but cannot create a Factory.
- A preferred binding can warn and fall back. A required binding blocks.
- A missing pack, required gate, or incompatible pack binding blocks before agents are created.
- A corrupt or digest-mismatched pin blocks start.
- A host change discards stale async results from the prior host.
- Disconnect and retry rely on store revisions and the existing Factory lifecycle; the UI must reload before resubmitting a stale draft.

Template instructions are untrusted agent input. Definitions contain no provider credentials. Authority remains constrained by the selected pack and the agent-host boundary.

## 0.77 acceptance

The release boundary requires all of the following:

1. New Factory opens a quiet selectable library of runnable lines with Simple app selected, one **Continue** action, and no per-card primary buttons. Preview-only lines do not present dead Create actions.
2. **Build your own** creates an independent user template with one Maker, one Checker, and one locked review path. A built-in cannot be edited or deleted.
3. Wide and compact layouts use the same vertical reading order, one scroll owner, no creation modal, and one primary action per step.
4. A user can add and remove an optional Maker, change station models, save automatically, reload, and recover the same template. The minimum Maker, Checker, dependency, and review relationship remain intact.
5. Cycles, removed required roles or gates, and unavailable required bindings block Review or Create with a usable inline finding.
6. New project, existing project, and pull request targets route through their existing preparation paths and open the correct Floor panel.
7. A Factory created from the edited template shows the authored stations, models, checks, and dependencies on Floor. Editing the template afterward does not change the run snapshot.
8. A disposable Simple app Factory creates a working app and user documentation with an OpenCode Maker and an independent Claude Checker. The host runs tests, drives the rendered product, observes a primary state change and an empty or error state, and records validated 1280×800 and 390×844 captures.
9. Stop the Factory after Maker work begins, reload plugin/app state, and resume without replaying the completed Maker or losing its pinned artifact.
10. Exercise one Checker rejection, return the findings to the Maker, and continue the same Factory to its delivery gate.
11. Adjust run order remains available before approval, persists its additive dependencies through checkpoint restore, and cannot weaken pack gates or change the reusable template.
12. Existing New PR, automated Factory, recovery, and Factory Floor behavior remain compatible.
13. Targeted template, builder, compiler, persistence, and UI tests pass. Wide and compact Builder and generated-app screenshots are visually reviewed. The end-to-end run, recovery, application behavior, documentation, and visual inspection are required release evidence.

A rendered Builder or unit-test-only result does not satisfy this gate.
