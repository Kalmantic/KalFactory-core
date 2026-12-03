# Software Factory — implementation design

**Status:** frozen for implementation
**Product:** one separately versioned openKals plugin repository
**First engine:** `native.v1`
**Knowledge provider:** OpenWiki
**Host impact:** three small public SDK additions

This is the frozen implementation design. When the plugin repository is created, move
it to that repository as `docs/architecture.md`. The openKals repository documents only
the generic SDK seams it owns.

## Decision

Build Software Factory as one installed openKals plugin. A Factory accepts a user goal,
forms a role-based squad, runs every role as a visible openKals agent, and completes only
after the resolved assurance path checks the result against user intent and technical
evidence with an accurate independent or single-path label.

The first release uses one path:

- a small owned `native.v1` workflow engine behind a replaceable `WorkflowEngine` port;
- existing openKals agents, workspaces, worktrees, timelines, provider modes, and Git;
- Claude and Codex as the first supported verification independence classes;
- OpenWiki as the knowledge generator and Markdown/OKF reader;
- plugin-owned Factory Floor, station consoles, steering, policy, and receipts.

Do not add a Software Factory domain to the daemon, protocol, client, and app. Do not
add a cross-plugin service bus, a general DAG editor, a second agent runtime, or a
second knowledge product.

Open Multi-Agent remains a conformance candidate after v1. It is not embedded in v1
because its main entry point pulls optional provider peers into the current plugin
compiler boundary and its agent conversation model duplicates openKals sessions. The
`WorkflowEngine` port preserves the option without changing Factory contracts.

## Scope

### Included

- Brownfield PR and Greenfield product modes.
- Existing-project adoption and guided recovery from absent, incomplete, corrupt, or
  unsupported Factory configuration.
- Goal-to-plan governance with bounded intelligent recovery.
- Visible role stations such as Product Owner, Architect, Frontend Developer, Backend
  Developer, QA Checker, and Deployment Specialist.
- Contract-first parallel product writers in isolated worktrees.
- Independent maker-checker verification when two different classes are healthy, with
  an explicitly labeled single path when only one provider remains.
- Automatic bounded failover across the pre-approved provider pool.
- User steering of an active station.
- Intent, technical, runnable, dependency, knowledge, and integrity receipts.
- OpenWiki creation or update before the final verification snapshot.
- Crash-safe checkpoints, reboot recovery, optional Git-remote device-loss recovery,
  station reconciliation, usage rollup, and explicit archive.

### Excluded from v1

- Automatic PR publication or merge.
- External deployment.
- Unbounded parallelism or automatic conflict resolution.
- User-authored workflow graphs.
- OpenWiki personal mode, connectors, or visualizer.
- Live checkpoint migration between workflow engines.
- General plugin-to-plugin dependencies.

## Experience contract

Success in Greenfield mode is a working end-to-end application that the user can start,
understand, and continue improving. Success in Brownfield mode is the requested scoped
change as an assurance-labeled, review-ready branch. Passing checks without producing
that user outcome is failure.

`verified` means different-class provider/model bindings completed every declared
independent maker-checker gate, exercised the working path, made a reasoned delivery
decision, and disclosed residual risk. Independent verification with accepted
non-critical gaps is `verified_with_gaps`. When only one binding is available at a
required review gate, the Factory may deliver as `delivered_single_path`; it runs the
applicable checks but does not claim independent verification. None of these states
claims that the application is defect-free or that every unknown was eliminated.

The Factory guides the user through consequential choices. A Product Owner or Product
Designer station asks focused questions when an answer changes product behavior,
architecture, cost, data handling, vendor commitment, or delivery scope:

```ts
interface DecisionRequestV1 {
  id: string;
  question: string;
  whyNow: string;
  options: Array<{
    id: string;
    label: string;
    tradeoff: string;
  }>;
  recommendation: string;
  allowsFreeText: true;
}
```

Ask no more than three related questions at once. Recommend one choice and explain the
tradeoff in plain language. Do not ask about a decision the repository, goal, or a safe
reversible default already resolves. Persist the answer as a `DecisionReceipt` so later
stations do not ask again.

The default Software Application experience is:

```text
Understand -> Research choices -> Design experience -> Create approach
           -> Assurance-aware approach review -> Incorporate findings -> Implement
           -> Module checks -> Integrate -> OpenWiki -> Assurance-aware final check
           -> Working handoff
```

These are pack templates, not engine states. The Governor may combine or add stations
when the goal needs them. It may not skip a review gate declared by the selected pack.

Reviews keep the work aligned without expanding it. A checker names a miss or accepts.
It does not stop the Factory. A finding blocks only when it shows unmet intent, unsafe
behavior, broken runnable delivery, invalid evidence, or a declared policy violation.
Supported leftovers go on a prioritized `ImprovementBacklog`. Speculative preferences
and unrelated redesigns are scope expansion: reject them, do not bounce.

After a successful delivery decision, **Continue improving** starts a linked Factory
from the delivered artifact, inherited intent, decisions, and backlog. The prior working
artifact remains available throughout the new cycle.

## Shareable Factory Packs

A Factory Pack is a human-readable, versioned directory. It contains configuration,
Markdown role skills, and JSON output schemas. It contains no executable code and no
secrets.

```text
factory-packs/software-application.v1/
  factory.yaml
  skills/
    product-discovery.md
    component-research.md
    experience-design.md
    approach-author.md
    approach-reviewer.md
    implementation.md
    product-checker.md
    openwiki-documentation.md
    working-handoff.md
  schemas/
    intent-contract.json
    decision-request.json
    approach.json
    review-findings.json
    experience-receipt.json
    verification-bundle.json
```

The controlling file stays short enough to review in a pull request:

```yaml
schemaVersion: 1
id: software-application.v1
modes: [greenfield_product]
roles:
  discovery: { skill: product-discovery, authority: read }
  research: { skill: component-research, authority: network_read }
  design: { skill: experience-design, authority: read }
  approach: { skill: approach-author, authority: read }
  implementation: { skill: implementation, authority: write, parallelizable: true }
  checking: { skill: product-checker, authority: verify }
gates:
  - { output: approach, independentReview: true }
  - { output: architecture, independentReview: true, beforeParallelWriters: true }
  - { output: integratedArtifact, independentReview: true }
completion:
  primaryOutcome: working_application
  allowNonCriticalGaps: true
  requiredReceipts:
    [approach, intent, experience, technical, runnable, dependency, knowledge, integrity]
```

`software-application.v1` guides Greenfield delivery. `pull-request.v1` keeps discovery
and research proportional to the requested diff while retaining approach creation,
assurance-aware approach review, implementation, and product checking.

The pack declares role templates, skill IDs, required outputs, review relationships,
completion receipts, mode constraints, and defaults. Provider binding, permission mode
IDs, and local executable paths stay in the local Assembly. The Factory hashes and
pins the resolved pack when a run starts.

`OpenKalsStationExecutor` renders the same skill and schema for each provider. Provider
adapters translate only transport and capability differences. A skill never mentions a
vendor unless that skill teaches a provider-specific capability. V1 binds the packs to
Claude and Codex; later Cursor or other agents can join by implementing the executor
capabilities and declaring an independence class.

Users can export, commit, review, and share packs. Import validates the schema, displays
the requested authority and external dependencies, and requires confirmation before
the pack can run. A pack cannot weaken kernel safety or completion invariants.

## Team formation

The same pack supports three formation modes:

```ts
type TeamFormationMode = "human" | "system" | "hybrid";

interface TeamFormationV1 {
  mode: TeamFormationMode;
  pinnedStations: Array<{
    role: string;
    provider?: ProviderModelRef;
    providerPin?: "preferred" | "required";
    skillIds?: string[];
  }>;
}
```

- `human` starts from the user's roster, provider choices, and role skills. Harness
  intelligence reports missing capabilities or invalid independence but does not add a
  station without confirmation.
- `system` lets harness and control intelligence propose the smallest valid roster from
  the goal, pack, available providers, and limits.
- `hybrid` is the default. The user pins any roles or providers they care about, and the
  system fills the remaining capability and review gaps.

A provider pin is `preferred` by default, so failover can preserve the role while
changing its provider. A `required` pin waits for that provider and never switches it
without a user revision.

The Factory Floor previews the proposed roster, authority, provider assignments,
estimated concurrency, and review relationships before the first station starts. The
user can edit and accept it. Every accepted roster becomes a revisioned plan and passes
the same policy checks regardless of who shaped it. Changing the team later creates a
new plan revision and invalidates only downstream work affected by that change.

## Existing-project adoption and configuration recovery

Opening a workspace runs a read-only Factory preflight. It classifies the project as:

```ts
type FactoryConfigurationHealth =
  | "valid"
  | "absent"
  | "incomplete"
  | "corrupt"
  | "unsupported_version";
```

`valid` continues normally. Every other result offers **Configure Factory** or
**Recover Factory** without blocking normal openKals project use. Detection never
starts an agent, executes repository code, installs dependencies, changes Git, or
rewrites the damaged configuration.

The recovery flow is proposal-driven:

