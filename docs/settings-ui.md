# Settings UI

Handoff for one settings pass: restack pages, rename dark theme ids, use the distribution name, and use simple words and simple icons.

Read [design.md](design.md) for tokens, sentence case, and primitives. Read [i18n.md](i18n.md) before changing locale files. Read [glossary.md](glossary.md) for Steer, Side panel, Host, Daemon. Do not invent synonyms for those.

## Product name

Settings use the resolved product name from [Distribution](distribution.md): **open-Factory** in official builds and **openKals** in self-hosted builds. Do not hard-code either name in shared settings copy.

Leave these alone:

- CLI command `openkals`
- Protocol `openkals://`
- Home `~/.openkals`
- Env `OPENKALS_*`
- Code identifiers, package names, RPC names

Use the resolved product name when the sentence needs the product. Otherwise drop the name.

Quiet Factory — Lemon is the default theme family. The stored `auto` choice remains **System**, follows the operating-system light/dark setting, and is the fallback for a fresh or invalid preference. Light and Dark are explicit modes. Keep valid saved alternatives during upgrades.

Keep the displayed app preference aligned with durable storage. Wait for initial settings repair or migration before a user write; serialize later writes and reset, and publish a choice only after storage accepts it. A rejected write leaves the saved choice visible.

The Appearance Theme picker shows Saving while its write is pending and blocks duplicate selections. A rejected choice keeps the saved theme selected and leaves a dismissible inline error while Appearance stays open. Choosing again is a new intent; do not replay an old failed choice after another theme change. A keyboard theme change retires the old picker error.

## Rules

- Sentence case. Short labels. One-line hints.
- One obvious Lucide outline icon per nav item. No clever metaphors. No shared icon for two items.
- Keep **Light**, **Dark**, and **System** as both ids (`light`, `dark`, `auto`) and labels.
- Restack settings cards. Do not restack the whole app chrome.
- Do not rewrite welcome, crash, quitting, onboarding, relay, or timeline copy in this pass unless that string still says `openKal` **and** lives on a settings screen (including About, Notifications, host Overview, Plugins, Names).

## Out of scope

- Syntax highlight theme ids (Catppuccin and the rest stay).
- Non-settings surfaces listed above.
- Rewriting [design.md](design.md) character copy.
- Restarting the daemon on port 6767.
- Full test suite. Targeted vitest + lint + typecheck + format only.

## Restack

Keep the current settings pages and behavior. With a connected host, show its picker and Set up group first, then Account and Integrations where supported, followed by app preferences and the remaining host pages. Support stays last. Search shows all matching destinations without the priority grouping; without a host, keep the app preferences and host connection recovery available.

### Appearance

| Card  | Rows                                                                                                                                                                         |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Theme | One dropdown. Separator after System. Order: Light, Dark, System, then Neutral, Midnight, Warm, Slate, Black. The stored default is System, so Light and Dark follow the OS. |
| Chat  | Always expand reasoning. Tool calls. Chat outline (web/desktop only).                                                                                                        |
| Fonts | App font (web/desktop). Size.                                                                                                                                                |
| Code  | Code font. Code size. Code colors. Live preview under this card.                                                                                                             |

Drop the **Detail level** card title. Drop putting reasoning/tool-calls on General.

Move `settings.general.autoExpandReasoning` and `settings.general.toolCallDetail` i18n keys under `settings.appearance`.

### General

| Card         | Rows                                                                              |
| ------------ | --------------------------------------------------------------------------------- |
| App          | Enter key. Language.                                                              |
| Links        | Open links (desktop). Open files in the Side panel (desktop splits).              |
| Terminal     | Terminal history. (Leave on General. Do not move to host Terminals in this pass.) |
| Browser data | Cookies and site data. (Desktop, existing gate.)                                  |

### Help

Rename the **Diagnostics** page title and nav label to **Help**. Keep the existing rows. Route id stays `diagnostics`.

### Host pages

Do not merge host pages. Keep **Overview**, **Projects**, and **Usage** ungrouped. Put the setup destinations first in one **Set up** group: **Pair a device**, **Providers**, **Plugins**, then **Profiler**. Keep **Defaults** after setup: **Agents**, **Factory**, **Skills**, **Terminals**, **Workspaces**, then **Names**. Leave **Connections** under **Access**, followed by **People** ([multiplayer](multiplayer.md)). The Metadata page title is **Names**.

