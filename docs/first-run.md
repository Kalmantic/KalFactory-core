# First run

The Mac app is built on an Apple Silicon Mac with `./mac-setup.sh --dmg`.
That command is the first section of the
[README](../README.md#run-it-on-your-mac). This page is the source checkout
after that.

The desktop app checks for a signed-in agent on first launch. If none is ready, it installs Antigravity and opens the sign-in page beside the status card. The Ask screen then says which agent it will use.

`npm run setup` is the path from a fresh checkout to a config that can start a
session. It does not install Antigravity for you and it does not require an
Anthropic key.

```sh
npm run setup -- --check
npm run setup
npm run setup -- --install
npm run setup -- --base-url http://127.0.0.1:11434/v1 --model llama3.1
```

`--check` only prints what is missing. The plain command writes
`.dev/openkals-home/config.json` (or `$OPENKALS_HOME`). `--install` also runs
`npm ci`, `npm run build:server`, and `npm run build:app-deps`.

Then:

```sh
npm run dev
npm run dev:app
```

## What a clean machine hit

These showed up by following the README on a machine with Node 22.24.0, no
`agy` binary, and no `claude` binary.

| Issue                                                                                                                                                          | What changed                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Install was a seven-step dance across Core and Plugins, with no check that Node matched `.tool-versions`.                                                      | `npm run setup` checks Node `>=22.20.0`, and `package.json` `engines` says the same thing.                                              |
| A new chat preferred Claude whenever that CLI was signed in.                                                                                                   | A ready Antigravity model is chosen first, then Open models, then the older price and popularity order. A model you picked still wins.  |
| `openkals onboard` defaulted voice to off, and a non-interactive shell forced it off. The next-step links pointed at `openkals.sh` and a different GitHub org. | Local voice is the default. `--voice disable` turns it off. The next steps name Antigravity and this doc.                               |
| Browser tools were off until a settings toggle, and a new browser tab opened the marketing site.                                                               | Browser tools default on. A new tab is `about:blank`.                                                                                   |
| Open models meant hand-writing a Claude or Codex profile.                                                                                                      | The `open-models` provider talks to any OpenAI-compatible `/v1` URL. It stays off until you pass `--base-url` or set `OPENAI_BASE_URL`. |
| Speech went straight to the agent. Antigravity's print adapter also passes `--dangerously-skip-permissions`, so the CLI will not ask.                          | A spoken terminal phrase becomes a `/go` preview. Enter runs it in a terminal tab. Risky commands say so and still wait.                |
| Factory mode needs the sibling `KalFactory-plugins` checkout, and the directory name is fixed.                                                                 | Setup says when that directory is missing. Chat, voice, and terminal tasks do not need it.                                              |
| `npm run dev:desktop` needs Electron and a display.                                                                                                            | Setup prints the daemon plus `npm run dev:app` path.                                                                                    |

Install Antigravity with the upstream installer, then `agy login`:

```sh
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy login
```

## Provider setup

Antigravity is the default when `agy` is on `PATH` and signed in. Claude stays
in the provider list and is not consulted for startup, catalog refresh, or
voice.

Open models:

```sh
npm run setup -- --base-url http://127.0.0.1:11434/v1 --api-key ollama --model llama3.1
```

The same flags work for OpenRouter, vLLM, Together, and Groq. Use that
service's base URL and key. Ask mode previews terminal commands. Auto mode runs
commands that do not look destructive and still asks before `rm`, `sudo`,
`git push`, and similar.

## Use it by voice

1. Press Ctrl+D (Cmd+D on a Mac) to start the microphone. Press Enter to
   transcribe. The first time, KalFactory downloads the local speech model.
2. Say a task you already say in a terminal, such as "run the tests" or
   "status".
3. The composer shows `/go npm test` (or a warning plus `/go` when the command
   can change or delete things). It does not run yet.
4. Press Enter. A terminal tab opens and the output streams there.
5. `/again` previews the last command. `/explain` followed by the error text
   drafts a prompt you can send to the agent. `/run some task` previews a
   phrase you type instead of speak.

Saved names: `status`, `diff`, `test`, `tests`, `install`, `branch`, `log`.
Anything that already looks like `git`, `npm`, `ls`, and the other everyday
commands is used as itself.

Alt+Y approves a permission card and Alt+N rejects it, including while the
composer is focused. Y and N do the same when you are not typing.