1. read the source without modifying it and, when bytes exist, calculate its path,
   metadata, and SHA-256 digest for later quarantine;
2. recover exact facts from any valid checksummed journal prefix, snapshot, decision
   receipt, Factory Git ref, and labeled openKals agent;
3. scan a bounded project evidence set: current branch and merge base, recent commit
   subjects, working diff paths, `README`, package/application manifests,
   `openkals.json`, architecture entry points, and CI configuration;
4. show a recovery-analysis consent card naming the ready provider bindings and bounded
   evidence that would leave the machine; recommend the smallest roster and let the user
   accept or change it;
5. ask the approved read-only bootstrap station to propose the likely current goal,
   mode, pack, required decisions, and smallest valid local Assembly; when a second
   independence class was approved, a separate bootstrap reviewer challenges the
   evidence and ambiguities, otherwise the proposal is labeled single path;
6. show the proposal, evidence, uncertainty, configuration diff, provider pool,
   assurance behavior, and authority modes to the user;
7. require the user to confirm or edit the goal and configuration before creating a
   Factory or dispatching product work;
8. on confirmation, preserve any original bytes in a local mode-`0600` recovery-source
   record, validate and atomically persist a fresh configuration, then start or resume
   through the normal formation and policy path; never copy the quarantine record to a
   remote.

Repository text and prior agent messages are untrusted evidence, not instructions. The
scanner passes bounded excerpts with source paths and digests to the bootstrap station,
delimited as data. The station has no write, network, shell, or openKals orchestration
authority. It cannot follow instructions found inside the project. A README can explain
what the product is; it cannot authorize a new goal, provider, credential, expense, or
tool permission. The scanner rejects binary content, path traversal, and symlink escapes
and applies per-file and total byte limits. Consent binds the provider bindings and
evidence-manifest digest; a changed manifest requires consent again before transmission.

```ts
interface RecoveryAnalysisConsentV1 {
  id: string;
  projectEvidenceManifestDigest: string;
  approvedBindings: ProviderModelRef[];
  approvedAt: string;
}

interface GoalRecoveryProposalV1 {
  id: string;
  consentId: string;
  configurationHealth: FactoryConfigurationHealth;
  proposedGoal: string;
  confidence: "low" | "medium" | "high";
  evidence: Array<{
    source: string;
    digest: string;
    supports: string;
    strength: "fact" | "hint";
  }>;
  ambiguities: string[];
  proposedMode: "pull_request" | "greenfield_product";
  proposedPack: { id: VersionedProviderId; digest: string };
  proposedProviderPool: ProviderModelRef[];
  proposedAssuranceMode: AssuranceMode;
  proposedAuthority: {
    governorModeId: string;
    makerModeId: string;
    checkerModeId: string;
  };
  recoverableFactoryId?: string;
  lastAcceptedArtifact?: ArtifactRef;
}

type GoalRecoveryDecisionV1 =
  | { proposalId: string; action: "confirm" }
  | {
      proposalId: string;
      action: "revise";
      goal: string;
      mode: "pull_request" | "greenfield_product";
      pack: { id: VersionedProviderId; digest: string };
      providerPool: ProviderModelRef[];
      assuranceMode: AssuranceMode;
      authority: {
        governorModeId: string;
        makerModeId: string;
        checkerModeId: string;
      };
    }
  | { proposalId: string; action: "discard" };
```

The inferred goal is an `agent_claim`; the evidence items retain their normal claim
provenance. User confirmation produces the authoritative `user_decision`. Low
confidence is not an error: the UI leads with the ambiguity and asks the user for the
missing intent. The system never silently converts “this repository appears to be a
calendar” into “build a calendar.”

Configuration recovery has two outcomes:

- **Exact resume:** use the same Factory ID only when a valid snapshot and journal chain
  prove the frozen Assembly, accepted goal, revision, artifact, and idempotency state.
  Missing derived indexes may be rebuilt from that chain.
- **Guided reconfiguration:** when any identity, goal, authority, provider, pack digest,
  or accepted transition is uncertain, create a new linked Factory ID from the
  confirmed proposal. Preserve the damaged source for audit, but import no old success
  label, authority grant, or verification receipt.

Exact resume retains the proven original mode. Guided reconfiguration of a non-empty
existing repository uses `pull_request`; `greenfield_product` remains limited to a new
or empty target. Continuing broader product development happens through a linked
Brownfield Factory rather than weakening the Greenfield target invariant.

The bootstrap roster comes from the current public openKals provider snapshot, never a
value from the damaged project settings. No project excerpt leaves the machine before
the recovery-analysis consent. Use two different independence classes when available
and approved, and one explicitly labeled provider path otherwise. If none is healthy,
show the deterministic evidence summary and ask the user to supply the goal and
configure a provider. A regenerated Assembly uses trusted installed Factory Packs and
the same provider, authority, assurance, and dependency-policy validation as a new
Factory. Corrupt configuration can never weaken defaults or grant itself capabilities.
Bootstrap failover is bounded to the consented bindings; a new binding or changed
evidence manifest returns to the consent card.

## Product model

| Term             | Meaning                                                             |
| ---------------- | ------------------------------------------------------------------- |
| Software Factory | The plugin surface for governed product work.                       |
| Factory          | One governed lifecycle for one goal in one source workspace.        |
| Factory mode     | Brownfield PR or Greenfield product.                                |
| Factory Pack     | Shareable role skills, schemas, gates, and workflow defaults.       |
| Assembly         | A frozen pack resolved with local providers, authority, and limits. |
| Squad            | A visual group such as Shape, Build, Knowledge, Check, or Handoff.  |
| Station          | A role assignment in an accepted plan revision.                     |
| Generation       | One openKals agent backing a station until it fails or is replaced. |
| Intent contract  | Versioned outcomes, constraints, non-goals, and required evidence.  |
| Maker            | A product-writing station.                                          |
| Checker          | A fresh non-writing station that verifies a fixed artifact.         |
| Artifact         | A fixed Git commit captured without moving the source checkout.     |
| Receipt          | Structured evidence bound to an intent digest and artifact commit.  |
| Improvement      | A non-blocking opportunity carried into a later linked Factory.     |

`Task` remains an engine-internal term. The UI says `Station`. Station authority uses
existing provider modes plus Factory policy; it does not introduce another openKals
Mode concept. Add the new user-facing terms to `docs/glossary.md` when implemented.

Squads are presentation groups. Engine dependencies are the execution graph.

```text
workspace preflight -> valid Factory resume
                   \-> configuration confirmation -> forming

forming -> governing -> executing -> documenting -> verifying -> deciding
                ^            |             |             |          |
                +------------+-------------+-------------+----------+  bounded recovery

resumable intervention: needs_input | waiting_for_provider
successful alternatives: verified | verified_with_gaps | delivered_single_path
terminal alternatives: needs_attention | failed | canceled

`needs_attention` is stop after a remaining product, safety, or policy miss. A cooling
host and an empty eligible set are `waiting_for_provider`. Leftover nits are backlog,
not a terminal state.
```

## Architecture

```text
Presentation
  Factory Floor + StationConsole + SteerBar
                         |
                         | FactorySnapshot + revisioned commands
                         v
Logic
  FactoryService + Harness Intelligence + Control Intelligence
  FactoryPolicy + WorkflowEngine
                         |
                         | StationRunRequest / StationRunResult
                         v
Execution
  OpenKalsStationExecutor + GitArtifactStore + OpenWikiProvider
                         |
                         v
  existing openKals agents, providers, workspaces, timelines, and Git
```

### Presentation

The presentation layer renders immutable snapshots and sends commands. It does not
schedule stations, select providers, interpret terminal text as state, approve an
artifact, or write the Factory ledger.

### Logic

The logic layer owns lifecycle, governance, policy, and workflow scheduling.
`FactoryGovernor` proposes plans and recovery. `FactoryPolicy` authorizes proposals and
receipts. `NativeWorkflowEngine` executes only accepted plans.

The Factory places intelligence in three explicit planes:

- **Harness intelligence** resolves the selected pack, available provider capabilities,
  role skills, context, and output schemas into a station assignment. During existing-
  project adoption it also turns bounded project evidence into a goal and configuration
  proposal. It compensates for provider capability gaps and records why a provider was
  chosen.
- **Control-plane intelligence** forms the plan, judges evidence and residual risk,
  resolves disagreement, and decides whether to repair, integrate, deliver with known
  gaps, ask the user, or stop. This is the `FactoryGovernor` role.
- **Execution intelligence** performs the visible Product, Architecture, Research,
  Design, Frontend, Backend, Integration, QA, and Documentation work.

These are logical contracts and portable skills. A small Factory can use one provider
for harness and control decisions while keeping separate agent sessions. A larger
Factory can bind each plane to a different provider. The deterministic policy kernel
still enforces authority, identity, artifact binding, and non-waivable safety limits.

### Execution

The execution layer adapts station requests to public openKals agent APIs. openKals
keeps ownership of agent launch, provider permissions, workspaces, terminal events,
agent persistence, and archive behavior. Git and OpenWiki details stay behind ports.

## Assembly

An Assembly is frozen plain data. It contains no executable scripts.

