# Factory operations views

The left sidebar, Needs your attention, Your impact, and New PR entry flow are
first-party operations views. They use Factory-owned facts but keep host-owned
project navigation, pinning, search, and display modes intact.

The October 8 screenshots and comparison HTML are reference mockups. Their
project names, wait times, approval loads, capacity bars, percentages, and
before/after values are sample data. Do not put those numbers in a live view or
derive them from labels. A future demo may show them only behind an explicit
**Sample data** marker, separate from real status.

## Left sidebar

Keep the existing sidebar as the single project/workspace tree. Pinned work
stays visible above Factory work. Factory-focused rows represent existing
projects, ordered by the most urgent saved run associated with an active
execution workspace. The same project must not appear in a second list.
Unpinned ordinary projects sit behind an accessible, collapsed-by-default
**Other projects** disclosure; expanding it lasts for the current sidebar
session. Search and the user's explicit display mode remain reachable.

Counts are Factory runs, not project rows. A project may have several runs.
Show a number only when every relevant host reports complete coverage and the
runs can be reconciled with the visible project scope. Show an unknown marker
for a disconnected host, partial scan, malformed result, or unlinked run; never
turn missing data into zero. A saved `running` ledger is not a live **Working**
claim. The green Working mark needs a fresh observed worker occupying a live
slot. Detached or unobserved runs get text that says what is known. Status text
and shape must still work in grayscale and at high text scale.

A project row retains its ordinary expand/pin/menu behavior. Opening its Agent Squad
opens the workspace's primary saved run. A secondary run cannot promise an
exact-run deep link until the host and plugin agree on a scoped launch intent.

## Needs your attention

Show cause-specific cards for persisted Factory decision, provider-wait, or
failed states, plus verified live agent permission waits. Use the Factory
decision ID and recorded question, not a string guess from an agent transcript.
An agent target needs a current, non-archived selected-host snapshot with
matching Factory, station, generation, and execution-workspace identity.
Expose a separate labeled action for each waiting agent when several stations need permission.
A missing overlay, unavailable agent directory, unavailable host, or incomplete
scan gets a visible coverage notice. Do not show an all-clear when coverage is
incomplete.

An agent-owned permission card opens that specific agent. A Factory-owned
decision or recovery card opens the existing workspace Agent Squad or PR Agent Squad,
where the user chooses a saved run and acts using the existing revision-fenced controls.
Do not add bulk Restart, Start next, approve, headless verification, or
send-back actions from the prototype without a separate public contract and
product decision. Do not claim a run is “stuck” from a station failure alone;
the prototype's 30-minute no-progress rule has no measured heartbeat source.

## Your impact

Show observed current Factory facts and review outcomes with their time window,
denominator, exclusions, and coverage. Old ledgers without reliable start
metadata are excluded from windowed rates and counted as exclusions. No
pre-agent baseline, idle agent-hours, approval capacity, wait-share percentage,
cost per accepted PR, or escaped-defect rate is available from current Factory
events. The prototype comparison must not be presented as a live
measured comparison. In particular, “−77% wait” is a sample label, not a
production metric. The screen opens on observed data. Reference mockups stay
outside the live surface and visibly identify sample data. Never mix fixture
values into an observed panel or save them as results.

The observed Developer, CTO, and CEO tabs are perspectives on the **same
selected host**. They do not change the data scope or claim individual, team,
or company attribution. Developer emphasizes attention and review activity;
CTO emphasizes occupied worker slots, attention, and review evidence; CEO
shows delivered-run and report counts as operational indicators. Lead time,
focus hours, approvals by person, shipped features, capacity freed, cost, and
customer outcomes need separate sources. Current facts are a snapshot;
review outcomes use a fixed 30-day run-start window. Do not add live
Week/Month/Quarter controls until a versioned public contract can filter those
events. Each perspective preserves unavailable, partial, and empty-review
states without turning missing data into zero.