Profiler shows the local AIDA report pages: Your style, Stats, Fun facts, Holding it back, Why agents fail, What works, Repo readiness, Coding practices, and Owning it. All projects is the default. One repository scores readiness for a single folder. Transcript snippets stay out of the page. The packaged app ships this plugin at `plugins/profiler` and points the host config at that directory on launch. A user machine does not need a local ProfilerPlugin checkout.

Embedded reports follow App appearance for neutral surfaces, font families and size; report data colors stay with AIDA. Appearance replaces the embedded report's duplicate theme picker. The app-only presentation adapter keeps the frame sandboxed with scripts disabled; standalone reports remain unchanged. Native font registration does not reach the WebView: translate the System alias to the shared CSS system stack, and retain custom families ahead of generic CSS fallbacks. Changing App appearance refreshes the embedded document and may reset its local page selection, not its report data.

### Agent role prompts

Agents keeps tools, the shared system prompt, skills, and provider profiles. Role prompts edits the selected host's Factory role library between skills and provider profiles. Factory owns persistence and station binding; the host settings form owns draft state. A disconnected host never falls through to another host.

Custom profiles select a supported station type explicitly. Their group, tags, and icon organize the library without adding workers or granting permissions. Suggest icon chooses an editable Lucide icon locally; it does not call an image-generation provider. Saving a custom profile leaves it inactive unless selected as that station type's default. Reset restores built-in guidance without changing an active custom profile. Conflicting saves retain the draft and require reload.

Role guidance contains working preferences, not Factory's output contract. [Agent Factory](factory-floor.md#configured-role-guidance) owns when guidance is captured and how saved runs retain it.

### Factory prompts

Factory prompts sits on the Factory page and edits three run-level guidance slots on the selected host: **Brief** (how the planner gathers requirements), **Verification** (what the Checker judges after it inspects the product), and **Handoff** (how the documentation and handoff stations write). Each shows its default on request, resets to it, and has a length cap. The plugin stores them in `$OPENKALS_HOME/plugins/software-factory/run-prompts.json`, revisioned like role prompts; a missing or damaged file falls back to the defaults at run time.

Only the guidance is editable. The Brief headings, `**Persona** — job — help` rows, Delivery plan parts and `— owner:` suffix, the Checker's phase rules and host request contract, and every receipt format stay fixed in code because the projections and the runtime parse them. That is why a save needs only a length check. The reasoning sits in the plugin's `src/run-prompts/defaults.shared.ts`. Saved text applies to new planner and station turns; it is not frozen into a run.

Role prompts uses the form kit's opt-in soft appearance: 8px corners, neutral hairlines, and a visible passive-neutral focus ring. Selected roles use Panel with a selected accessibility state. The editor alone has restrained elevation; other settings controls keep their default geometry. Keep the same desktop/compact size tiers and editing behavior.

## Theme ids

Rename stored theme ids and Unistyles names together. Keep `light`, `dark`, `auto`.

| Old id      | New id     | Label    | Old Unistyles   | New Unistyles  |
| ----------- | ---------- | -------- | --------------- | -------------- |
| `light`     | `light`    | Light    | `light`         | `light`        |
| `dark`      | `dark`     | Dark     | `dark`          | `dark`         |
| `auto`      | `auto`     | System   | —               | —              |
| `zinc`      | `neutral`  | Neutral  | `darkZinc`      | `darkNeutral`  |
| `midnight`  | `midnight` | Midnight | `darkMidnight`  | `darkMidnight` |
| `claude`    | `warm`     | Warm     | `darkClaude`    | `darkWarm`     |
| `ghostty`   | `slate`    | Slate    | `darkGhostty`   | `darkSlate`    |
| `pureBlack` | `black`    | Black    | `darkPureBlack` | `darkBlack`    |

Rename the matching color/theme consts in `packages/app/src/styles/theme.ts` (`zincDarkColors` → `neutralDarkColors`, and so on).

On load, map old ids before membership checks. Unknown values keep the default theme. Rewrite storage so old ids do not linger.

```ts
const THEME_ID_ALIASES: Record<string, ThemePreference> = {
  zinc: "neutral",
  claude: "warm",
  ghostty: "slate",
  pureBlack: "black",
};
```

`pickEnumAppSettings` in `packages/app/src/hooks/use-settings/storage.ts` currently drops unknown ids. Resolve aliases first.

Update:

- `THEME_OPTIONS` and i18n `settings.appearance.theme.options.*`
- `packages/app/src/styles/theme.test.ts`
- `packages/app/e2e/browser/appearance-theme-picker.spec.ts` (alias coverage belongs in storage tests; the picker spec writes `black`)
- Any comment that says Pure black / Claude / Ghostty / Zinc as a user-facing name