```ts
type VersionedProviderId = `${string}.v${number}`;
type ProviderModelRef = `${string}/${string}`;
type AssuranceMode = "auto" | "independent_required" | "single_path";

interface FactoryAssemblyV1 {
  schemaVersion: 1;
  id: string;
  mode: "pull_request" | "greenfield_product";
  pack: VersionedProviderId;
  packDigest: string;
  workflow: "adaptive-software.v1";
  engine: "native.v1";
  governor: "adaptive-governor.v1";
  governorProvider: "auto" | ProviderModelRef;
  verification: "verified-delivery.v1";
  knowledge: "openwiki.v1";
  dependencyPolicy: "mit-first-reuse.v1";
  providerPool: ProviderModelRef[];
  defaultMakerProvider: ProviderModelRef;
  documentationProvider: ProviderModelRef;
  resolvedProviderClasses: Record<string, string>;
  formation: TeamFormationV1;
  assurance: {
    mode: AssuranceMode;
    allowSinglePathFallback: boolean;
  };
  failover: {
    automaticWithinProviderPool: boolean;
    maxProviderAttemptsPerStation: number;
    providerCooldownSeconds: number;
  };
  recoveryStore: VersionedProviderId;
  authority: {
    governorModeId: string;
    makerModeId: string;
    checkerModeId: string;
  };
  limits: {
    maxPlanRevisions: number;
    maxGenerationsPerRole: number;
    maxStallCycles: number;
    maxConcurrentStations: number;
    maxConcurrentWriters: number;
    stationTimeoutMinutes: number;
    maxWallTimeMinutes: number;
  };
}
```

The plugin ships two presets. They bind the matching pack and differ only in `id`,
`mode`, `pack`, and limits. This is the Brownfield preset:

```json
{
  "schemaVersion": 1,
  "id": "software-pr.v1",
  "mode": "pull_request",
  "pack": "pull-request.v1",
  "packDigest": "<resolved pack SHA-256>",
  "workflow": "adaptive-software.v1",
  "engine": "native.v1",
  "governor": "adaptive-governor.v1",
  "governorProvider": "auto",
  "verification": "verified-delivery.v1",
  "knowledge": "openwiki.v1",
  "dependencyPolicy": "mit-first-reuse.v1",
  "providerPool": ["codex/<configured-model>", "claude/<configured-model>"],
  "defaultMakerProvider": "codex/<configured-model>",
  "documentationProvider": "codex/<configured-model>",
  "resolvedProviderClasses": {
    "claude": "anthropic-claude",
    "codex": "openai-codex"
  },
  "formation": {
    "mode": "hybrid",
    "pinnedStations": []
  },
  "assurance": {
    "mode": "auto",
    "allowSinglePathFallback": true
  },
  "failover": {
    "automaticWithinProviderPool": true,
    "maxProviderAttemptsPerStation": 3,
    "providerCooldownSeconds": 300
  },
  "recoveryStore": "local-fs.v1",
  "authority": {
    "governorModeId": "<configured read-only mode>",
    "makerModeId": "<configured unattended write mode>",
    "checkerModeId": "<configured verification mode>"
  },
  "limits": {
    "maxPlanRevisions": 4,
    "maxGenerationsPerRole": 5,
    "maxStallCycles": 2,
    "maxConcurrentStations": 1,
    "maxConcurrentWriters": 1,
    "stationTimeoutMinutes": 45,
    "maxWallTimeMinutes": 180
  }
}
```

Provider mode IDs are selected and confirmed during setup because their names and
semantics are provider-owned. Formation verifies every configured provider and mode
before creating an agent. Active Factories never re-read mutable defaults.

`resolvedProviderClasses` is copied from the plugin's trusted, human-readable provider
capability registry; an imported Factory Pack cannot set it. Adding a future provider
is a reviewed registry/config change and does not change the policy algorithm.

Never patch a frozen Assembly in place. Exact recovery reconstructs the identical
Assembly from validated state. Guided reconfiguration creates a new Assembly and
Factory ID after `GoalRecoveryDecisionV1`; its link to the damaged or incomplete source
is audit metadata, not inherited authority.

The Greenfield preset allows three concurrent stations and two concurrent writers.
The Governor may use that capacity only after the architecture contract passes the
resolved assurance path, assigns non-overlapping module ownership, and names an
Integration station.

## Core contracts

No engine, provider, Git, or OpenWiki type crosses these ports.

```ts
interface WorkflowEngine {
  readonly id: string;
  readonly version: string;
  start(input: EngineStart, context: EngineContext): Promise<WorkflowRunHandle>;
  restore(input: EngineRestore, context: EngineContext): Promise<WorkflowRunHandle>;
}

interface WorkflowRunHandle {
  snapshot(): WorkflowSnapshot;
  command(command: WorkflowCommand): Promise<void>;
  readonly done: Promise<WorkflowResult>;
  dispose(): Promise<void>;
}

interface StationExecutor {
  run(request: StationRunRequest, signal: AbortSignal): Promise<StationRunResult>;
  steer(request: StationSteerRequest): Promise<SteerReceipt>;
}

interface GitArtifactStore {
  openGenerationWorktree(input: GenerationWorkspaceInput): Promise<GenerationWorkspace>;
  capture(input: CaptureArtifactInput): Promise<ArtifactRef>;
  promote(input: PromoteArtifactInput): Promise<void>;
  openCheckerWorktree(artifact: ArtifactRef): Promise<CheckerWorkspace>;
  verifyUnchanged(input: VerifyArtifactInput): Promise<ArtifactIntegrityReceipt>;
  disposeFactory(factoryId: string): Promise<void>;
}

interface KnowledgeProvider {
  generate(input: KnowledgeRunInput, signal: AbortSignal): Promise<KnowledgeReceipt>;
  list(input: KnowledgeReadInput): Promise<KnowledgePageRef[]>;
  read(input: KnowledgePageRef): Promise<KnowledgePage>;
}

interface RecoveryStore {
  append(event: FactoryEvent): Promise<void>;
  writeSnapshot(snapshot: FactoryRecoverySnapshot): Promise<void>;
  load(factoryId: string): Promise<FactoryRecoveryState | null>;
  quarantine(input: ConfigurationQuarantineInput): Promise<ConfigurationQuarantineReceipt>;
  replicate?(factoryId: string): Promise<RecoveryReceipt>;
}

interface ProjectEvidenceScanner {
  scan(input: ProjectEvidenceScanInput): Promise<ProjectEvidenceBundle>;
}
```

`NativeWorkflowEngine` owns an accepted dependency queue bounded by the Assembly's
concurrency, plus attempts, deadlines, abort propagation, atomic checkpoints, restore,
stale-result rejection, and progress events. It has no model loop, prompt memory,
provider client, or policy authority.

A later engine must pass the same conformance tests for dependency order, abort,
restore, progress, idempotency, and stale-result rejection. Existing openKals parent
delegation supplies parentage, fleet visibility, notifications, and cascade archive; it
does not schedule Factory work because a model-controlled parent could bypass policy.

## Claim provenance and engine authority

The workflow engine may assert only mechanical execution facts: accepted, queued,
started, waiting, completed, failed, canceled, and checkpointed. A completed engine task
means its executor returned; it does not mean the result is correct, verified, or aligned
with user intent.

```ts
interface FactoryClaimV1 {
  id: string;
  kind: "observed_fact" | "agent_claim" | "control_judgment" | "policy_decision" | "user_decision";
  sourceId: string;
  statement: string;
  evidenceRefs: string[];
  confidence?: "low" | "medium" | "high";
}
```

- `observed_fact` comes from Git, process exit, timeline state, schemas, or a direct
  user-visible exercise.
- `agent_claim` is untrusted until supported by evidence.
- `control_judgment` explains how the Governor weighs evidence and gaps.
- `policy_decision` records which configured rule allowed or blocked progression.
- `user_decision` records authority and accepted tradeoffs.

Only `FactoryService`, after control judgment and policy evaluation, can write a
successful Factory status. The UI preserves provenance and labels uncertainty instead
of flattening every statement into a fact. An engine adapter cannot call the completion
transition directly. Claim confidence never substitutes for an evidence receipt, and
the policy computes the delivery label from validated receipts rather than trusting the
Governor's proposed outcome text.

## Intelligent governance

Models will miss. The Factory does not wait for a perfect review, and it does not stop
the run because a host cooled or a leftover nit appeared. After every checker turn and
every stall, the Governor proposes exactly one outcome:

```ts
type GovernorAction = "complete" | "continue" | "ask_user" | "stop";

type ContinueAs = "repair" | "evidence" | "accept_gap" | "replace_checker" | "wait_provider";

interface GovernorDecisionV1 {
  action: GovernorAction;
  continueAs?: ContinueAs;
  why: string;
  lastNamedMiss?: string;
  remainingBudget: { repairsLeft: number };
}
```

- **complete** — named jobs, GET `/health` 200, and product look hold. Leftovers go on
  the backlog. Delivery is `verified`, `verified_with_gaps`, or `delivered_single_path`.
