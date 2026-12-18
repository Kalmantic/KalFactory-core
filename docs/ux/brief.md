# Desktop start

You say what you want shipped. The factory plans it, builds it, and checks it. You approve at the checkpoints and get a pull request or a result. You supervise the line. You do not operate the tools by hand.

The desktop start screen is that loop for one flagship job: clone a site locally so you can learn it.

## Who

Rajan, on an Apple Silicon Mac, using KalFactory instead of a pile of terminal tabs. A first session and a Tuesday both start on the same screen.

## Success

He pastes or says a URL and watches six stages. He is asked only when a person is required: a captcha, an email code, a second factor, or the one design change. The clone stays on the machine. He can read and edit the four prompts. A bug found in the check can land in Linear when that source is connected.

## Principles

- One screen, one job. Other modes stay behind Other work.
- Show the next stage before it runs. The design change is a sentence he can edit.
- One filled button, and only when there is a checkpoint.
- Voice and typing land in the same field. Holding to talk asks for the microphone once.
- A source that is not connected is a quiet row, not a setup wizard that blocks the URL.

## The line

1. Setup creates a local git project. The README says the folder stays on the machine.
2. Sign-in opens a browser window. If the site asks for a captcha, email verification, a second factor, or single sign-on, the line pauses and keeps the session. He finishes in that window and presses Continue.
3. Capture stores key pages signed out and signed in.
4. The Designer proposes one change. He approves it, or rewrites the sentence.
5. Frontend and backend files are written from the spec. Logos, colors, and remote images are not copied.
6. Verify serves the clone, checks the headings and the change, and records a visual delta. It repairs twice. Then it passes, or it pauses and files a Linear issue when a Linear team is connected.
7. The screen shows the original and the clone side by side.

The team is written into `team/*.md` in the project: Jason Cohen (PM), Julie Zhuo (Designer), Frontend, Backend. The PM spec is `SPEC.md`. Prompts are visible and editable on the screen.

## Jobs that feed the line

| Job                             | Where it enters                                                |
| ------------------------------- | -------------------------------------------------------------- |
| Clone a site                    | The URL field                                                  |
| A spec, a bug, a request, a log | The intake queue, accepted into a factory goal                 |
| Anything else                   | Other work, which keeps Agent, Factory, and pull-request modes |

Spoken words on a Factory or pull-request composer stay the goal. They do not become a shell command. In an ordinary agent chat, a spoken terminal task still waits as `/go` until Enter.

## Intake

Each source is an adapter with `pull` and, when the source supports it, `linkResult`. Config is `$OPENKALS_HOME/intake/sources.json`. Tokens use the desktop safe storage, which on a Mac is the login Keychain. If that storage is unavailable, the token sits in `intake/secrets.json` mode `0600`. The queue is `intake/queue.json`.

| Source                                      | How he connects it                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| Folder                                      | A path of markdown files. A title is the first heading.                  |
| Logs                                        | A directory of `.log` files. A file with an error line becomes one item. |
| GitHub                                      | `owner/repo`. A token if he has one, otherwise `gh issue list`.          |
| Linear                                      | Team id or team key, plus the API key. Verification bugs are filed here. |
| Notion, Gmail, Drive, Granola, Jira, Sentry | Named on the connect step. They are not fetched.                         |

Connect your sources is on the start screen and can be skipped. Health is the row under that title: healthy, empty, or the error from that source. Accept puts the goal into Other work as a Factory run. Reject drops it. The result URL can be written back to a GitHub issue, a markdown file, or a Linear comment.

## What was cut from this screen

- The three mode invitations no longer lead. Agent, Factory, and pull request stay behind Other work.
- No extra shortcut row. The shortcuts that already exist stay in Settings.
- Terminal work is not a second mode here. A terminal job is a goal on the line, or `/go` inside an agent chat.
- Pair, schedules, settings, and the file explorer stay in the app and off this screen.
- The signed notarized pack is a different workflow. This screen does not add another installer.

## Critique

First open: the only decision is the URL, plus a line that the clone is local. Connect sources is below it and skippable. Hold to talk is next to the field; if the mic is denied, the sentence says to allow it and hold again.

A later day: sources that are already connected collapse to a health row. The queue shows only new items. The stages, the one change, and the side-by-side are the whole status. Other work is how he starts a factory goal that did not come from a URL.
