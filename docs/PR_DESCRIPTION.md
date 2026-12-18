## Run it on your Mac

On an Apple Silicon Mac, from this checkout:

```sh
./mac-setup.sh --dmg
```

The same command is `npm run mac:dmg`. It installs Homebrew and Node 22 only when they are missing, builds the unsigned arm64 app, and prints the DMG path. Full Xcode is not required. GitHub Actions is not used.

The file is `packages/desktop/release/github/KalFactory-R-Edition-mac-arm64.dmg`. The app is **KalFactory R Edition**.

1. Open the disk image and drag **KalFactory R Edition** to **Applications**.
2. The app is unsigned. If macOS says it cannot be opened, right-click **KalFactory R Edition**, choose **Open**, then **Open**. Or run `xattr -dr com.apple.quarantine "/Applications/KalFactory R Edition.app"`.

Compare view, to open the pull request: https://github.com/Kalmantic/KalFactory-core/compare/main...cursor/daily-agy-setup-3698?expand=1

### Sibling repositories

This command does not clone KalFactory-plugins or KalFactory-inspector.

They are not git submodules (there is no `.gitmodules`) and they are not npm workspaces. The unsigned config, `packages/desktop/electron-builder.mac-easy.yml`, bundles the Linear plugin that already lives in this repo. It does not list Factory or Inspector under `extraResources`.

At run time a packaged app looks for those plugins under `Resources/plugins`. When the folders are missing, seeding is a no-op and the app still starts. The clone line, agent chat, voice, and terminal tasks do not need them.

Source Factory mode (`npm run dev:desktop`) and the signed pack (`scripts/release-candidate.sh`) still expect the sibling checkouts. That signed pack is a different command.

### Why this pack

The signed desktop release needs an Apple certificate and those sibling checkouts, and it fails closed without them. This command uses the same Electron app and electron-builder, with signing turned off and only the resources this repo can stage. It builds arm64 only.

## Clone factory

The desktop start screen is the clone line. Paste or say a URL.

1. A local git project is created. The README says the folder stays on the machine.
2. A browser window opens. A captcha, email check, second factor, or single sign-on pauses the line and keeps the session. Continue resumes in that same window.
3. Key pages are stored signed out and signed in.
4. The Designer proposes one change. Approve it, or rewrite the sentence.
5. Frontend and backend files are written. Logos, colors, and remote images are not copied.
6. The clone is served locally. The check looks for the headings and the change, records a visual delta, and repairs twice. Then it passes, or it pauses and files a Linear issue when a Linear team is connected.
7. The original and the clone sit side by side.

One line on the screen: the clone stays on this machine and brand assets are not published.

The team is generated per site and shown as editable prompts: Jason Cohen (PM), Julie Zhuo (Designer), Frontend, Backend. Files land in the project as `SPEC.md` and `team/*.md`.

On a browser that is not the desktop app, the same screen walks those stages so the line is visible. The desktop app is what opens the site and writes the project.

## Ethos and cuts

You say what you want shipped. The factory plans it, builds it, and checks it. You approve at the checkpoints. The brief is [docs/ux/brief.md](docs/ux/brief.md).

Cut or hidden on this screen:

- Agent, Factory, and pull-request invitations sit behind Other work.
- No new shortcut row.
- Terminal work is not a separate mode. Spoken words on a Factory or pull-request composer stay the goal. An ordinary agent chat still turns a spoken terminal task into `/go` and waits for Enter.
- Pair, schedules, settings, and the file explorer stay in the app and off this screen.
- Notion, Gmail, Drive, Granola, Jira, and Sentry are named and are not fetched.

## Intake

Connect your sources sits on the start screen and can be skipped. Config is `$OPENKALS_HOME/intake/sources.json`. Tokens use desktop safe storage (the login Keychain on a Mac), or `intake/secrets.json` mode `0600` when that storage is unavailable.

| Source | On his Mac                                                           |
| ------ | -------------------------------------------------------------------- |
| Folder | Path to a folder of markdown. The first heading is the title.        |
| Logs   | Path to a directory of `.log` files. An error line makes one item.   |
| GitHub | `owner/repo`. A token if he has one, otherwise `gh issue list`.      |
| Linear | Team id or key, plus the API key. Bugs from the clone check go here. |

Accept sends the item into Other work as a Factory goal. Reject drops it. A result URL can be written back to GitHub, the markdown file, or a Linear comment.

## Providers and voice

Antigravity (`agy`) is the first ready provider, then an OpenAI-compatible endpoint (`open-models`) when `OPENAI_BASE_URL` is set. No Anthropic key is required. `npm run setup` writes the dev home without installing a provider.

Hold to talk on the URL field uses one speech recognition. If the microphone is denied, the screen says to allow it and hold again.

## Linked issue

None.

## Type of change

- [x] Enhancement

## Reasoning

The product is the factory loop, and the first loop he can watch is a local clone of a site. The Mac app is built on his Mac with `./mac-setup.sh --dmg`. GitHub Actions is not used for that pack.

## Goals

- The start screen is the clone line, with one design change and a side-by-side at the end.
- The four prompts are generated, visible, and editable.
- Intake has working folder, log, GitHub, and Linear adapters, and names the later sources.
- The design brief states the ethos, the jobs, and the cuts.

## Non-goals

- A GitHub Actions build of the Mac app.
- Notarization.
- Fetching Notion, Gmail, Drive, Granola, Jira, or Sentry.
- Publishing brand assets from the cloned site.

## QA

Verified here, on Linux:

- `packages/desktop/src/clone/run.test.ts`: a captcha pauses the line, Continue after sign-in reaches the design checkpoint, and approving the change builds a local project that passes `/health` plus the heading and design-change checks.
- Dictation keeps a spoken terminal task as the goal when the composer is on the factory line.
- i18n keys match across locales.
- `bash mac-setup.sh --check` prints the local DMG plan. There is no Mac app GitHub Actions workflow.
- The web app at `/new` was walked on this machine: the URL field, the sign-in pause, the one design change with the four prompts, and the original-versus-clone pair. The desktop app is what opens a real site and writes the project.

Needs his Mac:

- The first open of the unsigned app, the microphone prompt, and Gatekeeper.
- A real site in the desktop browser window, including a human pause.
- Run `./mac-setup.sh --dmg` and open the DMG.