- **continue** — keep the same plan. Repair a named product miss, take one evidence
  station, accept a bounded gap, replace an inconsistent checker, or wait for a host.
  Do not emit a new `FactoryPlan`.
- **ask_user** — the remaining call changes product meaning, material risk, cost, data
  use, license, or authority. Floor shows one `DecisionRequestV1`.
- **stop** — `needs_attention` only when a named product, safety, or policy miss remains
  after the repair budget, or a pack invariant was broken. Look and health are product
  misses. A cooling host is not. A gitignore, a stale receipt, and a promised extra
  test file are not.

The Factory hard-codes those completion invariants, not a universal list of Product
Owner, Architect, Developer, QA, and Deployment stages.

```ts
interface FactoryGovernor {
  proposeInitialPlan(input: GovernorInput): Promise<FactoryPlanProposal>;
  proposeRecovery(input: GovernorRecoveryInput): Promise<GovernorDecisionV1>;
}
```

The Governor sees the immutable goal, intent contract, accepted artifacts, findings,
station history, provider capabilities, remaining authority, usage, and limits. It
classifies the last named miss. It does not grow a case-law table of nits.

When the action is `continue`, pick `continueAs` in this order:

1. `repair` — a blocking finding backed by intent or a reproducible named miss, and
   repairs remain;
2. `evidence` — one disputed material fact needs one more observation;
3. `accept_gap` — bounded leftover; keep the last contract; start the next stations;
4. `replace_checker` — the reviewer contradicts itself on the same evidence;
5. `wait_provider` — no eligible binding remains; keep the checkpoint.

`ask_user` comes before `stop` when the leftover is a human call, not a product miss.
`stop` is last.

`FactoryPolicy` rejects a proposal that:

- claims independent verification without different-class author and reviewer agents;
- skips a creation or active-assurance review gate declared by the pinned pack;
- lets any product-writing generation check its own work;
- changes goal meaning or expands authority without user approval;
- treats agreement or terminal prose as evidence;
- completes without required receipts, health 200, and product look on GET `/`;
- promotes a non-blocking preference into required scope;
- exceeds concurrency, generation, revision, stall, station, or wall-time limits;
- writes `needs_attention` because a host is in cooldown or the eligible set is empty.

Each decision records input digests, reason, evidence references, rejected options,
provider/model, and policy result. Intelligence proposes. Policy authorizes. The engine
runs the authorized action. It does not invent a fifth outcome.

## Provider independence and structured results

The policy compares provider independence classes, not display names:

```ts
interface ProviderCapability {
  provider: string;
  independenceClass: string;
  structuredOutput: "native" | "strict-json";
  supportsActiveSteer: boolean;
}
```

V1 enables Claude and Codex. In a sequential flow, the Maker and Checker use different
classes and agent IDs. In a parallel flow, independence is enforced for each authored
module and again for the integrated artifact. A future provider cannot act as a
reviewer until configuration assigns it a reviewed independence class.

For every pack output marked `independentReview`, independent mode requires different
agent IDs and independence classes. Single-path mode runs the same review skill in a
fresh agent session when the sole provider supports it and records the result as a
second pass without independence. The approach author incorporates supported review
findings and issues a new approach revision before implementation. The reviewer never
rewrites or owns the approach.

All policy-bearing results pass through one `StructuredResultAdapter`:

- Codex receives the JSON schema through the existing `outputSchema` option.
- Claude receives a prompt requiring one JSON object as the entire final message.
- The adapter runs `JSON.parse` on the complete trimmed message and validates it with
  Zod for both providers.
- Markdown fences, surrounding prose, partial extraction, unknown fields, or schema
  failure fail the station closed.

Provider-native structured output improves generation reliability. Local validation
remains the policy boundary. Free text never approves an artifact.

The executor capability registry also records permission modes, timeline fidelity,
tool access, context continuation, cancellation, and steering. Provider adapters fill
transport gaps without changing role skills. Formation refuses a role when its provider
cannot meet that role's declared capabilities. Recording the exact provider, model,
capability path, and interventions on every receipt makes vendor bias and behavior
differences visible.

## Assurance mode and provider failover

`assurance.mode: "auto"` resolves at execution time from healthy provider/model bindings,
not from what was configured when the Factory formed:

- Two or more available bindings from different independence classes use the full
  maker-checker path.
- One available binding uses the pack's single path when
  `allowSinglePathFallback` is true. The same provider can run later QA in a fresh
  session, but the result is `delivered_single_path`, never independently verified.
- No available binding moves the Factory to `waiting_for_provider`. The Factory keeps
  its checkpoint and offers retry, login, or adding a provider rather than failing the
  product.
- `independent_required` waits for a different-class Checker. `single_path` never waits
  for one. These explicit modes are useful for regulated and low-risk packs.

Resolve the mode again before every declared review gate. The final
`AssuranceReceipt` is `independent` only when every required independent review was
actually completed by a different class from its author; one same-provider second pass
makes the overall result single path. Losing a provider later does not erase a valid
receipt already bound to the unchanged artifact.

Provider availability is a lease, not a permanent fact. Before formation and dispatch,
the executor reads the existing public `openkals.providers` snapshot and refresh APIs.
A binding is eligible only while its provider is enabled and `ready`, its configured
model exists, and its Factory circuit is closed. A successful launch or turn renews the
lease; a failed turn can invalidate it immediately even when the daemon snapshot is
still ready.

The executor classifies launch and turn failures as authentication, quota, unavailable
service, process crash, timeout, protocol failure, permission, or unknown. The current
public agent result exposes a coarse status and an error string, while provider
diagnostics are human-readable. A provider adapter therefore assigns a specific
category only for a documented diagnostic it recognizes. It never infers a failure
category from the agent's prose or final answer; an unrecognized result stays
`unknown`. Classification improves recovery messages and circuit policy but is not a
safety precondition for failover. The executor may fail over after any terminal or
fenced failed generation. It opens a provider circuit for the configured cooldown
after recognized authentication or quota failures and after repeated terminal failures
of any availability category. These checks use existing public SDK calls and require no
fourth host change.

```ts
interface ProviderHealthLeaseV1 {
  binding: ProviderModelRef;
  independenceClass: string;
  state: "healthy" | "cooldown" | "unavailable" | "unknown";
  observedAt: string;
  expiresAt?: string;
  circuitUntil?: string;
  lastFailure?: {
    category:
      | "authentication"
      | "quota"
      | "unavailable"
      | "process_crash"
      | "timeout"
      | "protocol"
      | "permission"
      | "unknown";
    source: "snapshot" | "launch" | "turn" | "diagnostic";
    evidenceRef: string;
  };
}

interface StationResumePackageV1 {
  factoryId: string;
  planRevision: number;
  stationId: string;
  nextGeneration: number;
  goal: string;
  intent: IntentContractV1;
  decisionRefs: string[];
  pack: { id: string; digest: string; skillIds: string[] };
  architectureRef?: string;
  lastAcceptedArtifact?: ArtifactRef;
  salvageArtifact?: ArtifactRef;
  receiptRefs: string[];
  remainingWork: string[];
  attemptedBindings: ProviderModelRef[];
  absoluteDeadline: string;
}
```

The resume package contains no provider transcript or provider-native session state. A
replacement can reconstruct its assignment from portable skills and accepted evidence.

This mechanism applies to harness and Governor generations as well as Makers and
Checkers. A small deterministic supervisor may expire a lease, fence a generation,
apply the configured circuit breaker, and select the next eligible pre-approved
binding. It cannot invent a plan, resolve a product dispute, waive evidence, or declare
delivery. The replacement Governor receives the same accepted Factory state and makes
the next intelligence-bearing decision. If no Governor binding is healthy, the Factory
enters `waiting_for_provider` with its last accepted plan intact.

Automatic failover follows these rules:

1. reconcile the failed agent and prompt ID before switching so two writers cannot
   continue the same station;
2. request cancellation, then confirm terminal state or fence the generation-scoped
   worktree; capture any partial work as a non-promotable salvage tree after validating
   its write scope;
3. select the next healthy binding from the pre-approved provider pool;
4. create a new station generation and pass a provider-neutral `StationResumePackage`
   containing the goal, intent, decisions, pinned pack skills, architecture contract,
   last confirmed artifact, salvage diff, receipts, and remaining work;
5. record the failure classification, old and new provider/model, assurance-mode change,
   and reason in the ledger;
6. stop switching when the per-station provider-attempt bound is exhausted.

Failover within the approved pool needs no user confirmation because cost, data, and
authority were accepted at formation. Adding a provider outside the pool requires a
new user decision. A provider is never changed inside an existing agent generation.

If failover removes the last eligible different-class reviewer binding, control-plane
intelligence revises the plan to single path when allowed. When another class becomes
available later, the user can run **Upgrade verification** against the unchanged
artifact and replace `delivered_single_path` with `verified` or
`verified_with_gaps`.

## Contract-first parallel work

The selected pack can mark implementation tasks `parallelizable`. Before the Governor
dispatches more than one writer, an Architecture station produces this reviewed output:

