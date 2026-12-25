# UX shortcuts

These are in the app now.

| Shortcut                                  | What it does                                                                                    |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Ctrl/Cmd+K                                | Command palette (already there).                                                                |
| Ctrl/Cmd+D, then Enter                    | Push to talk. Enter transcribes. A terminal phrase stays as `/go` until you confirm.            |
| `/run <task>`, `/sh <task>`               | Preview the command for a phrase.                                                               |
| `/go <command>`, or Enter on that preview | Run it in a new terminal tab and stream the output.                                             |
| `/again`, `/rerun`                        | Preview the last terminal task again.                                                           |
| `/explain [error]`                        | Draft an "explain this error" prompt. Enter sends it to the agent.                              |
| Alt+Y / Alt+N                             | Approve or reject the pending permission. Y and N do the same when you are not typing.          |
| Composer status                           | Provider and model on the provider control. A `~$` cost is appended when a turn price is known. |
| New chat                                  | Antigravity when it is ready, otherwise Open models, otherwise the previous picker.             |
| New browser tab                           | Blank page. Browser tools are on unless you turn them off.                                      |

Voice macros for the preview: `status`, `diff`, `test`, `tests`, `install`, `branch`, `log`.

## Backlog

Highest priority first. None of these are implemented.

1. Hold-to-talk. The shortcut system only sees keydown, so Ctrl/Cmd+D is still a toggle and Enter ends the recording.
2. Speak the risky-command confirmation out loud through the local TTS voice, not only as composer text.
3. Resume a terminal task in the same PTY instead of opening a new tab, and scroll that tab's history from `/again`.
4. Project auto-detection that opens the git root of the focused terminal, not only the root `npm run setup` prints.
5. A cost figure for Antigravity and Open models. The status line already has a slot; those catalogs do not report a price.
6. Slash commands that expand your own voice macros from config, not only the built-in six.
7. One-key approve inside the terminal itself, matching Antigravity's Ctrl+K tool approval, for commands the `agy` print adapter currently skips.
8. Browser use that starts from the workspace's dev server URL when a script is already listening, instead of a blank tab.
9. A provider picker inside `openkals onboard`, not only `npm run setup -- --base-url`.
10. Windows shell selection. Confirmed commands run with `bash -lc`.
