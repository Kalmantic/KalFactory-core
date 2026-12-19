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

## Local studio

The start screen is one prompt: describe an app, paste a URL to clone, or drop a screenshot.

A generated app is Next.js, Tailwind, and a shadcn-style button. It lives in `~/KalFactory/apps/<name>` with a git commit per version. The preview is the running dev server. Each prompt makes a version with a thumbnail. Revert and Compare are on the version list. The app keeps serving after the window closes. The desktop menu bar lists running apps with Open and Copy URL. Keep running after login restarts them.

Antigravity is the default model. An OpenAI-compatible address is the other path. There is no Claude dependency.

A pasted URL starts the clone. A public page goes to three design picks. A block or a sign-in pauses on that one step, with the site in the window. The team stays behind the screen. Show activity reveals the terminal. More holds sources and the other ways to start.

If Node, Antigravity, or a model address is missing, the screen asks for that one thing.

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

The product is a local studio he can leave running. A prompt becomes a live preview, the next prompt makes a version, and the app stays up after the window closes. Cloning is one way in. The Mac app is built on his Mac with `./mac-setup.sh --dmg`. GitHub Actions is not used for that pack.

## Goals

- The start screen is one prompt, with a live preview beside the versions.
- Generated apps stay in `~/KalFactory/apps` and keep serving after the window closes.
- First run asks for one missing piece: Node, Antigravity, or a model address.
- A URL clone pauses on one step and offers three design picks.

## Non-goals

- A GitHub Actions build of the Mac app.
- Notarization.
- Fetching Notion, Gmail, Drive, Granola, Jira, or Sentry.
- Publishing brand assets from the cloned site.

## QA

Verified here, on Linux:

- `packages/desktop/src/clone/run.test.ts`: a captcha pauses the line, a public page reaches three design picks, and approving a change builds a local project that passes the check.
- i18n keys match across locales.
- The web start screen at `/new` was walked at 1280×800 in light and dark: the first-run model gap, the prompt, a generated app, two iterations, one revert, compare, the phone preview, and a clone of a local public page. After the window closed, the generated app still answered on its localhost URL.

Needs his Mac:

- The first open of the unsigned app, the menu bar item, and Gatekeeper.
- Antigravity sign-in, or an OpenAI-compatible model address.
- Run `./mac-setup.sh --dmg` and open the DMG.
