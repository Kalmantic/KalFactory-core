# Run modes: the conversation starts every run

The conversation is the entry point for a Factory run, a pull request run, and an
ordinary agent chat. A run-mode control sits with the other composer controls
and says which one the message starts.

This file is the contract. The screens it describes live in the app's composer
and in the Factory plugin's planning panel and Agent Squad panel. The run the
control starts is shaped and then executed under the plugin's contracts:
[dynamic team runs](KalFactory-plugins/docs/dynamic-team.md)
and [throughput](KalFactory-plugins/docs/throughput.md).

The [AI CoWorkers contract](ai-coworkers.md) owns the prioritized single-coworker
launch from Factory and its checklist/document requirements.

## The start chat

The app opens on a conversation. There is no form to fill before the first
message, and no navigation sits above the conversation.

- **Desktop launch opens the start chat** (`/new`), not Home. Home stays one
  click away for onboarding: providers, pairing, importing a session.
- **The folder is a chip, and it has a default.** An agent chat started outside
  a project shows **New chat folder**. Sending creates a fresh directory under
  `~/Projects`, including that parent on a new machine. Names end with the
  local date and time, for example `Chat-16-Nov-2026-12-08-AM`. Opening the
  screen creates nothing. Picking an existing folder, or starting from a
  project, uses that folder instead. Renaming is optional. A creation error
  keeps the message available for retry or choosing another folder.
