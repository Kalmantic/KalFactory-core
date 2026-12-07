# Factory Medic

Factory Medic heals Factory and PR runs from outside the daemon. The requirements and the rule table are in [design/factory-medic.md](../design/factory-medic.md); this doc is for working on it.

## Where it lives

| Piece                                                                                                                 | Code                                                          |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| The Medic process (`openkals medic run`)                                                                              | `packages/cli/src/medic/`                                     |
| Rule table                                                                                                            | `packages/cli/src/medic/rules.ts`                             |
| Start, keep alive, show asks and heals, serve state                                                                   | `packages/desktop/src/medic/`                                 |
| Settings → Factory → Medic                                                                                            | `packages/app/src/screens/settings/medic-section.tsx`         |
| Rail and sidebar entry                                                                                                | `packages/app/src/components/sidebar/use-medic-navigation.ts` |
| `factory.run.health`, `factory.run.medic.record`, `factory.run.medic.request`, the Floor's Heal button and Medic line | `Software-Factory-Plugins/src/medic/`                         |

Medic talks to the daemon only as a client, through those Factory RPCs and the public run commands. Add fields to them; never narrow or remove one, because Medic and the Factory can ship at different times.

## Its files

Everything is under `$OPENKALS_HOME/medic/`: `config.json` (switch, model, runs left alone), `ledger.jsonl` (append-only), `state.json` (what Settings shows), `heartbeat.json`, `medic.lock` (the pid of the one Medic acting on this home), `estimates.json` and `estimates.md` (estimated against actual time per finished run). Each run also keeps Medic's last records, with heal details, in `.openfactory/medic.<factoryId>.json`; the run's diagnostics export carries them as `medic.json`.

## The healer

The healer is an ordinary agent Medic starts through the daemon (`packages/cli/src/medic/healer.ts`): prompt, JSON verdict schema, one follow-up when the answer does not parse. It must run in a mode that cannot change files; `resolveHealerModel` in `model.ts` refuses providers without one, so never relax that to "any mode". Labels `medic: healer` mark its chats.

On Automatic the healer takes a model the run it looks at already works with, the troubled station's last, and falls back to the smallest model, by name, of the host's first ready provider. A provider's default is often its largest model: a Pi and Antigravity run whose Antigravity Checker failed was healed by Claude Opus, because Pi has no read-only mode and the failing provider is tried last. When the run is stuck on a provider (a rule whose ask opens provider setup), that provider is tried last, your chosen model included: a healer started on a provider out of quota fails the same way. A run built on small models is then never diagnosed by the host's largest one: before this, Automatic meant the first provider's default, and a Haiku test run was healed by Opus.

With the daemon down the healer runs through `createDirectProviderRuntime` (`packages/server/src/server/agent/direct-provider-runtime.ts`), which builds the provider registry from the host config the way the daemon does and drives each provider's own client in Medic's process. The same read-only rule applies, and every tool the provider asks for is refused. Direct healers have ids starting `direct:` and no chat, so their notices open the run. The survey spawns each provider's CLI; it runs every 30 minutes while the daemon answers and every 10 while it does not, so keep it off the watch loop's hot path.

## Adding a heal

Add a row to `MEDIC_RULES`, specific rows before general ones, and a test in `medic.test.ts` that drives the check with fake ports. A row names its kind, its match over the health facts, how long the symptom must hold, the heals to try in order and the ask. Hold long enough for the Factory's own retry to go first.

Then add a scenario to the heal simulation in the plugin (`Software-Factory-Plugins/src/medic/heal-simulation.test.ts`). Fake ports accept any command, so `medic.test.ts` cannot tell you the Factory takes the heal. The simulation runs this checkout's Medic against the real Factory runtime with scripted agents: a team of several stations on different models meets a failure, and the run must reach verified with no ask. Medic's clock is virtual, so a scenario takes seconds. Medic's core (`medic.ts` and what it imports) must stay free of package imports, because the plugin's tests load it straight from source.

## Refused heals

The Factory can refuse a heal. Medic sorts the refusal by its code:

- The run moved under Medic or the Factory was mid-write (`stale_*`, `station_command_conflict`, `factory_transaction_busy`, `start_in_progress`, `partial_work_checkpoint_pending`): the heal never ran, so it is tried again on the next check's facts, up to three times, without spending the rule's ladder or the run's hourly budget.
- Anything else spends the step. The ask and the healer are told the heal was refused, with the code, never that it was tried.

