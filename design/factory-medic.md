# Factory Medic

Status: phase 1 being built (section 14)
Implementation owner: `openkals medic run` in the bundled CLI, separate from `Software-Factory-Plugins`
Host impact: the desktop app starts and keeps the Medic process alive and shows its state; two small RPCs in the Factory plugin (R28, R29)

## Decision

Factory Medic is a small, separate process that watches every Factory and PR run on the host. When a run fails or stalls, Medic heals the run, or asks you for the one thing it needs. Medic never changes code. It changes only the conditions around a run, and it records each failure. Recurring failures become a pattern that can be sent upstream, or a suggestion you can apply.

Medic does not run inside the daemon. A healer inside the daemon dies with the daemon, so a run would have no independent way back. Medic is the second path: the daemon, the Factory and Medic can each fail without taking the others down, and a run keeps going on whichever path is left (section 13).

## 1. Purpose

- **R1.** Medic watches every Factory and PR run on the host. When one fails or stalls, it heals the run or asks you for the one thing it needs.
- **R2.** Medic never changes code. It changes only the conditions around a run: process, provider, model, retry, resume, plugin restart.
- **R3.** The core stays small: one watch loop, one table of symptoms and heals, one ledger. The watch loop makes no model calls.

## 2. Independence

- **R4.** Medic runs as its own process, outside the daemon. It keeps working when the daemon, the plugin host or the Factory plugin is dead or hung.
- **R4a.** The desktop app starts Medic next to the daemon and keeps it alive with the daemon watchdog's rules: restart on exit, or when its heartbeat is ten minutes old, at most three times in ten minutes, then one notification. Medic's death never stops a run; the Factory's own self-retry carries on without it.
- **R4b.** Medic's UI only reads Medic's state and writes its switches. The Medic panel (R23) is a section of Settings → Factory that the desktop app feeds straight from Medic's folder, so it still shows what broke while the daemon is down. A broken panel never stops healing.
- **R5.** Medic reaches the daemon only as a client, over the same connection the CLI and the app use. It calls only public interfaces:
  - the Factory's RPCs: snapshot, health, resume, retry, station edit, decide;
  - the host's RPCs: agents, plugins, providers.
    It never loads code into the daemon and never writes the Factory's files.
- **R5a.** Medic keeps its ledger and cases in its own folder under the openKals home (`medic/`), so a crashed daemon or plugin cannot corrupt the record of what broke.
- **R6.** Medic ships inside the bundled CLI, so the DMG pins it to the openKals commit it was built from. No extra checkout to pin.

## 3. Watching

- **R7.** Medic finds every live run on the host by itself: Factory and PR runs, in every project, attached or not.
- **R8.** For each run, Medic reads:
  - status and any pending decision;
  - each station's state and when it last made progress;
  - whether each station's agent process is alive;
  - provider readiness;
  - the last host-check receipt;
  - the last error.
- **R9.** Medic checks every 30 s, cheaply. It backs off on idle or finished runs, and never adds load to a busy daemon.

## 4. Diagnosing

- **R10.** Fixed rules sort every failure into one kind:
  - daemon restarted (engine detached);
  - plugin dead or hung;
  - station stalled (idle past its estimate);
  - agent process gone;
  - provider refused, out of quota or signed out;
  - credentials missing;
  - Checker protocol mistake while the app's own checks passed;
  - review loop out of rounds;
  - environment block (port, browser, missing tool);
  - unknown.
- **R11.** Each diagnosis records the rule that matched and the evidence it matched on, so every diagnosis can be explained.

## 5. Healing on its own

- **R12.** Medic does these heals without asking:
  - resume a detached run;
  - restart a hung Factory plugin, then resume its runs (the host already restarts one whose process exits);
  - nudge a stalled agent once, then retry the station;
  - retry a station whose agent died;
  - switch a station to the next ready, signed-in provider in the host's order (never a hardcoded provider);
  - retry the Checker once after a protocol mistake.