- **⌘↵ sends**, as the Create button does.
- **The middle of the screen is the empty state for the mode**, not a title and
  not a picker. The empty state is the table under [The empty copy](#the-empty-copy).
- **Chips that only an agent chat uses hide in `Factory` and `PR`.** Local or
  worktree, and chat or terminal, describe the agent's workspace; a Factory run
  prepares its own.

A new chat inside a workspace is the same conversation: the same pill, the same
empty state, the folder fixed to that workspace.

### One way in

Every entry that starts Factory work opens the start chat with the mode already
picked. **Build Something New** opens it in `Factory`; **Work on a PR** opens it
in `PR`. The New menu, Home and the sidebar's empty state use the same route,
`/new?mode=factory` or `/new?mode=pr`, on a host that has the Factory plugin.
The mode control itself only appears on such a host; elsewhere the chat is an
ordinary agent chat.

Each mode brings its own folder until you pick one. Factory makes a new
project in `~/Projects`, named from the goal. PR opens the pull request's
repository: the checkout the host already keys by that remote
(`remote:github.com/owner/name`), else a fresh clone in `~/Projects`. The link
in the message decides, so a PR from any repository works from any folder; see
`packages/app/src/plugins/run-mode/pull-request-folder.ts`.

The plugin's own launch forms are gone: the Build Something New form with its
fixed workflow and its Plan with me / Just build buttons, the Work on a PR
picker, and Plan with an Agent, which was a new chat by another name. The
planner shapes the team after the first message, so a form that picks the
workflow first contradicts the run model.

## The control

The control is a segmented pill in the composer's toolbar, beside the model and
thinking chips, using the app's own `SegmentedControl`. It has three modes:

| Mode      | Icon             | What the message starts                             |
| --------- | ---------------- | --------------------------------------------------- |
| `Agent`   | `Bot`            | an ordinary conversation with the agent             |
| `Factory` | `Factory`        | a Factory run in the project the conversation is in |
| `PR`      | `GitPullRequest` | a Factory run against a pull request                |

The segments sit in one pill and the selected one is inverted, so the control
reads as one choice rather than three buttons. The icons are the app's own, and
the selected segment keeps `foreground` on the inverted surface rather than
taking an accent fill, because a mode is not the one primary action on a screen.

The mode belongs to the chat. A new chat starts over with the detected mode, and
an untouched chat keeps what the user picked.

### The lock

A Factory or pull request run owns the conversation from the moment it starts,
so the control locks. A locked control is disabled, it says why, and it keeps the
mode the user picked.

The lock lifts when the run ends. A user who picked `Factory` and then changed
their mind does not get their choice back by accident, and a user mid-run does
not change what the run is.

### Plan mode

A Factory or pull request run always starts in Plan mode, so the composer's
Plan-mode control is locked to Plan in those two modes. In `Agent` mode it is the
user's choice.

Planning comes first: the planner develops the brief, the proposal opens, the
user approves the team, and only then do stations start writing.

Keep planning on the eligible model selected in chat. Required workflow pins
stay authoritative; a preferred Maker does not replace that planner selection.

Answers and delegated product choices in the initial Goal count from the first
turn. **Use best judgment** resolves optional preferences; record assumptions
instead of reopening them as questions. Keep the initial seed consistent with
that rule and name its captured brief/team files: a conversational answer alone
cannot make the persisted proposal reviewable.

## Detection

Detection reads the message and never overrides a manual choice.

- A pasted pull request link, or a pull request the composer already resolved
  into an attachment, means `PR`. A pull request is certain, so it wins.
- An explicit build request means `Factory`. The pattern is narrow on purpose:
  "build me an app that tracks daily wins" is a Factory run; "build the
  project" and "make the tests pass" are not.
- Everything else is `Agent`.

## The empty copy

The composer and the empty state follow the mode, because a mode is a different
invitation. The desktop start screen leads with the clone line. Other work
opens these modes. See [the design brief](ux/brief.md).

| Mode      | The composer asks for                                        | The empty state names the path               |
| --------- | ------------------------------------------------------------ | -------------------------------------------- |
| `Agent`   | "Ask the agent something"                                    | Message → Answer                             |
| `Factory` | "What should the Factory build?"                             | Say it → Plan → Build → Check → Pull request |
| `PR`      | "Paste a pull request URL, or describe what it must satisfy" | PR → Team → Approve → Run                    |

The empty state says what a message will start before the user types one, so
"Build Something New" and "Work on a PR" are the same act of typing.

## What happens to the message

In `Agent` mode the message goes to the agent, as it always has.

In `Factory` mode the app hands the message to the Factory plugin's intake as
the **Factory Goal** of a new run in the current project. The Factory Goal is the
product sentence, one per Factory, and it is what the plugin seeds the brief's
Outcome from. The plugin prepares the run in the background, the app waits for
it, and then opens the Factory planning panel for that workspace. The planner's
conversation is the conversation the user is in.

In `PR` mode the same thing happens against a pull request. A pasted link or a
pull request attached from the composer's picker gives the pull request, the
project gives the workspace, and the plugin prepares the pull request's own
worktree.

The Factory Goal is not the brief, the plan, the team, or a station's goal, and
none of those is written back into it. It stays the sentence the user typed.

A run that cannot be prepared says so. It never falls back to the agent, and it
never leaves a half-started run behind. The plugin owns what happens after the
message is handed over: a provider that is not ready, not signed in, or out of
quota is named before the run starts, and a provider that fails mid-run is
replaced without stopping the run. That contract is
[throughput](KalFactory-plugins/docs/throughput.md).

## The proposal

When the planner finishes, the proposal opens by itself. The user does not hunt
for a review button: the brief is ready, so the shaped team is on screen with
its prompt stacks, and the actions are **Start with this team** and **Start as
proposed**, with **Edit** on each station. Both start the run. After the run
starts, the Agent Squad panel carries it to completion.

The proposal surface is
[the proposal surface](KalFactory-plugins/docs/proposal-surface.md).

## What did not change

The planning panel, the proposal surface and the Agent Squad panel keep their
design.

The openKals WebSocket protocol is unchanged.

## Where the code lives

| Concern                           | Path                                                         |
| --------------------------------- | ------------------------------------------------------------ |
| The modes and the detection       | `packages/app/src/plugins/run-mode/run-mode.ts:11`           |
| The per-chat choice               | `packages/app/src/plugins/run-mode/run-mode-store.ts`        |
| The pill                          | `packages/app/src/plugins/run-mode/run-mode-control.tsx:16`  |
| Routing a message into a run      | `packages/app/src/plugins/run-mode/factory-run-launch.ts`    |
| The composer wiring               | `packages/app/src/composer/index.tsx`                        |
| The empty state for each mode     | `packages/app/src/plugins/run-mode/run-mode-empty-state.tsx` |
| The start chat                    | `packages/app/src/screens/new-workspace-screen.tsx`          |
| A new chat in a workspace         | `packages/app/src/composer/draft/workspace-tab.tsx`          |
| The routes that pick a mode       | `packages/app/src/plugins/run-mode/run-mode-route.ts`        |
| The entries that open them        | `packages/app/src/plugins/run-mode/use-run-mode-chat.ts`     |
| The segmented control it reuses   | `packages/app/src/components/ui/segmented-control.tsx:47`    |
| The intake that receives the goal | `KalFactory-plugins/src/intake/service.server.ts`            |
| The proposal that opens by itself | `KalFactory-plugins/src/intake/panel.client.tsx`             |
| The proposal surface              | `KalFactory-plugins/docs/proposal-surface.md`                |
| The team the run carries          | `KalFactory-plugins/docs/dynamic-team.md`                    |
| Why the run does not stall        | `KalFactory-plugins/docs/throughput.md`                      |