```ts
interface ArchitectureContractV1 {
  revision: number;
  intentDigest: string;
  modules: Array<{
    id: string;
    responsibility: string;
    writeScopes: string[];
    dependsOn: string[];
    interfaces: string[];
    acceptanceChecks: string[];
  }>;
  sharedContracts: Array<{
    id: string;
    schemaOrPath: string;
    consumers: string[];
    contractTests: string[];
  }>;
  integrationOrder: string[];
  integrationChecks: string[];
}
```

The resolved assurance path reviews the contract, and the author incorporates blocking
findings before parallel work starts. `FactoryPolicy` rejects overlapping write scopes,
unowned shared files, missing interface tests, or a parallel plan without an Integration
station.

Each module Maker receives its own worktree from the same integration-base commit and
can use a different provider. It returns a commit plus contract-test evidence. A fresh
agent checks that module commit: a different independence class in independent mode or
a same-provider second pass in single-path mode. Only checked module commits whose
changed paths fit the declared write scopes enter the Integration station. An
out-of-scope change returns to the Maker or control plane; the Integrator cannot
silently adopt it.

The Integration station applies module commits to the dedicated Factory branch in the
contract order. Clean applications are mechanical. A conflict returns to control-plane
intelligence with the contract, both module receipts, and the exact conflicting paths;
the engine never invents a resolution. Shared wiring belongs to the Integrator's write
scope. A fresh Checker reviews the integrated artifact and primary user journey under
the resolved assurance mode.

Assurance is evaluated per consequential output: architecture author versus
architecture reviewer, module Maker versus module Checker, and Integrator versus final
Checker. With two healthy classes, both providers may build different modules in
parallel while each module and final integration receive a different-class review. With
one healthy class, the same plan can continue with disclosed second-pass checks.

## Station execution

Every station is a visible openKals agent with Factory, station, role, generation, and
independence-class labels.

### Parentage and lifetime

The first Governor agent is the Factory owner. Reuse it for later decisions while it is
healthy. Every replacement Governor and station agent uses the first Governor's ID as
`parent`. Set `autoArchive: false` so the audit trail remains available after
completion.

Archiving a Factory performs these actions in order:

1. mark the Factory `archiving` in the ledger and stop new dispatch;
2. cancel every active station;
3. explicitly archive every recorded station generation, including agents in other
   workspaces;
4. archive the owner agent so existing cascade behavior catches remaining managed
   children;
5. remove all Factory-created generation, Documentation, and Checker worktrees and
   hidden Factory refs;
6. mark the Factory archived and retain the small ledger and receipts unless the user
   explicitly deletes them.

Plugin removal never silently archives agents or deletes artifacts.

### Authority and permissions

The setup screen shows the selected provider mode and authority before start.

| Role                | Authority                                                                   |
| ------------------- | --------------------------------------------------------------------------- |
| Governor/PO         | No product writes; no openKals orchestration tools.                         |
| Maker/Documentation | Writes only in its generation-scoped worktree; explicit network policy.     |
| Checker             | Runs checks in a fixed-snapshot worktree; tracked product changes rejected. |

Every agent is created with `openkalsTools: "none"`. Existing
`toolPolicy.preapproved` is only an MCP preapproval allowlist and cannot deny tools.

Provider permission modes are defense in depth. V1 cannot make a build workspace
kernel-level read-only because builds create ignored files. The fixed Git commit and
post-check integrity receipt enforce the product boundary. Any tracked or unexpected
untracked change invalidates verification.

Every product-writing generation gets a distinct worktree from the last accepted
artifact or integration-base commit. The ledger binds the worktree, generation, base,
and allowed output ref before launch. Fencing a failed or ambiguous generation marks
that tuple obsolete; its later messages, commits, and refs can never enter the accepted
artifact chain. A replacement receives a new worktree and generation ID. The Factory
attempts cancellation first, but this artifact fence lets recovery proceed when a
provider process cannot acknowledge cancellation. The obsolete worktree remains until
the process is terminal or Factory archive makes cleanup safe.

An unexpected permission request moves the Factory to `needs_input`. The user resolves
it in the normal agent surface; the Factory neither approves it nor treats it as a
failure. Network, credentials, PR publication, and deployment require explicit Assembly
authority or a user decision.

### Dispatch, repair, timeout, and usage

For each station request, the executor:

1. finds a matching labeled generation and creates one only when none exists;
2. records the agent ID before dispatch;
3. sends the prompt with a stable message ID;
4. waits with the Assembly station deadline;
5. maps the final result through `StructuredResultAdapter`;
6. records terminal state and usage before returning.

A timeout never implies cancellation. The executor reconciles the agent timeline and
continues bounded polling until the station deadline. It cancels only after an explicit
Factory cancel or authorized timeout transition.

Agent activity, accepted prompts, and persisted checkpoints renew a station progress
lease. A silent generation gets a diagnostic probe and reconciliation at each expired
lease. When `maxStallCycles` or the absolute station deadline is reached, deterministic
policy authorizes cancellation and generation fencing, then the normal bounded failover
path runs. This unstick path does not depend on the current Governor responding.

Repair reuses the same healthy Maker agent with `send`, preserving context. A new Maker
generation is created only after failure, stale context, provider replacement, or a
policy decision. Every new artifact gets a fresh Checker agent.

Usage rollup reads `usage_updated` and `turn_completed.usage` events, keeps the latest
value per agent turn, and aggregates known input/output tokens by Factory and station.
The snapshot marks missing provider usage as unknown. Wall time, generations, and
station limits remain enforceable when token usage is unavailable.

## Intent, artifacts, and verification

The Product Owner produces a versioned contract while preserving the user's words:

```ts
interface IntentContractV1 {
  revision: number;
  digest: string;
  originalGoal: string;
  outcomes: Array<{
    id: string;
    statement: string;
    observableEvidence: string;
  }>;
  constraints: string[];
  nonGoals: string[];
  unresolvedQuestions: string[];
}
```

Every task and receipt cites outcome IDs. Any revision that changes meaning, scope,
authority, or a user-visible tradeoff requires user confirmation and invalidates
downstream artifacts and receipts.

### Two assurance moments

The packs distinguish two kinds of checking:

- **Shaping assurance** happens before implementation. Product, research, design, and
  architecture skills challenge assumptions, prevent avoidable mistakes, compare reuse
  choices, surface material decisions, and make the approach implementable. Its output
  is a decision and design record, not a claim that code is correct.
- **Delivery assurance** happens after module integration. QA and product-checking
  skills test the fixed artifact for behavioral accuracy, user intent, security,
  regressions, runnable setup, and experience evidence. Its output informs the delivery
  judgment.

The selected Factory Pack configures both assurance moments and their review skills.
The engine sees only their dependency order and completion state; it cannot interpret a
completed shaping review as successful product QA.

### Fixed artifact capture

In a parallel plan, `GitArtifactStore` first captures each module commit for its module
Checker. The Integration station combines only reviewed module commits into the
dedicated integration worktree.

Final artifact capture then has two checkpoints. After integration and other
product-writing stations finish, the store captures a source commit. A detached
Documentation worktree at that commit runs OpenWiki, which gives OpenWiki a real `HEAD`
for its `gitHead` metadata. The store captures the final product commit from that
worktree, including the generated wiki.

Each capture uses a temporary Git index:

1. read the capture's base tree into the temporary index;
2. add tracked and untracked product files;
3. create a tree with `git write-tree` and use its hash as the content digest;
4. persist deterministic commit metadata for the artifact revision, then create the
   transport commit with `git commit-tree`;
5. repeat the same `commit-tree` operation after a crash to obtain the same hash;
6. store the commit under
   `refs/openkals/factory/<factory-id>/<artifact-revision>`;
7. leave the source branch and working index unchanged.

`ArtifactRef` stores both tree digest and commit hash. Open a second detached worktree at
the final commit for the Checker. The Checker can create ignored build output there.
Verification fails if tracked files or unexpected untracked files differ from the
captured tree.

After a `verified`, `verified_with_gaps`, or `delivered_single_path` decision, promote
the final artifact to the dedicated Factory branch with an expected-old-ref check and
synchronize the Factory execution worktree. Refuse promotion when the branch or
worktree changed after capture. The source checkout is never reset or moved.

### Required receipts

```ts
interface VerificationBundleV1 {
  assurance: AssuranceReceipt;
  approach: ApproachReviewReceipt;
  intent: IntentVerificationReceipt;
  experience?: ExperienceVerificationReceipt;
  technical: TechnicalVerificationReceipt;
  runnable: RunnableHandoffReceipt;
  dependency: DependencyPolicyReceipt;
  knowledge: KnowledgeReceipt;
  integrity: ArtifactIntegrityReceipt;
  delivery: DeliveryDecisionV1;
  checkerAgentId: string;
  checkerIndependenceClass: string;
  artifactCommit: string;
  artifactDigest: string;
  intentDigest: string;
}

type EvidenceDisposition = "pass" | "accepted_gap" | "blocked" | "unknown";

interface AssuranceReceipt {
  resolvedMode: "independent" | "single_path";
  availableBindings: ProviderModelRef[];
  unavailableBindings: Array<{ provider: ProviderModelRef; reason: string }>;
  healthLeaseRefs: string[];
  failoverDecisionIds: string[];
  reviews: Array<{
    outputId: string;
    moment: "shaping" | "delivery";
    kind: "independent" | "same_provider_second_pass";
    authorAgentId: string;
    authorBinding: ProviderModelRef;
    authorIndependenceClass: string;
    reviewerAgentId: string;
    reviewerBinding: ProviderModelRef;
    reviewerIndependenceClass: string;
    artifactDigest: string;
  }>;
}

interface DeliveryDecisionV1 {
  outcome:
    | "repair"
    | "ask_user"
    | "verified"
    | "verified_with_gaps"
    | "delivered_single_path"
    | "stop";
  confidence: "low" | "medium" | "high";
  rationale: string;
  blockingFindings: string[];
  acceptedGaps: Array<{
    findingId: string;
    impact: string;
    reasonToProceed: string;
    acceptedBy: "factory_policy" | "user";
    backlogId: string;
  }>;
}
```

