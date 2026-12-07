# Agent lifecycle

How an agent is created, runs, becomes a subagent, gets archived, and disappears from the UI. The model spans the daemon (lifecycle, archive) and the client (tabs, the subagents track).

## States

```
initializing → idle → running → idle (or error → closed)
                 ↑        │
                 └────────┘  (agent completes a turn, awaits next prompt)
```

Each live agent in `AgentManager` carries a `lastStatus` of `initializing`, `idle`, `running`, or `error`. `closed` is the persisted, resumable state for an agent record that has no live provider runtime. State transitions persist to disk and stream to subscribed clients via WebSocket.

## Runtime residency

An unarchived agent may be `closed` without being deleted or archived. Closing releases its provider
processes and subscriptions while retaining its openKals identity, persistence handle, timeline,
workspace, labels, title, usage, attention, timestamps, and parent relationship. Opening or prompting
the agent runs through `ensureAgentLoaded()`, which resumes the durable provider session under the
same openKals agent ID. Provider history is not appended again when the canonical timeline is already
primed.

Model selection for a Factory station or AI CoWorker belongs to its run owner.
Provider-local capacity fallback can bypass budget pins and independent Checker
bindings. Keep that ownership through reload, import and daemon restart. Ordinary
Codex fallback stays inside a configured replacement catalog and never replays
failed work. The selection policy is a runtime capability, not provider config
or a persisted callback.

Idle agents remain resident indefinitely. Runtime closure happens only through an explicit lifecycle
action such as archive, replacement, reload, workspace teardown, or daemon shutdown.

A provider runtime can die between turns. Claude and Pi report that exit as a turn failure so
an idle agent does not keep looking healthy. Other providers still depend on an active
turn to report the death.

Shells and external tools can outlive their provider process. A dead Claude owner and
an acknowledged interrupt do not prove that its writers stopped. If that runtime used
external tools or configured MCP servers, retain its cleanup fence in the durable
provider handle, including idle failures. Factory holds that owner across reloads
instead of dispatching another writer. A linked Factory has a new ID, so its
station inventory cannot replace the earlier run's ownership evidence. Retain
archived cleanup fences across linked history at handoff and dispatch; missing
history keeps replacement work blocked. Inspect and stop the remaining work before
recovery. Explicit Claude teardown combines a fresh tree walk with retained
process identities before closing the SDK transport. A shell can exit and orphan
its server while Claude remains alive; a fresh parent-PID walk cannot find that
recorded worker. Claude and JSONL runtimes also observe workers while the owner is alive, so an unexpected exit can
stop known descendants after they become orphans. Their last observed identities
remain in the durable Claude and Pi handles. Inventory changes persist even while
idle, without prompts, conversation events or activity timestamp changes.
Unavailable inspection, a changed
identity or an unconfirmed stop remains fenced, including facts discovered during
close. Observation can miss a worker between samples; stopping recorded workers
does not authorize retry while unobserved work remains uncertain.

At startup, inspect recorded identities even for closed owners: older teardown
could mark an owner closed while leaving an observed worker alive. A departed
identity, including a reused PID with a different birth time, needs no cleanup.
Live or uncertain identities receive cleanup fences before serving clients. Known processes reconcile in the
background so slow termination does not block startup. Invalid recordings receive
no signals, and failed fence writes stop startup before it can admit a replacement.
A cleanup result cannot overwrite a newer inventory or clear the fence for
unobserved work. Rechecking an existing fence preserves cleared display errors.
Closed owners whose recorded processes have exited are skipped; missing
inventories remain missing.

Pi extensions can own work that its process stream never reports. An unexpected
Pi exit therefore retains cleanup uncertainty even between turns. Keep that fact
when archive or managed-goal shutdown fails; clearing an error or changing the
model cannot authorize resume. Preserve temporary extension assets while work
may still use them. Failed managed-goal setup uses EOF-only abandonment and
remains unconfirmed. A verified managed session uses ordinary inspect-before-EOF
shutdown; concurrent closes wait for the same result and keep assets until it
settles. Controlled shutdown can finish without adding a false cleanup fence.
The host records a single-use receipt only after a clean idle managed-goal close.
The owning plugin can restore that agent through its goal controls or the same
creation attempt. Recovery preserves the native session, model pin, workspace,
labels and canonical history, and reads the saved goal status before work.
The receipt is consumed durably before Pi starts; interrupted recovery cannot
reuse it. Active turns, legacy records without a receipt, archived agents and
uncertain workers remain withheld. Generic resume and archive do not gain
Factory authority through this path. Factory must also reconcile its attempt
journal; a host shutdown receipt alone cannot authorize another prompt.