- **R13.** Every heal has a budget, for example 2 tries per kind per station and 5 per run per hour. When the budget runs out, Medic asks you.
- **R14.** Medic acts only after the Factory's own self-retry window has passed, and records each action on the run. The two never retry the same thing. The Factory's self-retry today: re-attaching a detached run that moved in the last 24 hours, switching a failing station's provider, and one correction for a Checker's browser request.
- **R15.** A heal counts only when real progress follows: a station moves, or a new receipt arrives. A command that merely returned does not count.

## 6. Asking you

- **R16.** Medic asks you only for what it cannot do itself:
  - credentials or a sign-in;
  - a paid or new provider;
  - a review disagreement between Maker and Checker;
  - stopping a run;
  - anything over budget;
  - any unknown failure.
- **R17.** Each ask is one notification and one card. It says what broke, what was tried and the exact choice needed. Its button opens the right place: provider setup, the decision, or the run.
- **R18.** Medic never enters credentials, approves plans, passes a review or delivers.

## 7. Learning (suggestions)

- **R19.** After a run, Medic reviews that run's ledger. It proposes small itemized changes, each with its evidence:
  - a line for the project's `AGENTS.md` or `memory.md` (for example "tests run serially");
  - a role-prompt note (for example "find a status region by role");
  - a provider quirk;
  - a new symptom-and-heal row.
- **R20.** Nothing is applied without approval, except under R35. Every change is versioned and can be undone. A rejected suggestion is not proposed again.
- **R21.** Repeated failures of one kind become a proposed Factory fix, filed as an issue with its receipts. Medic never fixes the Factory itself.
- **R22.** The learning step may call a cheap model. It runs off the watch loop, and a failure there breaks nothing.

## 8. What you see

- **R23.** The Medic panel lists every live run as healthy, healing or needs you, with a one-line history per run (for example "10:42 re-attached after daemon restart").
- **R24.** The Floor and the sidebar show one quiet line while a run is healing. Healthy runs show nothing.

## 9. Safety and records

- **R25.** The ledger is local, readable JSON, appended to and never rewritten. Each entry holds the symptom, rule, action, outcome and timestamps.
- **R26.** One global switch turns Medic off, and one per-run switch tells Medic to leave that run alone.
- **R27.** Medic never restarts the daemon; the desktop watchdog owns that. While the daemon is down, Medic records the outage, waits for the daemon to answer again, then resumes the runs that broke (R12). Medic never touches runs started outside the Factory, and never acts on a run you paused.

## 10. Needs from the Factory

These are the only new work in the Factory plugin.

- **R28.** A `factory.run.health` RPC that returns the R8 facts for one run.
- **R29.** A way to record "Medic acted" on a run, for R14.

## 11. Diagnostic packages

- **R30.** Every recorded failure is a **case**. A case holds:
  - the symptom, the rule that matched and its evidence;
  - the actions taken and the outcome;
  - the run's facts: provider, model, station, role, stage, and app, daemon and plugin versions.
- **R31.** Cases of one kind and provider group into a **pattern**, for example "Codex Checker names a status region by id, 4 runs, 3 projects". A pattern keeps a count, when it was first and last seen, and example cases.
- **R32.** A pattern exports as one **package** (zip or JSON), ready to send upstream. The package holds:
  - the pattern summary;
  - each case's ledger lines;
  - the related receipts;
  - short log excerpts around each failure;
  - the versions involved.
- **R33.** The package is redacted:
  - no credentials, tokens or environment values;
  - home paths shortened;
  - no project code.

  You preview it and send it with one action. Nothing leaves the machine without that action.

## 12. Suggestions where you already look

- **R34.** Suggestions appear as cards in two places:
  - **Bottleneck Inspector**, for harness and provider fixes;
  - **Wiki**, for project notes such as `AGENTS.md` and `memory.md`.

  Each card shows the change, its evidence, and **Apply** / **Dismiss**.