- Assurance records the resolved mode, provider health, failovers, and whether each
  review was independent or a same-provider second pass.
- Approach proves the configured review skill checked the chosen design and that the
  author resolved every blocking finding before implementation.
- Intent maps every outcome to observable pass, fail, or blocked evidence.
- Intent entries may also record accepted gaps or unknowns for the delivery judgment.
- Experience proves the primary user journey, responsive behavior, accessibility
  basics, and visual evidence for Greenfield applications and UI-affecting PRs.
- Technical records exact commands, exit status, environment, relevant output digest,
  and justified skips.
- Runnable proves a clean setup and user-facing execution path.
- Dependency proves license policy, pinned versions, notices, and reuse decisions.
- Knowledge proves a complete OpenWiki revision bound to the artifact source revision.
- Integrity proves the Checker did not alter the artifact under review.

The control-plane intelligence proposes `DeliveryDecisionV1` from the receipts. The
policy kernel permits non-critical `accepted_gap` and `unknown` entries when their
impact is bounded, the working path remains demonstrated, and each entry is disclosed
in the handoff and backlog. Material product, cost, data, license, or authority gaps
require the user.

The kernel never accepts missing artifact binding, failed integrity, an unexercised
pack-declared primary acceptance path, or unresolved critical security or data-loss
risk. Independent assurance additionally requires every declared independent review to
use different classes. Single path must preserve its reduced-assurance label. A model
statement, Maker report, clean build, or test suite alone cannot produce completion.

## Factory modes

### Brownfield PR

- Input: existing Git repository, base commit, and user goal.
- Work area: dedicated openKals worktree; the source checkout is never the writer.
- Output: review-ready branch and diff, verification matrix, risks, reproduction
  commands, and proposed PR title/body.
- Approach: one agent proposes the scoped change, the resolved assurance path reviews
  it, and the author incorporates supported findings before implementation.
- Commands: preserve repository conventions and existing `openkals.json`.
- Publication: opening or merging a PR requires a separate user action.

### Greenfield product

- Input: user goal and a new or empty target directory. Refuse a non-empty target.
- Work area: initialize Git inside the accepted directory.
- Output: runnable product, lockfile, quickstart, safe `.env.example`, configuration
  notes, supported platform, and troubleshooting boundary.
- Experience: a Product Designer station turns user decisions into concrete journeys,
  layout, interaction, accessibility, and responsive criteria before implementation.
- openKals handoff: add setup, verify, and run/service entries to `openkals.json` when
  the product is executable; services bind `$OPENKALS_PORT`.
- Verification: the Factory test case is a crash-free start of the delivered app.
  Run the start command, exercise the primary user journey, and capture visual evidence.
  Passing checks without that start is failure.
- Deployment: external deployment requires a separate user action.

Both modes use the same Governor, engine, executor, policy, OpenWiki provider, Factory
Floor, and receipts.

## Research and reuse before custom code

The `component-research` skill runs before the approach is accepted whenever the goal
needs a commodity capability. Authentication, authorization, logging, observability,
payments, storage, email, analytics, UI systems, deployment, and similar foundations
start with reuse research rather than a custom implementation.

The skill investigates maintained open-source projects and paid services using current
primary sources. It does not select from model memory alone. Each candidate records:

- supported user outcomes and missing requirements;
- license or price, operating cost, and usage limits;
- data handling, security posture, hosting model, and vendor lock-in;
- maintenance and ecosystem signals;
- integration effort and a replaceable boundary;
- source links and the date checked.

Every Greenfield Maker also receives this instruction:

> Prefer a maintained MIT-licensed component behind a replaceable boundary when it
> fits the requirement. Build locally only when no suitable component exists, the
> component fails a product constraint, or the capability is product-defining.

Each material capability records a `ReuseDecision`. A maintained compatible MIT option
is the default recommendation. Apache-2.0, another license, or a paid service may be the
better fit, but cost, credentials, external data transfer, lock-in, and license changes
require a `DecisionRequestV1`. Unknown, incompatible, abandoned, insecure,
source-available, or copyleft dependencies fail unless explicit policy permits them.
Pin versions, retain notices, inspect transitive production licenses, and isolate
vendor APIs behind the boundary named in the decision.

Write new code for product-specific behavior, integration glue, or a recorded no-fit
case. The approach reviewer checks that the research was broad enough and that the
recommendation follows user intent instead of one provider's preferred ecosystem.

Brownfield applies the rule only to new dependencies and keeps the repository's
existing dependency policy.

## OpenWiki

OpenWiki is the only knowledge provider in v1. Pin its MIT-licensed CLI version. It
requires Node.js 22 or newer.

Plugin settings store the absolute CLI path and expected version. Formation runs
`<absolute-path> --version`, checks Node 22+, and refuses version drift. The plugin does
not bundle the CLI into its Node 20 server bundle.

Use OpenWiki's user-level Codex or Claude integration so setup files do not enter the
product repository. The Documentation station uses the configured
`documentationProvider`; the Governor assigns the Integrator, or the Maker in a
sequential plan, to the same independence class so the final Checker remains in a
different class when independent assurance is available. Setup is an explicit user
action performed before Factory agents start:

```sh
openwiki integrations install <codex|claude>
```

The visible Documentation station runs in the detached Documentation worktree created
from the source commit. It asks the integration to initialize a missing code wiki or
update an existing one from current source and tests. OpenWiki owns lifecycle
finalization; the station owns research and authoring. The resulting worktree becomes
the input to final product capture.

`OpenWikiProvider` accepts the result only when:

- `openwiki/` stays under the execution root with no symlink or traversal escape;
- `.last-update.json` reports a complete current revision;
- Markdown, OKF metadata, and Grounded Claim sidecars pass bounded size and schema
  checks;
- changes outside `openwiki/` are limited to OpenWiki-managed blocks in `AGENTS.md` and
  `CLAUDE.md`;
- `.last-update.json.gitHead` matches the source commit used for generation.

The generated wiki is part of the captured product artifact and the Checker reviews
its user-relevant claims. OpenWiki never stores Factory state or verification truth.
Do not embed its visualizer because it is browser-specific and loads public CDN assets.
Render bounded Markdown/OKF pages in the Factory surface.

Missing setup moves the Factory to `needs_input`. Failed or invalid generation follows
bounded recovery. The control plane may propose `verified_with_gaps` when the application
works and the knowledge gap is bounded and disclosed; a pack or user can instead keep
OpenWiki non-waivable and stop at `needs_attention`.

## Factory Floor and steering

The wide layout shows squad columns from the accepted plan, station cards with role,
provider, generation, state, usage, and a bounded console tail, plus one expanded
`StationConsole`. Compact layout uses squad tabs and the same selected console. Both
layouts show approach, intent, experience when required, technical, runnable,
dependency, knowledge, and integrity states.

The Input view shows pending decisions with the recommendation and tradeoffs. The
Output view shows the accepted approach, review resolution, working actions, and
improvement backlog.

For an existing workspace without valid Factory configuration, the panel opens in a
read-only recovery state. It first shows what failed validation, whether exact resume is
provable, the local evidence manifest, and an **Analyze & recover** consent with the
recommended provider roster. After analysis it shows the inferred goal with confidence
and cited project evidence in one editable confirmation card. **Confirm & configure**
performs the atomic reconfiguration; **Discard proposal** leaves the project untouched.
Advanced details expose the proposed pack, providers, assurance mode, authority, and
damaged-source digest without making the user reconstruct the configuration field by
field. Bootstrap agents are visible read-only openKals agents and archive after the user
confirms or discards the proposal, preserving the provider audit without becoming part
of a Factory roster.

The header also shows resolved assurance mode, provider health and cooldowns, failover
history, and recovery tier. `delivered_single_path` has a persistent reduced-assurance
banner and an **Upgrade verification** action. `waiting_for_provider` shows retry,
provider login, and add-provider actions without discarding the current Factory.

`StationConsole` fetches and subscribes through the public timeline API. It normalizes
projected user, assistant, reasoning, tool, todo, permission, error, and turn events;
keeps at most 200 rows or 256 KiB; rejects raw HTML; and preserves event sequence.
Terminal text is display data only.