Keyboard theme cycling (`getNextThemePreference`) keeps the same order: light → dark → auto → neutral → midnight → warm → slate → black → light.

## App nav

| Id (keep)       | Label         | Icon                |
| --------------- | ------------- | ------------------- |
| `general`       | General       | `SlidersHorizontal` |
| `appearance`    | Appearance    | `Sun`               |
| `editor`        | Editor        | `Code`              |
| `shortcuts`     | Shortcuts     | `Keyboard`          |
| `account`       | Account       | `User`              |
| `integrations`  | Integrations  | `Link`              |
| `notifications` | Notifications | `Bell`              |
| `permissions`   | Permissions   | `Lock`              |
| `diagnostics`   | Help          | `CircleHelp`        |
| `about`         | About         | `Info`              |

Account and Integrations precede app preferences on Electron. Other platform gates stay unchanged. Desktop and Support retain their destinations; Support is last in the full navigation. Icons live in `packages/app/src/screens/settings/nav/nav-items.ts`.

## Host nav

| Id (keep)     | Label         | Icon                |
| ------------- | ------------- | ------------------- |
| `host`        | Overview      | `Monitor`           |
| `projects`    | Projects      | `Folder`            |
| `usage`       | Usage         | `ChartNoAxesColumn` |
| `pair-device` | Pair a device | `Smartphone`        |
| `providers`   | Providers     | `Key`               |
| `plugins`     | Plugins       | `Puzzle`            |
| `profiler`    | Profiler      | `Activity`          |
| `agents`      | Agents        | `Bot`               |
| `factory`     | Factory       | `Factory`           |
| `skills`      | Skills        | `BookOpen`          |
| `terminals`   | Terminals     | `SquareTerminal`    |
| `workspaces`  | Workspaces    | `AppWindow`         |
| `metadata`    | Names         | `Type`              |
| `connections` | Connections   | `Wifi`              |
| `people`      | People        | `Users`             |

Host groups:

| Group    | Rows                                                  |
| -------- | ----------------------------------------------------- |
| Set up   | Pair a device, Providers, Plugins, Profiler           |
| Defaults | Agents, Factory, Skills, Terminals, Workspaces, Names |
| Access   | Connections, People                                   |

`FolderGit2` must not be used for both Projects and Workspaces.

### Skills

Skills is the host's library of `SKILL.md` folders for Factory work. The daemon owns it (`skills.library.*` RPCs, gated on `server_info.features.skillLibrary`) so agents outside the Factory can use it later. **Imported** lists the library with search and a per-skill switch; **Built-in** lists the skills bundled with the app read-only, because the Agents page chooses which of those agents get. There is no Recommended tab until a vetted set exists.

**Add** imports from a git repository (https or ssh, optional branch or tag and folder; a GitHub `/tree/<ref>/<path>` link fills both), an https URL to a `SKILL.md` or a zip, or an absolute folder on the host. The daemon fetches into `.staging`, copies the files, and returns a preview with the name, description, source and file list; nothing installs until the user confirms. Remove and replace move the folder to `skills/.trash/`; there is no hard delete. Update from source runs the same preview against the recorded source.

Imported skills are untrusted input. The import never runs anything from the skill: git runs with hooks disabled and only https and ssh transports, zips are read in-process, and copied files lose their execute bit. It refuses `..` and absolute paths, symlinks that leave the folder, symlinked folders, special files, a missing top-level `SKILL.md`, and anything past the caps in `packages/server/src/server/skill-library/limits.ts`.

Plugins are trusted local extensions installed from a directory on the host. The Plugins page remains the management destination; settings does not provide a plugin catalog.

### Integrations

GitHub is the first card: copy `gh auth login`. Auto PR needs that sign-in before it can fetch pull requests. The CLI card stays second.

Host Providers lists ready providers in popularity order: Claude, Codex, Copilot, OpenCode, Pi, then ACP. Do not hide a ready provider. Manual pin is later.

## Copy

English in `packages/app/src/i18n/resources/en.ts`, then the other locales. Keep keys grouped by surface.

### Appearance