A Factory Pi dispatch also needs a durable admission before Pi receives its prompt.
An in-memory acknowledgement cannot prevent duplicate work after a host restart.
Reusing an admitted dispatch after that acknowledgement is lost remains uncertain;
a changed request with the same ID is rejected. Keep partial admission files on
storage failure. Older reservations without admission history withhold new work:
creating an empty history would erase evidence of prompts that may have run.
Before acknowledging a terminal result, the host syncs its completed, failed or
canceled receipt against that admission and the full reservation identity. New
receipts also retain the original prompt digest. After verifying a cleanly
restored goal, the owning plugin can read the exact turn even if Factory never
saved its turn acknowledgement. That lookup requires matching dispatch and prompt
evidence and an updated host. Save the recovered turn ID and settlement durably
before continuing the original station. A receipt does not prove worker cleanup
or authorize another prompt. Keep receipt storage bounded across restarts.
Missing, damaged or older receipts without prompt evidence stay uncertain when
the turn ID is unknown; never reconstruct terminal evidence from chat history.
An interrupted publication remains fenced rather than guessing that an old
writer finished.

Ordinary Pi shutdown inspects its descendants before closing stdin: EOF can
make the owner exit before its detached workers are found. Concurrent close
callers share the cleanup result. A failed stop retains the durable fence and
extension assets; an earlier EOF-only abandonment cannot become a confirmed
stop through another close call.

The managed-helper ledger records uncertainty before stale-helper reconciliation
or controlled OpenCode shutdown signals an owner. Root exit during shutdown cannot
erase that record. Only a confirmed first tree cleanup removes it; a later absent
or reused parent PID cannot clear earlier uncertainty about orphaned descendants.
Inspection and storage failures reach the caller. Inspect the remaining work
before removing an unconfirmed record.

OpenCode close failures also persist uncertainty on the agent handle. This
survives archive, clearing the display error and daemon restart; resume and
Factory retry cannot acquire a replacement writer while that flag is set.
Factory treats this ownership failure before quota handling or saved output,
including when the next attempt selects another provider.

### Quota recovery

Use one daemon recovery coordinator with an adapter for each run owner. Only a
trusted terminal provider quota/credit failure authorizes automatic switching.
Task/session budgets, context limits, process crashes, permission requests and
user Stop retain their own handling. Reading history never initiates recovery.

The sequence is **failure → owner/constraint admission → eligible model →
confirmed shutdown → durable dispatch admission → acknowledged continuation**.
Persist the attempt identity before native creation. An unknown creation or
startup acknowledgement requires reconciliation; never replay it automatically.
Persist cleanup uncertainty before shutdown so a daemon crash cannot admit
another writer. Keep native startup, Stop and dispatch admission in the owner's
lifecycle lane.