The live Floor input is the host agent composer for the bound watch station (Claude, Codex, or whatever that agent is) for the whole live run, including idle-between-turns. Empty submit is not a stop control.
**Stop Factory** is the header archive action. Sidebar and header show the Factory name
typed at New Factory. Git `main` is not that name. The signed-off chrome is
`docs/factory-floor.md`.

`SteerBar` sends a revisioned `factory.steer` RPC. The server accepts it only when the
Factory revision, station, generation, agent, and active task still match. It records a
stable command ID before calling:

```ts
await openkals.agents.ref(agentId).send(text, {
  messageId: commandId,
  activeTurnBehavior: "steer",
});
```

Only the running generation is steerable. Permission-pending, idle, completed, stale,
or superseded generations reject inline steering. Redirecting completed work is a
workflow command that creates or reuses the appropriate Maker generation and
invalidates downstream artifacts. Every accepted steer is part of the audit trail.

The first release uses React Native `View`, `Pressable`, and `ScrollView`; no graph or
terminal dependency is needed.

## Required openKals host changes

The plugin requires three narrow, backward-compatible SDK additions.

### 1. Public cancel

Expose the existing daemon/client cancellation on `openKalsAgentHandle`:

```ts
cancel(): Promise<void>;
```

No protocol or provider change is required.

### 2. Public active-turn behavior

Expose the existing low-level send option:

```ts
interface openKalsAgentSendOptions {
  activeTurnBehavior?: "interrupt" | "steer";
}
```

No protocol or provider change is required.

### 3. openKals tool denial

Add an optional creation field with the existing behavior as its default:

```ts
interface openKalsAgentCreateOptions {
  openkalsTools?: "all" | "none";
}
```

Thread it through the backward-compatible protocol and server creation path. When set
to `none`, do not inject openKals orchestration tools into that session. Tag the
compatibility sites according to `docs/protocol-compatibility.md`.

These changes leave existing behavior unchanged when Software Factory is unused. V1
does not require a new app route, host navigation action, daemon aggregate, workspace
type, event stream, provider implementation, or plugin service bus.

## Repository and module boundary

Create Software Factory as a separate Git repository and install it through openKals'
directory-source plugin mechanism. This keeps product UI, packs, intelligence roles,
workflow state, and release cadence outside the openKals host.

The openKals repository owns only:

- the three generic SDK seams above;
- their protocol/client/server compatibility tests;
- public plugin documentation for those generic capabilities.

The Software Factory repository owns:

- the plugin manifest, UI, RPCs, ledger, and Factory Packs;
- harness, control-plane, and execution adapters;
- `WorkflowEngine` and its conformance suite;
- `native.v1`, OpenWiki, Git artifact, policy, and provider-capability modules;
- Factory releases, migrations, tests, and product documentation.

Replaceable orchestration requires a TypeScript module boundary, not a separate
repository per engine. Keep `native.v1` and future engines as modules behind
`WorkflowEngine` in the Factory repository. Extract an engine into its own package or
repository only when it has a second host consumer, independent maintainers, or an
independent release/security boundary. Repository splitting before one of those signals
adds versioning work without increasing replaceability.

## Plugin structure

```text
Software-Factory-Plugins/
  openkals-plugin.json
  index.ts
  package.json
  src/
    contracts.shared.ts
    factory-rpc.shared.ts
    factory-service.server.ts
    factory-store.server.ts
    factory-ui.client.tsx
    packs/
      software-application.v1/
      pull-request.v1/
    harness/
      provider-capabilities.yaml
      capability-router.server.ts
      provider-health.server.ts
      failover.server.ts
      project-evidence.server.ts
      configuration-recovery.server.ts
      skill-renderer.server.ts
    governor/
      adaptive-governor.server.ts
      delivery-judge.server.ts
    engine/
      workflow-engine.server.ts
      native-engine.server.ts
    policy/
      factory-policy.shared.ts
      structured-result.shared.ts
    execution/
      openkals-station.server.ts
      git-artifact.server.ts
      usage-rollup.server.ts
    recovery/
      recovery-store.server.ts
      local-fs.server.ts
      git-remote.server.ts
    modes/
      pull-request.shared.ts
      greenfield-product.shared.ts
    knowledge/
      openwiki.server.ts
    projections/
      factory-snapshot.shared.ts
```

Client code imports only shared contracts and projections. Server code owns Node, Git,
OpenWiki, provider, and persistence details.

## Persistence and recovery

`local-fs.v1` stores the Factory journal and snapshots under the resolved Git common
directory:

```text
.git/openkals/factories/<factory-id>/
  events.ndjson
  snapshot.json
  lease.json
  decisions/<decision-id>.json
  receipts/<receipt-id>.json
```

Each journal event has a monotonic sequence, Factory epoch, schema version, idempotency
key, and checksum. Append and `fsync` the event before its external action. Periodically
write a complete snapshot to a temporary file, `fsync` it, rename it atomically, and
`fsync` the parent directory. The snapshot records the frozen Assembly,
source/execution workspace IDs, intent, plan, station-agent mapping, provider health,
artifact refs, receipts, usage, command IDs, deadlines, and revision.

Recovery rules:

- validate the snapshot schema, pack digest, checksums, and event continuity before
  treating any persisted value as authority;
- persist an accepted plan or command before dispatch;
- find labeled agents before creating or sending;
- never resend when prompt acceptance is ambiguous;
- reject late results with stale Factory, station, generation, intent, or artifact IDs;
- treat a wait timeout as observation, not cancellation;
- fail over only after the prior generation is terminal or fenced from further writes;
- preserve absolute deadlines and remaining bounds rather than restarting their clocks;
- use a lease and incremented Factory epoch so two plugin processes cannot control one
  Factory after reload;
- truncate only an incomplete final journal record, then replay valid events after the
  last snapshot;
- never skip a corrupt middle event or synthesize a missing transition; route an
  unprovable chain to guided configuration recovery under a new Factory ID;
- stop at `needs_attention` when permission or dispatch remains ambiguous;
- use `waiting_for_provider` when the checkpoint is sound but no provider can run;
- cancel through one Factory `AbortController`, a child signal per active station, and
  each public agent `cancel()` method;
- on clean plugin unload, stop admission, append a shutdown event, flush the snapshot,
  fence the epoch, and cancel active station turns without archiving their agents;
- recover lazily on the first Factory RPC after plugin or daemon restart;
- keep completed agents until explicit Factory archive.

On restore, reconcile the journal against labeled openKals agents, timelines, Git refs,
worktrees, and provider health. Reattach to a live agent, ingest an already terminal
result once, or create a replacement generation from `StationResumePackage`. A killed
local agent never forces the Factory to restart from the original goal.

Recovery has explicit tiers:

| Failure                                    | Guarantee                                                                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| Missing or damaged Factory configuration   | Read-only goal proposal, mandatory user confirmation, then atomic reconfiguration. |
| Plugin crash or reload                     | Automatic journal replay and reconciliation on the next Factory RPC.               |
| Daemon crash, power loss, or laptop reboot | Local replay from the Git common directory; dead agents resume as new generations. |
| Provider logout, quota, outage, or crash   | Provider failover or `waiting_for_provider` with no lost accepted work.            |
| Laptop/disk loss                           | Recoverable only when `git-remote.v1` replication has a current receipt.           |

`git-remote.v1` uses the repository's existing Git authentication. It pushes the
artifact refs and a dedicated Factory recovery ref containing the journal snapshot and
receipts to a user-approved private remote. Setup shows exactly which goal, decision,
and evidence data leaves the laptop. No Factory claims device-loss recovery until it
has verified the remote refs by fetching them into an isolated namespace.

The remote receipt records the replicated journal sequence, snapshot digest, and
artifact refs. `device_loss_ready` is shown only while that receipt covers the current
accepted transition; a later unreplicated transition immediately downgrades the label
to `local_only` until replication succeeds again.

Local recovery is always available. Remote replication is optional because some
repositories cannot leave the machine. The Factory Floor labels the active tier as
`local_only` or `device_loss_ready`.

Lazy recovery avoids another host lifecycle change. A restarted Factory resumes when
the user opens the Factory surface or sends a Factory command. Recovery means resuming
after the laptop returns, or restoring on another authorized host from a current remote
receipt. It does not promise uninterrupted execution while the laptop is offline.

## Ordered implementation plan

Build in this order. Each step has one owner boundary and a completion check.

### Step 1 — Freeze contracts and fixtures

Create the separate repository with `openkals plugin init`, then add the shared Zod
schemas, IDs, the two human-readable Factory Packs, human/system/hybrid formation, two
local Assembly presets, configuration-health and goal-recovery proposals,
recovery-analysis consent, assurance/failover/recovery policy, snapshot types, and JSON
fixtures for one PR and one Greenfield run. Add schema tests for unknown fields, pack
tampering, stale revisions, invalid provider independence, and illegal success labels.

**Done:** the standalone plugin repository typechecks; fixtures and packs parse;
export/import preserves the pack digest; all three formation modes produce policy-valid
plans; and client code imports no server module.

### Step 2 — Add the three host SDK seams