- **R35.** **Apply suggestions automatically** is off by default. When it is on, Medic applies project notes, role-prompt notes and provider quirks by itself. Each one is logged and can be undone. New heal rules and Factory fixes always wait for you.
- **R36.** Apply writes through the owner's existing save path (the role prompts store, the wiki files), so every applied change is versioned.

## 13. Run resilience

A run survives any single failure without you restarting anything.

- **R37.** Every failure has its own way back, owned by a different process:

  | What fails           | What brings it back                              | What the run does meanwhile                       |
  | -------------------- | ------------------------------------------------ | ------------------------------------------------- |
  | Daemon               | Desktop watchdog                                 | Waits; Medic resumes it once the daemon answers   |
  | Factory plugin       | Host plugin restart on exit; Medic when it hangs | Engine detached; resumes from its last checkpoint |
  | Medic                | Desktop app restarts it                          | Carries on with the Factory's own self-retry      |
  | A station's provider | Factory self-retry, then Medic's provider switch | The station retries on the next ready provider    |
  | A station's agent    | Medic retries the station                        | The station restarts from its last hand-off       |

- **R38.** No single process owns a run's recovery. Any one of the daemon, the Factory plugin and Medic can be down while the others bring the run back.
- **R39.** A resume never redoes finished work. Every station hand-off is a checkpoint, and a resume starts from the last one. A resumed run that restarts a finished station is recorded as a Factory defect (R21).
- **R40.** Preflight. Before a run starts, and again before each station, Medic checks what otherwise fails late: the plan's providers are signed in and ready, the run's ports are free, the host browser is available for host checks, and there is disk space. A failed check becomes an ask (R16) before the run spends time on it.
- **R41.** Recovery targets: a detached run resumes within one minute of the daemon answering; a dead station is retried within two minutes; an ask reaches you within one minute of Medic giving up. Medic records how long each recovery took.
- **R42.** A component that fails three times in ten minutes is no longer restarted. It becomes one ask, so failover never loops.
- **R43.** Each run shows its resilience: failures, failures healed, time lost to failures and the longest recovery. It appears in the Floor's dock and in Bottleneck Inspector when a run had a failure; a run with none shows nothing (R24).
- **R44.** Drills. On request, and only on a test project, Medic rehearses failures: stop the Factory plugin, detach the engine, sign a provider out, end a station's agent. A drill passes when the run delivers with no ask. A release candidate runs the drill set before its smoke test.

## Size

Medic reuses existing pieces:

- the daemon watchdog's supervision, for keeping the Medic process alive;
- host notifications;
- the Factory's provider switch, retry, resume and checkpoints;
- Bottleneck Inspector and Wiki as the places suggestions appear;
- role-prompt saving.

The new code is about eight modules:

1. watch loop;
2. rule table (data, not code);
3. heal runner with budgets;
4. ledger and patterns;
5. package exporter with redaction;
6. suggestion writer;
7. preflight checks;
8. drills.

Add the Medic command, the desktop entry that supervises Medic and serves its state, one Settings section, and two Factory RPCs. Estimate: 2,500 to 3,500 lines with tests. Adding a heal later means adding a row to the rule table, not writing new code.

## 14. Implementation

### Where each piece lives

| Piece                    | Where                                                | Why there                                                                                     |
| ------------------------ | ---------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Medic process            | `openkals medic run`, `packages/cli/src/medic/`      | The CLI already ships in the DMG, is its own process, and connects to the daemon as a client  |
| Supervision, asks        | `packages/desktop/src/medic/`                        | The app already supervises the daemon; Medic gets the same rules and the system notifications |
| Medic panel              | Settings → Factory → Medic, fed by a desktop command | Readable while the daemon is down                                                             |
| R28 health, R29 record   | Factory plugin                                       | Only the Factory knows its failure codes and station generations                              |
| Quiet healing line (R24) | Floor dock, from the R29 record on the snapshot      | The Floor already owns the run's status lines                                                 |

