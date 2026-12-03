# QA

QA is the main bottleneck of openKals's product development.

The bar is four questions:

1. Does it work well?
2. Does it regress anything else?
3. Was it tested on every platform it affects?
4. Is there automated coverage, and is that coverage real?

Every pull request needs evidence for the questions its change touches. Pull requests without evidence get closed.

## Evidence

Evidence is something someone else can look at:

- The commands you ran, pasted with their output
- The tests you added and their results
- Before and after screenshots
- A video of the interaction
- Logs, requests, responses

Redact what you need to, keep the technical details. If an agent did the work, submit its raw output. A summary drops the details someone else needs to check it.

## Does it work well

A feature that works but stutters, shifts the layout, or misaligns by two pixels is not done.

For UI, that means matching the design system in visuals, in interaction, and in performance. [design.md](design.md) is the reference.

Agent Squad chrome is [factory-floor.md](factory-floor.md). A thinner steer box, a Factory-only placeholder, or a sidebar row labeled `main` is not done.

Greenfield Factory delivery requires a crash-free HTTP prove and the intended product journey on GET `/`. The HTML baseline requires a semantic content region and designed CSS; it does not judge taste or require decorative imagery. Independent browser review checks intent fit, contrast and responsive composition. A localhost form that only returns `/health` 200 is not `verified`. Failed baseline feedback must identify the missing condition so a repair can address it without discarding working behavior. Verification must name which host missed the original jobs; Specs stay open until independent checking and product look both land. The live map is `Software-Factory-Plugins/docs/architecture.md`.

For changes to station startup, execution, recovery or verification, include a bounded live Factory check in the meaningful batch's acceptance. Record public intake, the native models/effort, actual work, required independent Checker, Host test/runtime/browser results and final verdict against the tested source revisions. Startup, a scripted transport, or a validated failed receipt is not a passing delivery. Use only approved cheap models and retain failed runs. Follow [the live-model isolation guide](ad-hoc-daemon-testing.md#live-models-on-this-mac).

The two things that go wrong most often:

- **Layout shift.** Content that jumps as data arrives, a row that resizes when a badge appears, a panel that reflows on first render. Watch the change on a slow connection and on first load, not just after everything is warm.
- **Alignment.** Things align to their glyphs, not to their touch targets. See the alignment rules in [design.md](design.md).

## Does it regress anything else

openKals is composable by design, which means your change sits next to features you didn't touch. Open the surfaces around it. A change to the agent list affects archive, subagents, and tabs; a change to git actions affects worktrees and the checkout flow.

Performance is part of this. The app is Expo React Native, not a web app in a native shell. You are not writing CSS, styles resolve differently, and performance characteristics differ per platform. What feels instant in a desktop dev build can be visibly slow on a phone.

If your change touches a hot path such as the terminal, the message list, or git polling, submit before and after numbers. [terminal-performance.md](terminal-performance.md) has the terminal pipeline and its benchmarks, and [development.md](development.md) covers renderer and React profiling.

## Every platform it affects

Your code does not only run on the platform you tested it on. The same app ships to iOS, Android, browser web, and Electron on macOS, Windows, and Linux, and the daemon runs on all three desktop operating systems plus Docker.

You aren't expected to own every device. You are expected to say what you covered:

| Platform        | Tested | Notes |
| --------------- | ------ | ----- |
| iOS             |        |       |
| Android         |        |       |
| Web             |        |       |
| Desktop macOS   |        |       |
| Desktop Windows |        |       |
| Desktop Linux   |        |       |

Install what you reasonably can. An iOS simulator and an Android emulator cover most of the gap on a single machine, see [development.md](development.md) and [android.md](android.md).

For the rules about which code runs where, read the platform gating section in [CLAUDE.md](../CLAUDE.md). The recurring traps have their own docs: [hover.md](hover.md), [unistyles.md](unistyles.md), [floating-panels.md](floating-panels.md), [mobile-panels.md](mobile-panels.md), [expo-router.md](expo-router.md).

App and daemon versions also drift, in both directions. That has its own contract: [protocol-compatibility.md](protocol-compatibility.md).

## Automated coverage that means something

Tests are evidence only when they exercise the real thing.

- A bug fix needs a regression test that fails on the old code for the reported reason.
- A feature needs tests that go through the same interface a user or a caller uses.
- Web flows need an actual Playwright run, not a mocked-out approximation of one.
- Agent provider work needs manual verification against the real provider by someone who can tell that it worked. A fixture and a mock prove the fixture parses, nothing more.

Tests that mock away the behavior, assert on internals, or pass against the broken code claim coverage that isn't there.

### Packaged Electron input and capture

Confirm that text reached the input before testing whether a refresh retains it.
After closing an embedded PDF, Electron's first automation `fill` can return
without an input event. Click the composer and send real key events for that
boundary. Keep the failed probe beside the corrected evidence; an empty input
before Recheck does not prove that Recheck erased a draft.

Wait for responsive panes and retained composers to become visible before using
their controls. Run inactive-window captures through the packaged smoke harness;
its isolated Chromium flags keep rendering active without taking focus from the
person using the Mac.

[testing.md](testing.md) is the standard, including how to run suites without freezing your machine. For driving a real daemon in a test, see [ad-hoc-daemon-testing.md](ad-hoc-daemon-testing.md). For mobile flows, [mobile-testing.md](mobile-testing.md). For Electron screenshots, [browser-capture-harness.md](browser-capture-harness.md). Packaged desktop UI tests skip Google SSO with `OPENFACTORY_SSO_DISABLED=1`; desktop-dev skips it unless `OPENFACTORY_SSO=1`. See [development.md](development.md).