The approved impact layout has **Developer**, **CTO**, **CEO**, and **Sources**
tabs. Keep four qualified operational KPI cards above Usage, Velocity, and
Learning. Attention and its provider-wait subset lead the Developer view.
Delivered Factory runs are not merged pull requests; accepted Factory gates
are not GitHub first-review acceptance. Do not substitute one for the other.
The old Before/After/Compare controls and illustrative sample preview are not
part of the observed screen.

Sources explains the selected host's inventory and report coverage, observation
time, run-start window, and exclusions. Token history, merged-PR history, eval
registration, cross-run knowledge reuse, organization identity, and billing
need dedicated collectors or authorization contracts. Show **Source needed**
with that specific missing capability; View source navigates to its explanation,
not a nonfunctional connection flow. An unavailable collector does not prove
that the user's GitHub or provider account is signed out. Missing sources never
turn into zero activity or a claimed improvement.

A proportional chart is allowed only with complete coverage, a valid numerator,
and a nonzero denominator. State both counts in visible text and in the accessible
name. Partial reads remain qualified counts, never chart proportions. Review
charts use eligible delivered runs and accepted gates as distinct denominators.
An empty review window gets an empty state. Keep theme-derived chart marks
legible without color and all text tied to the common interface/data font roles.
Knowledge delivery receipts do not establish registered evals, time saved,
quality uplift, or cross-run learning reuse.
The installed Profiler plugin runs AIDA locally, but its current public
`profiler.report` response exposes session count, findings, warnings, and HTML,
not Factory-linked timeline, focus, PR, or decision events. Session span is not
focus time. Keep any future AIDA session-insights panel separate from Factory
impact claims. Integrate only through a versioned, host-mediated structured
projection with explicit transcript coverage and Factory/session identity;
do not parse report HTML or let an optional transcript scan block current facts.

## New PR project choice

The host owns the project picker and pin state. A project is pinned for this
view when one of its same-host workspaces is pinned. Show pinned projects
immediately; keep known-unpinned Recent projects collapsed until expanded in
the session. Keep unknown pin state visible so an older host cannot hide a
project silently. Expansion must reach every recent project. Preserve GitHub
sign-in, repository selection, and the requirement fallback.

## Factory and PR completion estimates

Show a rough overall estimate and per-station remaining-work estimate after a
team plan exists in either a Factory or PR Agent Squad. Format durations as days,
hours, and minutes. These are not calendar deadlines: the plan's station graph
and coarse role seeds supply the initial projection, and completed station-run
time may calibrate it. Effective station and writer concurrency limits constrain
the overall projection. Timeout caps are safety limits, never ETA inputs.

Keep the estimate scoped to the selected run. Completed stations show
completion. Failed, canceled, or invalid plans have no numerical finish
estimate. Known provider-quota, permission, human-decision, paused, or stopped
blocks show the cause rather than a ticking countdown. When a plan exists,
**Estimate remaining build work** re-reads that run and offers a conditional
station-run budget after resume or retry. Failed or canceled stations use a
fresh role seed because partial work may not be reusable; completed stations
stay complete. Invalid graphs or missing plans produce no number. The action
does not resume work, contact a provider, or clear a decision. It never calls
the result a calendar finish time. A station card shows its own blocker, not
an unrelated station's blocker. Preserve optional timing across
checkpoint/restore without charging disconnected time as active run time. A
provider turn may contain internal permission or token waits, so even observed
run time is not pure productive time. The accessible `(i)` disclosure explains
the inputs, rounding, token and permission limits, human review, rework, and
why the number is not a promise.

## Verification

Test the pure classification/projection contracts, malformed and partial
responses, multi-run workspaces, cross-repository IDs, detached live state,
pin unknowns, and long project lists. Then exercise the public plugin boundary
and rendered wide/compact, light/dark, keyboard, grayscale, and high-text
states with isolated daemon and disposable home. Use retained screenshots and
logs for visible claims. Never use the production daemon on port 6767 as test
infrastructure. A source test does not prove the packaged DMG.
For estimates, also test checkpoint timing over stop/restore, dependency and
writer caps, unknown/failure paths, PR and greenfield plan projection, live
recalculation, blocker scoping, and the public PR Agent Squad plus rendered `(i)`.