A Retry on a stopped run must name the saved checkpoint's progress revision. `factory.run.health` reports it as `retryActivityRevision`, and Medic sends it as `expectedActivityRevision`; without it the Factory answers `activity_revision_required`. Medic 2.5.0 sent none, so its Retry of a failed station was refused.

A symptom that clears starts fresh: its ladder, refusals, asks and healer consultation are forgotten, so the same failure a day later is healed from the first step again. The same failure back within 30 minutes of its heal was not healed, only given one more attempt: its ladder goes on from the step it reached, which ends at the healer, instead of trying that heal again. A Checker on a small model that makes the same browser-request mistake every time otherwise loops on Retry until the hourly cap.

## Rules nothing enforces

- Medic never restarts the daemon; the desktop watchdog does.
- One Medic acts on a home. Two would each retry the station and each ask the healer, so every step lands twice in the ledger. A second `medic run` on a home whose lock holder is alive stands by instead of leaving, since the app reports a Medic that keeps exiting as stopped, and takes over when the holder goes. A lock left by a dead Medic is taken over.
- Medic must exit when it stops. The app starts it with an IPC channel, which keeps a stopped process alive, and the OpenCode runtime it loads listens for SIGTERM, so the signal alone does not end it. `medic run` listens before its first check and exits once it stops. The app also kills a Medic whose heartbeat is ten minutes old, so a hung Medic is restarted like one that died.
- It never answers a decision that is yours (the `YOURS` list), never acts on a station you paused, and leaves finite or older-host runs idle for a day alone. The Factory sidebar explicitly identifies run-until-complete runs so overnight inactivity does not block their recovery. Stop and user pause still apply. A station waiting on a permission request is yours too: after two minutes Medic asks you in its own words, and no healer is started, because a healer can only repeat that you must answer. A station whose turn was cut off with no pause asked (the daemon went down under it) reports `pausedBy: "interrupted"`: nobody chose that pause, so Medic resumes it. "Idle" is read from the engine checkpoint's last write, the Factory's own measure; the sidebar summary's `lastActivityAt` is often empty, and a run Medic cannot date counts as idle.
- It never changes code. Heals are run commands and station controls only.
- A provider problem goes to you as a sign-in only when its rule has no heals of its own or no provider is ready. While another provider is ready, the wait can be something else, so the healer looks first.
- A provider switch Medic makes keeps the station's planned pin, so it never ties a station to the provider it picked. A station you pinned is yours: the Factory refuses Medic's switch with `station_pinned_by_you`. Medic remembers that refusal, from its ledger across restarts, skips the switch on that station from then on, and says in the ask that it left the station on the provider you pinned.
- Heals notify quietly; only asks make a sound.

## Trying it

Against the dev daemon:

```bash
npm run cli -- medic run --interval 5
```

```bash
npm run cli -- medic status
```

The repo CLI uses the checkout's dev home, so Medic's files land in `.dev/openkals-home/medic/`.

### Private process restart check

Run these separately from the host checkout, using a new evidence directory each time:

```bash
npx tsx packages/desktop/e2e/factory-checkpoint-restart.mjs /absolute/path/to/resumed-proof
npx tsx packages/desktop/e2e/factory-checkpoint-restart.mjs /absolute/path/to/paused-proof --user-paused
```

The harness starts and restarts a private supervisor and daemon on an allocated port,
loads the sibling Factory plugin, and drives Medic through its production WebSocket
ports. Set `OPENKALS_FACTORY_PLUGIN_SOURCE` for another Factory checkout. Temporary
homes and repositories keep it away from the production daemon and running agents.

Add `--app /absolute/path/to/mounted/open-Factory.app` to either command for the
package boundary. It requires a read-only disk-image mount and runs the app's
Helper, supervisor, daemon, Factory and Medic. It does not launch the desktop GUI.
The source checkout still seeds the reviewed prepared-run fixture; provider shims
run on plain Node, as external vendor CLIs do. Keep a package result tied to that
exact version and DMG; it does not validate a later candidate.

The prepared, reviewed run and provider replies are fixtures. Medic uses its normal
rules and a virtual clock; time advances only while the engine is detached. Advancing
it while healthy work is running invents stalls. These checks exercise real file
checkpoints, provider processes and host browser verification without model calls.
Evidence retains the generated project, immutable browser receipt, test results and
screenshots before cleanup. These checks do not establish live-model behavior or
the desktop GUI, sign-in and device matrix.