Factory explicitly yields the failed station request before the daemon may
dispatch its continuation. Observing a terminal failure alone does not grant
that authority. The executor adopts the acknowledged continuation in the same
conversation; it does not create a second worker or resend the task. Factory's
default is explicitly unlimited execution; chosen finite deadlines and attempt
allowances retain their scope across generations and restart. See the
[Factory execution policy](../../Software-Factory-Plugins/docs/throughput.md#the-resolution-ladder).

| Owner       | Retained identity and work                                                            | Additional authority                                                 |
| ----------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Agent       | Conversation, workspace, authored instructions/attribution and partial files          | Current user task and model policy                                   |
| AI CoWorker | Agent state plus captured role, checklist, references, output folder and launch model | Captured run revision; record execution model separately             |
| Factory     | Brief, run/station identity, captures, failed/passed evidence and remaining work      | Approved pool, station generation, model pins and independent review |

#### Goals and budgets

Continue the same authorized objective. A recovery attempt cannot invent a new
goal or reopen a completed, paused, blocked, stopped or budget-exhausted goal.
Provider `usageLimited` can be recoverable; `budgetLimited` cannot. Preserve a
canonical owner goal identity even when a provider needs a new native session.
A newer user goal wins, including one with the same objective text.

Retain explicitly chosen deadlines, attempt limits and cumulative token/spend usage.
Compute remaining limits from recorded totals immediately before admission;
changing provider never resets them. Expiry at the final dispatch check withholds
the whole grant; it cannot become an unconstrained continuation. A finite limit requires confirmed target
or owner enforcement before stopping the source. Unknown goal/budget evidence
is **not recorded**; unsupported or unverified enforcement is **not checked**.
An explicitly unbounded limit differs from a missing limit. Natural-language
constraints stay in the authored context; do not claim structured enforcement
for prose that has no recorded measurable limit. Managed Pi goals retain their
owning journal authority.

Claude can clear a goal after an unrecoverable provider error. A cleared goal
is not a completion receipt, and its token baseline is not remaining-budget
evidence.

Native goal transfer currently supports recorded Codex source goals. Codex
destinations enforce the remaining token allowance; their saved transfer receipt
keeps the original totals through pause/resume and cold restart. Claude
destinations accept only explicitly unbounded goals: its SDK does not establish
portable remaining-token enforcement. Claude source goals with unknown state or
counters and managed Pi goals without journal-owner admission stay blocked.
Keep that evidence gap visible even when the goal text is available.

Managed Pi can report native goal usage from its current branch and settled turn
timings. Keep unmatched, unmeasured, compacted or malformed history **not recorded**;
Pi also writes default zero counters when its backend omits usage. Those counters
do not establish a zero-token call. This observation does not release the owning
Factory journal or authorize a generic session handoff. The owner RPC bridge
separately journals source preparation, acknowledged pause and retirement.
Factory accepts only the matching successor while retaining the captured goal;
retirement never becomes a successful Pi product receipt. A private daemon and
real plugin process cover this path with scripted runtimes. Native integration
isolation follows the successor as persisted policy; unsupported enforcement
stays **not checked**. See [provider integration policy](providers.md#recovery-integration-policy).

#### Restart reconciliation

Seal source-shutdown and successor-startup acknowledgements with the saved
conversation in one atomic write. A failed write retains the startup fence.
Keep the native session, request, owner and goal identities with the original
usage and remaining admission limits. The selected target binding is startup
evidence; later execution-model changes retain their own attribution.

Historical inspection reads only persisted evidence. It must not connect to a
provider, probe model credentials, recreate a session or dispatch a prompt.
Missing or inconsistent evidence stays **not recorded**. A receipt proves its
recorded lifecycle events; it grants no permission to resume work.

Retain the exact continuation turn's terminal output in a separate receipt.
Completed, failed and canceled outcomes keep their own verdict and error. Bind
that receipt to the sealed startup's native session, request and turn; generic
idle or a saved assistant message cannot replace it. Uncorrelated, oversized,
interrupted or unwritten results remain **not recorded**. Typed harness notices
stay outside machine-readable model output.

An execution restore can recover a missing terminal receipt through a separate
native inspection claim. Require the original owner's acknowledged closure,
current ownership and the saved exact native turn identity. A harness turn label
alone is insufficient after restart. Recheck the unchanged stopped goal and read
only the native file acknowledged for that session. Its complete final answer,
turn attribution and terminal timestamp must agree; retain that original time
for deadline checks. This operation starts no conversation or model turn and
writes no native goal. Historical reads never invoke it. Missing identities,
newer activity, incomplete output and uncertain control cleanup stay blocked.

Keep historical evidence separate from current ownership. Stop revokes retained
work even when the chat is already idle or closed. A newer prompt, steering,
model selection or goal command also revokes it. Codex `/goal` command help
preserves ownership; it does not authorize native work.

Factory can consume an unfinished station's exact completed successor result
after a cold restart when the successor has cleanly closed and current ownership
still matches. An already-retained result with a completed native goal needs no
control connection. When shutdown
paused that goal after its turn completed, inspect a separate settlement
candidate. Parse and check the saved output before completing that same native
goal through a control connection. This operation never resumes the conversation,
activates a goal, interrupts new work or sends a prompt. Preserve the original station
generation, attempt count, work directory and writer comparison. Recheck the
current pin, approved pool, independent review and original prompt before
acceptance. Keep a paused station paused until explicit Resume. The source stays
retired; consuming its successor's result never creates a Pi product receipt.

Accepting existing output grants no new turn or goal activation. Its recorded
terminal time must fit the original deadline, and cumulative usage must not
exceed the captured limits. A result produced within those limits can be consumed
later without a fresh allowance. Any remaining Host checks or model turns still
use the original deadline. Persist the exact settlement claim before opening its
control transport; generic startup remains fenced until completion and cleanup
are acknowledged. Recheck ownership around native reads and writes. A lost write
acknowledgement permits another read, never another write without verified state.
Changed native identity, budget, counters or new work preserves the newer state.

Native settlement currently supports Codex with explicit integration isolation.
The goal's recorded shutdown pause, current native snapshot and cumulative totals
must match. A client without that capability needs an update. Missing evidence,
failed/canceled results and live native owners remain blocked. An unfinished
successor turn still needs active handoff reattachment; a startup receipt cannot
stand in for its result or worker shutdown.

#### Models, permissions and pins

Select only enabled, available models with confirmed credentials for the exact
working directory. Unknown authentication is **not checked**. Keep exhausted
Pi/OpenCode credential backends separate from other confirmed accounts. A model
quota does not establish a provider-wide limit; older
provider-wide cooldowns retain their recorded scope. Prefer eligible small
configured variants and keep retries and catalog/cleanup/startup waits bounded.
Recheck shared account/model cooldowns after discovery and around shutdown and
durable dispatch admission. Another run's quota failure can invalidate a selected
target; it does not establish exhaustion of another confirmed account.

A required pin forbids another binding; a preferred model allows eligible
fallback. Retain Factory's approved pool and required Checker independence.
Recheck current pins and owner revision before shutdown and dispatch. An empty
eligible pool waits with a readable reason and retains the work.

Resolve target permissions before stopping the source. Retain internal-tool
grants through reload, restart and handoff: `openkalsTools: "none"` disables
native injection and daemon MCP fallback. Keep explicit external MCP servers
separate. Provider-specific restrictions cross only when the target can enforce
them. Older hosts need an update; never substitute cancel/archive RPCs for a
missing recovery capability.

Creating an agent with `outputSchema` and no initial prompt does not constrain
later sends. Bind the format to the work turn, retain it in durable request
history and carry it through recovery. Require confirmed target support before
shutdown. Steering retains the active turn's format; changing it requires a new
turn. Factory's Host request and final verdict use different formats.

#### Stop and newer activity

Stop, pause, archive, changed pins and a newer user request invalidate pending
recovery at every phase. Recheck after asynchronous owner/catalog reads and
before native creation or prompt delivery. A completed shutdown receipt does
not authorize a stale task. Stop also applies to inactive CoWorker tabs and
detached Factory runs. Resolve an unloaded conversation from its saved lifecycle
facts; Stop must not resume its native session. Show **Stopped** only after shutdown acknowledgement;
show unresolved shutdown explicitly. Duplicate events and reconnects cannot
create another dispatch. A delayed start event for an already settled turn
cannot restore its running state. Late startup failures and acknowledgements
cannot overwrite a closed or replaced runtime. Keep the authored request even
when its startup was superseded.

Cancel a queued prompt before native startup without sending an interrupt for
work that never started. Once the native startup request has been sent, a
missing acknowledgement still holds capacity until cancellation is confirmed.
Lifecycle locks are separate from queued prompt admission.

A native goal can keep scheduling while its chat is idle. Explicit Stop retires
that runtime and retains the durable conversation; interrupting a foreground
turn alone does not stop goal scheduling.

Supply the attributed handoff context before activating the destination goal.
Codex recovery prepares its native goal paused, then activates it only after the
shared harness reserves the attributed continuation. That native goal turn owns
the start; sending another prompt would duplicate the task. Bind its exact native
turn provenance to the startup acknowledgement. Stop and newer activity still
revoke admission during activation and provenance reads.

Factory Codex Checker phases also reserve their goal paused. Their structured
task owns startup; activate the goal after that task is acknowledged. Activating
first can schedule a turn with the preceding phase's response format. Accepted
steering stays within that turn and keeps its goal ownership; a new task or
explicit goal command still supersedes the old owner. Maker startup is separate.

Codex persists native goals independently of the transport. Closing that
transport pauses an active goal, drains queued native turns and records final
goal usage before shutdown. A refused or unverified pause remains fenced across
restart. End the transport input after process-tree shutdown inspection; EOF
can let the parent disappear before its children are observed.

#### Presentation

Retain drafts, files, prior failures and the captured launch model. Show the
acknowledged execution model, recovery reason and recovering/waiting/blocked
state. A changed model without an acknowledgement withholds another send.
Fold internal handoff instructions into an inspectable disclosure. Keep the
short recovery status and Stop outside it. Quoted envelopes in user or agent
messages remain conversation content. Omitted tool output never becomes
verification evidence.

Mark harness notices with typed system provenance. Machine consumers such as
Factory result parsers must read model output without those notices, including
after a cold history read. Never identify notices by matching their text: a
model can quote the same words in its answer.

#### Acceptance criteria

Run the same admission cases for agent, CoWorker and Factory adapters. Use real
file persistence and public daemon/plugin boundaries for restart/receipt checks.
Scripted providers prove control behavior; bounded Haiku/Luna checks prove live
provider behavior. Keep those claims separate.

| ID  | Required result                                                                                                                   |
| --- | --------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Trusted quota switches; task/context limits, crashes and Stop do not authorize quota fallback.                                    |
| R2  | Exact-workdir credentials, fresh account/model cooldowns, model availability and permissions restrict selection and admission.    |
| R3  | Canonical task/goal, role, workspace, draft, files, output contracts and failed evidence survive continuation.                    |
| R4  | Required pin and required independent Checker block an ineligible target; preferred pins permit eligible fallback.                |
| R5  | Used token/spend totals, original deadlines and attempts survive switches/restart. Expiry at dispatch withholds the entire grant. |
| R6  | Missing limits/goals and unverified target enforcement remain explicit; they never become unlimited defaults.                     |
| R7  | Source and delegated worker shutdown is acknowledged before target creation. Uncertainty survives cold restart.                   |
| R8  | Stop/archive/new prompt/new goal/new pin wins during catalog, shutdown, admission and startup, including inactive/detached runs.  |
| R9  | Duplicate failures, lost creation/startup ACKs and process restart cannot replay a dispatch.                                      |
| R10 | Success/failed tests retain their actual verdict; missing evidence remains missing.                                               |
| R11 | Desktop and compact layouts retain the composer/draft and show only acknowledged execution state.                                 |
| R12 | No expensive test models, full local suite or GitHub CI. No DMG until a meaningful tested batch is ready.                         |

[TODO.md](../TODO.md#current-priority--quota-recovery-for-every-agent) owns the
implementation/evidence gaps. Scope each acceptance claim to its source, owner,
provider and execution mode. Controlled quota faults do not prove genuine account
exhaustion; a cold read after archive does not prove recovery during active work.

### Cancellation

Cancellation changes lifecycle state only after the provider acknowledges the interrupt or emits a terminal turn event. If the interrupt is rejected or times out, the agent remains `running` with its active foreground turn intact. Follow-up actions such as replacement, reload, rewind, and Stop must report that failure instead of accepting work they cannot perform. Synthesizing a local cancellation without provider acknowledgment creates a split-brain session: openKals accepts a new prompt while the provider still owns the previous foreground turn.

`wait_for_finish` reports the latest completed turn. A later `turn_completed` clears an earlier `turn_failed` wait override. `lastMessage` is the last domain assistant text from that turn, not a synthetic `[System Error]` row appended after a failed tool. Factory checkers that already emitted `needs_host_verification` JSON must not become `waiting_for_provider` because Playwright later failed.

## Relationships

Agents can launch other agents via the agent-scoped `create_agent` MCP tool. Agent-scoped creation is always asynchronous and always stamps `openkals.parent-agent-id`, pointing back at the caller. Omit `workspaceId` to use the caller's workspace, or pass an existing workspace ID returned by `create_workspace`. Placement never changes parentage.

- **Subagents** — exist as part of the creating agent's work, appear in that agent's subagent track, and are archived with it.
- **Detached agents** — stand on their own after an explicit detach transition, do not appear in the former parent's subagent track, and are not archived with it.

Parent archive detaches a subagent instead of archiving it when either condition holds:

- The child belongs to another workspace.
- The child is currently open in an agent tab.

All other children archive with the parent. After the workspace layout hydrates, the client marks
every managed subagent present in its tabs with `openkals.open-agent-tab.<client-id>=true` through the
generic agent metadata update. This includes background and restored tabs; navigation does not own
the marker. Closing a tab sets that client's label to `false`. Any `true` client label keeps the child
open. Detach clears the parent and every open-tab label. The surviving child therefore becomes a
normal root agent immediately, and closing its still-open tab archives it.

Runtime ownership is resolved from explicit workspace ID and caller context, never from `cwd`. Workspace creation is a separate operation with `local | worktree` isolation; agent creation only selects an existing workspace.

Users can also detach an existing subagent from the subagents track. Detach is deliberately a manual lifecycle gesture, not an agent-facing MCP tool. It removes the parent and open-tab lifecycle labels: it does not stop, archive, move, or restart the agent. The agent keeps its current `cwd` and `workspaceId`, leaves the former parent's track, and behaves like a root agent for tab close, workspace activity, and future parent archive.

`notifyOnFinish` defaults to `true` for agent-scoped creation and background prompt follow-ups because most delegated work needs to report back to the creating agent. Set it to `false` only for truly fire-and-forget agents or prompts.
Permission requests are notification checkpoints, not the end of that subscription. The caller is notified again after a permission response when the child finishes, errors, or requests another permission.
The permission notification includes the normalized request plus the child and request IDs, so the caller can inspect it and respond without fetching agent status.
A watched child that closes before its finish event also notifies the caller so delegated work cannot disappear silently during archive or workspace teardown.

## Provider-managed child agents

Some providers can create their own child sessions inside one provider runtime. OMP's task tool reports these with `child_session` events; `AgentManager` imports the live provider handle, stamps `openkals.parent-agent-id`, and surfaces the result as a normal subagent in the parent's subagents track.

The provider still owns the underlying runtime. openKals keeps an agent record so the child can be opened, tracked, archived, and cascaded with the parent, but prompts and history hydration route through the provider adapter for that native child handle.

## Archive

Archive is a **soft delete**: the agent record stays on disk with `archivedAt` set, the runtime is closed, and the agent disappears from active lists. Archive is **global** — it lives on the server and propagates to every connected client.

Archive sets `archivedAt`, invokes the provider's native archive hook, and cascades to managed
children.

`create_agent_request` can opt an agent into `autoArchive`. In that mode the daemon archives the agent after the first terminal turn event (`turn_completed`, `turn_failed`, or `turn_canceled`). When the agent owns an isolated workspace, auto-archive archives that workspace too; the managed worktree is removed when its final workspace reference is gone.

Archiving runs through `AgentManager.archiveAgent` (`packages/server/src/server/agent/agent-manager.ts`):

1. Snapshot the current session into the registry
2. Set `archivedAt` and normalize `lastStatus` away from `running`/`initializing`
3. Notify subscribers
4. Close the runtime (kills the process if still running)
5. **Resolve children** — detach cross-workspace and open-tab children; cascade-archive the rest recursively

Cascade is what keeps subagent fleets from outliving their orchestrator.
If the parent's runtime close or one child's archive fails, the daemon still
attempts eligible children and later siblings. The parent archive request
reports the original error, or an aggregate of errors, after those attempts;
it never claims complete success. The manager removes the agent before
provider close completes. Retained timeline and provider-subagent state is
discarded only after the entire close operation succeeds; a failure keeps it
for recovery. Failed provider closes or descendants may remain unresolved, and the
client must not retry the parent archive blindly.

Archive errors do not imply rollback. A `handler_error` can occur after the
parent's `archivedAt` is written but before its runtime closes or child cascade
finishes. A parent-only status read cannot certify the whole archive. Likewise,
an active record read after a timeout does not prove the earlier request has
stopped. Keep those outcomes unconfirmed and do not offer a blind retry. A
correlated `access_denied` rejected before dispatch permits Retry only after a
fresh public read confirms that same agent is still active.

Workspace archive is a separate lifecycle. Archiving or removing a worktree can close a surviving
agent record without setting the agent's `archivedAt`, while its `workspaceId` still points at the
archived workspace. History navigation must not infer workspace lifecycle from `agent.archivedAt`
or mutate either lifecycle. The workspace route asks the daemon for authoritative recovery state;
only the route's explicit Unarchive or Restore action changes the archived workspace.

History navigation preserves the selected agent as an explicit recovery target. If both that agent
and its workspace are archived, the workspace recovery action restores the workspace and unarchives
the selected agent as one user action. Other archived agents in the restored workspace remain
recoverable from History. Opening one pins its tab and renders the archived-agent callout. Authoritative
timeline catch-up may load provider history with a runtime-only `history` resume purpose, which must
leave both openKals's `archivedAt` and the provider's native archive state unchanged. **Unarchive** remains
the only transition back to an interactive runtime: it runs the provider's native unarchive hook
(including Codex `thread/unarchive`) before the normal agent resume and timeline hydration flow. A
provider session can be archived outside openKals while its openKals agent remains active. Interactive
resume repairs that drift through the provider's native unarchive hook; history resume does not.

Provider session connection owns every process it spawns until the session is registered with
`AgentManager`. If initialization, persisted-session resume, or initial history hydration fails,
`connect()` must dispose that process before rethrowing; the manager cannot clean up a session it never
received.

## Tabs vs archive

These are two distinct concepts that used to be conflated:

| Concept                    | Scope      | Triggers                   |
| -------------------------- | ---------- | -------------------------- |
| **Tab** (workspace layout) | Per-client | User opens/closes a view   |
| **Archive** (lifecycle)    | Global     | Explicit lifecycle gesture |

Closing a tab on a **root agent** still archives — the tab is the agent's home, so closing it means "I'm done with this agent." A confirm dialog protects against archiving a running agent by accident.

Closing a tab on a **subagent** (any agent with `parentAgentId`) is **layout-only**. The app clears the current client's open-tab label before removing the tab. Another client's open tab remains protected. The agent stays unarchived and stays in its parent's track, so a later parent archive cascades to it when no client still has it open. The user can re-open the tab from the track at any time. Single and bulk tab close apply the same policy.

The asymmetry is intentional: a subagent's persistent relationship lives in the parent's track. Same-workspace subagents are not auto-opened as tabs; the user opens one from that track when needed. A cross-workspace subagent is also auto-opened as a tab in its own workspace so opening that workspace does not appear empty. It remains in the parent's track until it is actually detached.

## Factory-owned agents

Agents labeled `openkals.factory.id` belong to Software Factory. The Factory Floor is their home in that workspace. New Factory directories are named `factory-YYYYMMDD-HHMM-<id>` under `~/Factories`; Floor also uses that path when labels are missing, so an empty create and unlabeled live stations still land on Floor instead of an agent tab. Same-cwd clone workspaces share that tree. The sidebar keeps one Factory row per directory and uses the workspace title when it is not the `factory-YYYYMMDD-…` slug. Floor always lists Governor, Designer, and CTO; Inspect and Pin stay visible. A station without a live agent opens Floor.

Same-workspace Factory agents stay out of `autoOpenAgentIds` and `pickAttentionAgent`. Closing their tab is layout-only even when they have no `parentAgentId`. Click or Inspect opens the station as a host agent chat without pinning it; Pin keeps the tab when you return to Floor. The Floor effect closes unpinned Factory agent tabs except the chat you are on, without hiding or archiving them. First reveal of Floor also opens Files in the Side panel as a background supporting tab so the working tree sits beside the Floor and beside a station chat. It does not steal Files if that tab is already focused, and it does not re-seed Files after the user closes it while already on Floor.

Intake planners use `openkals.factory.intake-id` and stay embedded in Plan Factory. They share the no-auto-open and layout-only close policy, but never supply an execution Factory id or appear as Floor stations. Create them through the prepared workspace's agent handle: a matching directory alone does not preserve workspace identity. The plugin owns approval; opening or restoring their conversation does not start Maker or Checker.

Parent archive still detaches a child that has an open tab. Keep Factory stations parented to the Governor so a closed Governor tab does not archive the Governor and then detach the squad.

## Workspace activity

A root conversation can belong to a selected workspace while running in a separate directory, such as an [AI CoWorker run folder](ai-coworkers.md#launch-from-factory). Keep ownership and execution location independent. Agent-created children retain the workspace boundary used at creation.

Agent lifecycle status stays literal: a parent agent is `idle` when its own turn is idle, even if a child is running.

Workspace status is an aggregate activity signal computed **per `workspaceId`**. Ownership is never derived from `cwd` — many workspaces may share one directory, and same-`cwd` siblings do not clump under one status. Root agents and cross-workspace subagents contribute their normal state bucket to their own workspace. Same-workspace descendants contribute `running` to the nearest ancestor in that workspace; their non-running attention, permission, and error states stay in the parent's subagents track. This makes a cross-workspace subagent behave like a detached agent for workspace visibility and status without removing its parent relationship.

Running provider-native subagents contribute `running` to the workspace owned by their parent agent. Their completed, failed, and canceled states stay in the parent's subagents track.

## The subagents track

The track is a pill at the foot of an agent's pane (`packages/app/src/subagents/track.tsx`): a count you can read at a glance, and a panel behind it — a popover on wide screens, a sheet on compact ones — holding the rows. It floats over the transcript rather than sitting in a band above the composer, so the timeline scrolls underneath it; `packages/app/src/panels/agent-tracks.tsx` owns that placement, and the pill frame is shared with the task list in `packages/app/src/composer/tracks.tsx`.

The rows combine two kinds of children:

- **openKals subagents** are full managed agents. Their membership rule (`packages/app/src/subagents/select.ts`) is:

```
parentAgentId === thisAgent.id  AND  !archivedAt
```

- **Provider subagents** are child executions owned by Claude, Codex, or OpenCode. They are not inserted into `AgentManager` as managed agents. Providers emit a separate descriptor and timeline stream through `agent.provider_subagents.*`; the client keeps that state outside the normal agent store and merges only the presentation rows into the track.

Clicking either kind opens a workspace tab. A openKals subagent tab is a normal interactive agent pane. A provider subagent tab is a read-only timeline pane with no composer, archive, detach, rewind, or fork actions. Both panes use `AgentStreamView`, so message, reasoning, tool-call, and layout rendering stay identical.

Provider timelines use the same structural timeline item format but deliberately have a separate lifecycle and transport. A provider thread/session identifier is not a openKals agent identifier, and closing its tab is always layout-only.

Provider descriptors may include one compact subtitle. The provider owns its contents and formatting; clients display and truncate it without interpreting provider-specific model, thinking, or usage fields.

### Claude provider subagents: the task protocol

Claude Code announces subagent lifecycle on the SDK stream (`task_started` / `task_updated` / `task_notification` / `task_progress`), and openKals reads those announcements rather than reconstructing them from sidechain frames. The live source (`subagents/live-source.ts`) and the replay source (`subagents/replay-source.ts`) both translate into one observation vocabulary (`subagents/observation.ts`), so a fact is derived once for both paths instead of once per path. Gotchas that are not obvious from the SDK types:

- **Not every announced task belongs in the track.** Task subagents announce as `local_agent` and workflows as `local_workflow`; a backgrounded shell announces as `local_bash` with the same `tool_use_id` shape, and ambient housekeeping sets `skip_transcript`. The Claude provider normalizes a workflow to a generic provider-subagent descriptor titled `Workflow`, using Claude's summary as its description and timeline opener. Shared storage, protocol, and UI do not distinguish it from another provider subagent.
- **A task that was never declared gets no descriptor, by any route.** Filtered tasks still emit `task_notification`s carrying a `tool_use_id`, and still emit frames carrying `parent_tool_use_id`. Attributing either produces a descriptor with no identity and a defaulted `running` status — a nameless row that never finishes. Status, presentation updates, and sidechain frames all route through the declaration table.
- **Task ids are session-scoped, not turn-scoped.** Cancelling a turn must not clear the routing table: a backgrounded child settles after the interrupt and needs its descriptor to still exist. Cancellation instead terminalizes the declared children that were running in the foreground, and a later `task_notification` is free to correct that guess. Backgrounded children are identified by `task_updated.patch.is_backgrounded`.
- **A resumed task can be announced again with a new `tool_use_id`.** The first Task tool id remains the canonical descriptor and later ids are routing aliases for the same session-scoped task. The resumed prompt is added to that child timeline.
- **Effort is only reachable through hooks.** It appears nowhere on the message stream at any depth, and the level openKals requests is not necessarily the level that runs — a model that does not support it is silently downgraded. A hook firing inside a subagent reports the active post-downgrade level next to its `agent_id`, which is the same id `task_started` calls `task_id`.
- **Backgrounded subagents emit no frames carrying `parent_tool_use_id` at all.** Everything keyed off that field sees nothing for one; they are visible only because the task protocol announces them.
- **On replay, `<session>/subagents/` holds every descendant, not just this session's children.** `agent-<id>.meta.json` carries `spawnDepth`: `1` is a direct child, `2+` was spawned by another subagent and its `toolUseId` names a Task call made inside its parent's session, which nothing in this transcript can resolve. Replaying those adds rows the live stream never showed, each with no Task card and no recoverable outcome, so they render as running forever. One recorded session showed 10 subagents live and would have replayed 22.
- **Replay `totalTokens` is a context-size reading, not cumulative spend.** Claude Code finalizes a subagent by summing the _last_ assistant message's usage block and shipping that as `usage.total_tokens`. Summing per-entry usage instead multiplies the cached prefix by the turn count and reports a number several times larger than the live path.

Archived openKals subagents disappear from the track, by design. To remove one from the track without closing its tab, use the **archive button** on the row — it opens a confirm dialog and archives the subagent on confirm. Provider-owned rows have no individual openKals lifecycle controls.

The **Archive finished** row at the foot of the panel covers every finished row. It archives idle or errored managed openKals subagents one at a time, and hides completed, failed, or canceled provider-owned rows in the current app session. Native sessions and timelines are untouched. Running and initializing children remain in the track. If a hidden provider child starts running again, the app brings it back to the track.

To keep the agent alive but remove it from the parent's track, use **detach**. The daemon clears the relationship lifecycle labels, emits the normal agent update, and every client reclassifies the agent from subagent to root/sibling from that updated snapshot.

## Why this shape

The decision was to **decouple "close tab" from "archive" only for subagents**, rather than universally:

- **Closing a tab on a root agent still archives** — preserves the existing UX users are trained on
- **Closing a tab on a subagent is layout-only** — fixes the lossy "click to read, close to dismiss view, lose the row" flow
- **Archive button on track rows** — gives subagents an explicit lifecycle gesture in their home surface
- **Detach button on track rows** — lets a subagent continue independently without killing its work
- **Cascade archive on parent** — keeps subagents from leaking when the parent is archived

We considered universal decoupling (no tab close ever archives, archive is always explicit) but rejected it: it changes a behavior root-agent users rely on.

## Limitations

### Subagent accumulation under long-lived parents

A parent that spawns many subagents will see the panel's list grow; the pill only counts them. Managed openKals subagents can be archived individually or with **Archive finished**. That action hides finished provider-owned rows locally; this presentation state resets when the app restarts.

### Cross-client tab dismissal

Closing a subagent's tab on one client doesn't affect other clients' layouts. This is the expected behavior of decoupled tabs and is consistent with how layouts have always worked. Archive remains the global gesture for cross-client cleanup.

## Storage

```
$OPENKALS_HOME/agents/{cwd-with-dashes}/{agent-id}.json
```

`{cwd-with-dashes}` is derived from the agent's filesystem `cwd`. It is not the workspace id; agent storage stays cwd-keyed while workspace identity is the opaque workspace id.

Each agent is a single JSON file. Fields relevant to this doc:

| Field                                           | Type          | Meaning                                                                            |
| ----------------------------------------------- | ------------- | ---------------------------------------------------------------------------------- |
| `id`                                            | `string`      | Stable identifier                                                                  |
| `archivedAt`                                    | `string?`     | Soft-delete timestamp (ISO 8601)                                                   |
| `labels["openkals.parent-agent-id"]`            | `string?`     | Parent agent ID, set automatically for agent-scoped creation and removed by detach |
| `labels["openkals.open-agent-tab.<client-id>"]` | `string?`     | `"true"` protects an open tab on that client; detach clears every matching label   |
| `lastStatus`                                    | `AgentStatus` | `initializing` / `idle` / `running` / `error` / `closed`                           |

See [`docs/data-model.md`](./data-model.md) for the full agent record.