| Now                     | Label                   | Hint                                           |
| ----------------------- | ----------------------- | ---------------------------------------------- |
| Detail level            | Chat                    | —                                              |
| Always expand reasoning | Always expand reasoning | Show thinking blocks open.                     |
| Tool call display       | Tool calls              | How tool calls show in chat.                   |
| Summary / Full detail   | Summary / Expanded      | Option values stay `overview` / `detailed`.    |
| Chat outline            | Chat outline            | Jump between prompts.                          |
| Interface font          | App font                | Empty uses the system font.                    |
| Base size               | Size                    | —                                              |
| Code font               | Code font               | Used in code, diffs, and the terminal.         |
| Code size               | Code size               | —                                              |
| Highlight theme         | Code colors             | Colors for code. Independent of the app theme. |

### General

| Now                                    | Label                           | Hint / options                                                                                                                                  |
| -------------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Default send                           | Enter key                       | Options stay Interrupt / Steer / Queue. Hints: “Enter stops the agent.” / “Enter steers the running turn.” / “Enter waits until the turn ends.” |
| Language                               | Language                        | App language                                                                                                                                    |
| Service URLs                           | Open links                      | Where to open URLs from running scripts.                                                                                                        |
| Ask / In openKal / External browser    | Ask / In open-Factory / Browser | Option values stay `ask` / `in-app` / `external`.                                                                                               |
| Terminal scrollback                    | Terminal history                | Lines kept in the terminal.                                                                                                                     |
| Open supporting tabs in the Side panel | Open files in the Side panel    | Files, pull requests, and setup open beside your work.                                                                                          |
| Cookies and site data                  | Cookies and site data           | Browser tabs share sign-ins across open-Factory.                                                                                                |
| Filter settings                        | Search settings                 | Nav filter placeholder.                                                                                                                         |

### Settings strings that still say openKal

| Now                                                                            | Change to                                                                     |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| This updates openKal on this computer                                          | This updates open-Factory on this computer                                    |
| Enable openKal tools                                                           | Enable open-Factory tools                                                     |
| Inject openKal tools                                                           | Enable open-Factory tools                                                     |
| Update openKal skills?                                                         | Update open-Factory skills?                                                   |
| Uninstall openKal skills?                                                      | Uninstall open-Factory skills?                                                |
| Removes all openKal orchestration skills…                                      | Removes open-Factory skills from ~/.agents, ~/.claude, ~/.codex on this host. |
| Choose the model openKal uses for…                                             | Model for titles, branch names, commit messages, and pull request drafts.     |
| openKal picks a fast available model                                           | Picks a fast available model                                                  |
| Choose the model openKal uses                                                  | Choose the model                                                              |
| If it is unavailable, openKal falls back…                                      | If it is unavailable, another model is used.                                  |
| openKal handed the notification…                                               | open-Factory sent the notification.                                           |
| This daemon is managed by openKal Desktop. Update openKal Desktop on the host. | This daemon is managed by open-Factory. Update the app on this computer.      |
| openKal reconnects automatically…                                              | open-Factory reconnects automatically.                                        |
| Metadata generation                                                            | Names                                                                         |
| Orchestration skills                                                           | Skills                                                                        |
| Orchestration                                                                  | Tools                                                                         |
| Teach your agents to orchestrate through the CLI                               | Teach agents to use the open-Factory CLI.                                     |
| Use legacy terminal renderer                                                   | Old terminal                                                                  |
| Use the previous WebView terminal after reopening a terminal                   | Use the previous terminal after you reopen one.                               |

Grep `packages/app/src/i18n/resources/en.ts` for `openKal` after the pass. Any hit under `settings.` is a miss. Hits under welcome / crash / quitting stay.

## Files

Start here:

- `packages/app/src/screens/settings/nav/nav-items.ts`
- `packages/app/src/screens/settings/appearance/appearance-section.tsx`
- `packages/app/src/screens/settings-screen.tsx` (General, Help)
- `packages/app/src/styles/theme.ts`
- `packages/app/src/hooks/use-settings/storage.ts`
- `packages/app/src/i18n/resources/en.ts` and the other locale files
- Host settings screens that render the renamed titles (Overview tools, Names, Plugins)

## Verify

```bash
npx vitest run packages/app/src/styles/theme.test.ts packages/app/src/hooks/use-settings/storage.test.ts packages/app/src/screens/settings/nav/nav-items.test.ts packages/app/src/i18n/resources.test.ts packages/app/src/screens/settings/appearance/apply-appearance.test.ts --bail=1
npm run lint -- packages/app/src/screens/settings packages/app/src/styles/theme.ts packages/app/src/hooks/use-settings packages/app/src/i18n
npm run typecheck --workspace=@openkals/app
npm run format
```

Update tests that assert old labels (`Pure black`, `Zinc`, `Default send`, `Diagnostics`, `Enable openKal tools`). Do not run the full suite.