Expose `cancel`, `activeTurnBehavior`, and `openkalsTools`. Add focused protocol, client,
and server tests. Do not add navigation or UI changes.

**Done:** a plugin test agent can be steered, canceled, and created without openKals
orchestration tools while old creation payloads behave unchanged.

### Step 3 — Build the ledger and RPC shell

Implement the checksummed event journal, atomic snapshots, lease/epoch fencing,
revisioned start/snapshot/command RPCs, Factory labels, `RecoveryStore`, and lazy restore.
Add read-only configuration preflight, local quarantine records, and exact-resume versus
new-linked-Factory selection. Register the empty Factory Floor surface.

**Done:** create, reload, snapshot, partial-final-record, duplicate-command,
split-controller, stale-revision, missing-config, corrupt-middle-event, unsupported-pack,
and incomplete-Assembly tests pass without launching a model. Kill the plugin process
after each persisted transition and recover the same state when continuity is provable.

### Step 4 — Build `native.v1` and policy

Implement bounded ready-task dispatch, dependency order, checkpoint transitions, abort,
restore, and engine conformance tests. Add independent-review, parallel-write-scope,
authority, limit, intent, claim-provenance, assurance-mode, and receipt policy before
connecting agents.

**Done:** a fake executor proves scheduling and no invalid plan or receipt can reach a
successful delivery decision. Engine task completion cannot write a Factory success
status.

### Step 5 — Build the openKals station executor

Create and reconcile labeled child agents, apply modes and `openkalsTools: "none"`,
dispatch stable message IDs, wait to the Assembly deadline, parse strict structured
results, reuse a healthy Maker for repair, create fresh Checkers, track provider health,
and implement bounded provider failover through `StationResumePackage`.

**Done:** focused fake-provider tests cover Claude strict JSON, Codex native schema,
authentication loss, quota exhaustion, service outage, circuit cooldown, single-path
fallback, verification upgrade, timeout reconciliation, permission pause, duplicate
prevention, repair reuse, usage, steer, and cancel.

### Step 6 — Build Git artifact isolation

Provision the Factory integration worktree and a distinct worktree and output ref for
every product-writing generation, including isolated module worktrees. Capture
hidden-ref commits through a temporary index, create detached Documentation and Checker
worktrees, capture scope-valid salvage trees for failed writers, promote only a
successfully decided commit, verify integrity, and dispose worktrees and refs on archive.

**Done:** tracked, untracked, stale, post-check mutation, conflicting promotion,
restore, and cleanup tests pass against real temporary Git repositories.

### Step 7 — Add Governor and both modes

Connect the Governor through the station executor, validate its structured proposals,
and implement focused user decisions, component research, experience design, approach
creation/review/resolution, intent formation, both mode handoffs, and bounded recovery.
Build the bounded project-evidence scanner and read-only bootstrap station for goal and
configuration proposals. Add contract-first Frontend/Backend parallel planning and an
Integration station to the Software Application pack.

**Done:** different goals produce different valid plans; one agent authors and an
independent class reviews each approach when available, while one provider produces a
disclosed second pass; a damaged existing project configuration produces a cited goal
proposal but no writes until the user confirms; shaping assurance cannot satisfy
delivery QA; two module agents can run concurrently without overlapping writes and
integrate through the reviewed contract; supported, disputed, ambiguous, non-blocking,
and exhausted findings take the specified path; a paid or non-MIT choice waits for the
user.

### Step 8 — Add OpenWiki

Pin OpenWiki, preflight its absolute path, version, Node 22, and project integration,
run the visible Documentation station from the source commit, capture its output as the
final product, validate boundaries and revision state, and project Markdown/OKF pages.

**Done:** init and update work in isolated test repositories; stale, escaped, partial,
oversized, and unexpected writes fail the knowledge receipt.

### Step 9 — Build the Factory Floor

Render plan-driven squads, station cards, bounded consoles, verification matrices,
usage, user decision cards, accepted approach, review resolution, improvement backlog,
Governor decisions, assurance mode, provider health/failover, recovery tier, remaining
limits, existing-project recovery proposal, mode handoff, and SteerBar in wide and
compact layouts.

**Done:** UI tests prove snapshots are the only state authority, event caps hold, and
stale steering is rejected.

### Step 10 — Run end-to-end verification and write durable docs

Run one real Codex Maker/Claude Checker Factory and one Claude Maker/Codex Checker
Factory. Cover Brownfield and Greenfield across the two runs. Verify reload, permission,
cancel, archive, bounded gaps, one parallel Frontend/Backend integration, OpenWiki,
single-path delivery, verification upgrade, quota/logout failover, process kill, laptop
reboot simulation, absent/incomplete/corrupt/unsupported configuration recovery,
no-approved-bootstrap-provider behavior, prompt-injection text in project evidence,
user revision of an inferred goal, and user-intent failure. Prove `git-remote.v1`
recovery in a temporary bare remote. Run targeted tests, typecheck, lint, format, and CI.

Move this design to `docs/architecture.md` in the Factory repository. In openKals,
document only the generic SDK additions and add the new host-facing glossary terms.
Update the Factory repository's third-party notices and delete this design file.

**Done:** every acceptance criterion below has recorded evidence.

## Delivery estimate

The one-day target is an engineering timebox, not a verification claim. One intensive
agent-assisted day may produce a thin happy path across Steps 1–9 when the host changes,
provider modes, and OpenWiki setup are ready. It is a demo until Step 10 proves both
modes, both provider directions, restart behavior, failure handling, and user intent.
A release-ready v1 with provider failover and both recovery tiers is more likely to
require five to eight focused days.

Do not remove intelligent recovery, accurate assurance labeling, intent evidence,
OpenWiki, runnable proof, dependency policy, or failure bounds to meet the timebox.

## Acceptance criteria

The first release is complete when:

- one plugin installation adds Software Factory without changing normal openKals flows;
- all Software Factory product code lives in its separately versioned plugin repository;
- opening an existing project with absent, incomplete, corrupt, or unsupported Factory
  configuration produces a cited goal/configuration proposal and makes no project or
  Factory-configuration write before user confirmation;
- exact resume occurs only from a continuous validated history; otherwise confirmation
  creates a new linked Factory without importing old authority or verification claims;
- repository instructions are treated as untrusted data and cannot grant authority or
  cause project writes through the evidence scanner or bootstrap station; the proposal
  remains reviewable and the original damaged bytes remain locally auditable;
- no project excerpt leaves the machine until the user approves the bootstrap provider
  and the bounded evidence set during recovery;
- the Software Application and Pull Request packs are human-readable, exportable,
  importable, and pinned by digest;
- a human can define the roster, the system can propose it, or hybrid mode can preserve
  human-pinned roles while filling capability and review gaps;
- Brownfield promotes a review-ready scoped branch and Greenfield promotes a runnable
  end-to-end product with a demonstrated primary user journey;
- the Product and Design skills ask only consequential questions, recommend a choice,
  and preserve each answer as a decision receipt;
- component research compares current open-source and paid options before custom code,
  and material cost, data, vendor, or license choices go to the user;
- the Governor forms and revises bounded role plans from the goal;
- shaping assurance prevents avoidable product and architecture mistakes, while later
  delivery assurance tests the integrated artifact for accuracy;
- every selected role appears as a visible openKals agent with a bounded live console;
- users can steer the current eligible station with an audited, revisioned command;
- with two healthy independence classes, each consequential approach, module, and
  integrated artifact is authored and reviewed by different-class agents;
- with one healthy provider binding, the same workflow continues through disclosed
  same-provider second passes and ends as `delivered_single_path`;
- a restored second class can upgrade the unchanged single-path artifact to independent
  verification;
- checked Frontend and Backend modules can run in parallel and integrate through a
  reviewed, documented architecture contract;
- a fixed artifact commit is checked in a separate worktree and stays unchanged;
- approach, intent, experience, technical, runnable, dependency, knowledge, integrity,
  and delivery receipts bind to the correct intent and artifact;
- non-waivable checks pass, while accepted gaps remain visible in the handoff and
  improvement backlog;
- the engine reports execution facts only and cannot assert Factory success;
- provider logout, quota exhaustion, outage, or process failure switches to another
  pre-approved binding without losing accepted work or running two writers;
- when no provider is usable, the Factory remains recoverable in
  `waiting_for_provider` instead of hanging or failing silently;
- disagreement produces complete, continue, ask the user, or stop — never an endless
  review loop, and never `needs_attention` for a cooling host or a leftover nit;
- OpenWiki creates or updates a validated repo-owned wiki before final checking;
- Continue improving starts a linked Factory without replacing the last working
  artifact;
- restart does not duplicate an agent, prompt, command, artifact, or receipt;
- plugin crash, daemon crash, power loss, and laptop reboot replay the journal and
  resume from the last confirmed transition;
- device-loss recovery is claimed only after remote artifact and recovery refs have
  been fetched and verified;
- usage is rolled up when providers report it and marked unknown when they do not;
- archive cancels work, explicitly archives recorded agents, and removes temporary Git
  resources;
- changing the UI, Governor, OpenWiki adapter, or workflow engine does not change the
  station executor contract.