Medic's folder is `$OPENKALS_HOME/medic/`:

- `config.json`: the global switch and the runs to leave alone (R26);
- `ledger.jsonl`: one line per observation, diagnosis, heal, outcome and ask, appended only (R25);
- `state.json`: each live run's health and its last lines, rewritten whole after every check, for the panel;
- `heartbeat.json`: Medic's pid and last check, so the app can tell Medic is alive.

### The check

Every 30 s Medic:

1. checks the daemon answers `/api/health`; if not, it records the outage once and waits (R27);
2. lists runs with `factory.sidebar.summary` and skips paused, finished and left-alone runs;
3. reads each live run with `factory.run.health`;
4. matches the rule table, first match wins;
5. runs the heal if the rule's wait has passed and the budget allows, or sends the ask once;
6. on later checks, counts a heal as done only when the run's activity revision or a station's state moved (R15).

The rule table is data in `packages/cli/src/medic/rules.ts`: each row names a kind, a match over the health facts, how long the symptom must hold, the heal and the ask. Phase 1 rows:

| Kind                 | Match                                                           | Holds for | Heal                                                 |
| -------------------- | --------------------------------------------------------------- | --------- | ---------------------------------------------------- |
| Review exhausted     | decision `review_exhausted`                                     | 0         | ask                                                  |
| Credentials missing  | failure code names missing credentials or a signed-out provider | 0         | ask, opens provider setup                            |
| Checker protocol     | Checker failed on a host-check request code                     | 0         | Retry once                                           |
| Provider refused     | failure code is a provider, quota or capacity refusal           | 1 min     | switch to the next provider option, then Retry       |
| Waiting for provider | decision `waiting_for_provider`                                 | 15 min    | switch to the next provider option                   |
| Environment block    | failure names a port, the browser or a missing tool             | 0         | ask                                                  |
| Station failed       | station failed and the Factory offers Retry                     | 0         | Retry once                                           |
| Daemon restarted     | running, engine detached, no decision                           | 7 min     | `resume` (after the Factory's own 2 s, 1 min, 5 min) |
| Agent gone           | a started station whose agent is missing, closed or errored     | 2 min     | pause then resume that station                       |
| Station stalled      | a started station whose agent is idle                           | 10 min    | steer once, then pause and resume                    |
| Yours                | a decision only you make: plan, gap, stop, recovery, paid       | 10 min    | ask; never answered                                  |
| Unknown, retryable   | any other decision that offers Retry                            | 1 min     | Retry, then the Factory's Recover                    |
| Unknown decision     | any other decision                                              | 2 min     | the Factory's Recover                                |
| Run quiet            | running, no station working, nothing moved                      | 30 min    | the Factory's Recover                                |

### Unknown failures

A failure Medic has no row for still gets healed: Retry when the Factory offers it, then the Factory's own Recover, which diagnoses the run itself. Only when both fail does Medic ask. Each step is recorded with its evidence, so a pattern of unknowns is visible in diagnostics and can become a row of its own. Medic never answers a decision that is yours (the "Yours" row), and leaves alone a run idle for more than a day, as the Factory's own re-attach does.

### What a heal leaves behind

Every heal, outcome and ask is a line in Medic's ledger and a record on the run (R29) carrying its detail: the rule, its kind, the evidence it matched, the action, the outcome, what was tried, how long the symptom held, and how long recovery took. The Factory keeps the run's records in `.openfactory/medic.<factoryId>.json` and puts them in the run's diagnostics export as `medic.json`, so a package you send shows how the run was healed. Heals make no notification; only asks do, so a healed run feels like nothing happened.

### Estimated against actual

Medic watches every run from start to finish, so it keeps the book: the Floor's whole-run estimate when it first saw the run, the last estimate before the finish, the wall time from the first station's start, the stations' working time, each station's estimate against its time, and how many heals the run needed. A finished run adds one row to `$OPENKALS_HOME/medic/estimates.md`. Nothing shows the file yet; it is there to tune the estimates.

### Model

Settings → Factory → Medic picks the model Medic may reason with: Automatic, the first provider in the host's order that is enabled, signed in and available, or one you choose; a chosen model whose provider is not ready falls back to Automatic. Medic checks every five minutes. With no provider ready it asks you once to sign in, rather than reason about failures it cannot reason about. The rule heals keep running without a model.

### What you see

- Every heal is a quiet notification saying what Medic did and why; asks make a sound.
- The Floor's dock shows Medic's latest line, and a **Heal** button asks Medic to look at the run now: it skips its waits, starts the run's budget fresh, and says so when it finds nothing to heal.
- The rail and sidebar have a Factory Medic entry, with Medic's mark, that opens Settings → Factory.

### The healer

Rules cannot cover every failure, and a run that keeps failing an unknown way would loop on Retry and Recover. When a rule's heals are spent, or you press Heal and no rule sees a problem, Medic starts the healer: an ordinary openKals agent, "Healer · <run>", in the run's project, with the run's facts, what Medic tried and Medic's recent log. You can open the chat and talk to it. It runs only in a mode that cannot change files (Plan for Claude and Antigravity, chat for Goose); Automatic picks a model the run already works with when its provider has such a mode, then the first ready provider that has one, and with none Medic asks you to sign in rather than run a healer that could write. Its last message is a JSON verdict: a cause, one of Medic's heals (retry, Recover, resume, restart or steer a station, switch its provider) or "only you can help", and a plain message for you. Medic acts within its budgets, at most three consultations per run per hour and one per symptom, and never for a decision that is yours. A healer action's notice opens the Healer chat.

When the daemon does not answer there is no chat to start, so Medic reaches the provider itself. It reads the providers from the host config in the order Automatic uses, checks each one's CLI (installed, signed in by its own sign-in, a mode that cannot change files) and runs the healer through that CLI with the same prompt and verdict, plus the end of the daemon's log. The desktop watchdog gets two minutes to bring the daemon back first. Medic then diagnoses each run it was watching from its last facts, writes the ledger and asks you; a heal the healer chose waits for the daemon and is dropped if the run moved once the daemon answers. After ten minutes down Medic asks once about the daemon itself. Settings → Factory → Medic lists the providers Medic can reach this way.

A heal the healer chose that does not help leaves its finding in the ask that follows, so you read what the healer saw rather than the rule's generic words.

### Auto heal time

Settings → Factory → Medic sets how long a problem lasts before Medic heals it on its own: 60 seconds by default, from 30 up to 360, or Off. A rule that waits longer waits only that long; a rule that acts at once still does. Off keeps Medic watching and asking, and it heals only when you press Heal.

### Paused stations

The Factory records who paused a station: Medic's commands carry a `cmd_medic_` id, anything else is you. Medic restarts a station it paused itself and one whose pause got stuck with an error, and leaves a station you paused alone.

### The machine

Every five minutes Medic reads free disk and memory. Under 5 GB or 5 % of the disk free, it asks, naming the finished Factory runs the storage scan would remove and the space that frees; it removes nothing itself. Under 10 % memory free with more than one run working, it recommends one Factory at a time. A station waiting ten minutes for your permission gets one reminder.

### Phases

1. **This build:** the Medic process and its supervision, the check, the rule table with the unknown-failure ladder, the healer agent, pause restarts, disk and memory asks, budgets, the ledger and state, asks, R28, R29 with heal detail in diagnostics, the Heal button, the quiet line, the estimate book, and the Medic panel with its switch and model.
2. **Next:** preflight (R40), drills (R44), each run's resilience figures (R43). Medic's own provider runtime for when the daemon is down is built.
3. **Then:** learning and suggestions (R19 to R22, R34 to R36), cases, patterns and packages (R30 to R33).
