# AI CoWorkers

Current implementation priority, 16 November 2026.

AI CoWorker lets someone launch a reusable coworker from the Factory tab with a clear task, checklist, and expected documents. Configure coworkers in Settings. Use the existing named coworkers and make their instructions and work readable without requiring someone to edit Markdown.

The companion [HTML prototype](../design/ai-coworkers/index.html) demonstrates the proposed experience. Use the [release queue](../TODO.md#current-priority--ai-coworkers) for implementation progress and validation; the prototype simulates execution.

## Main journey

1. Open **Settings → Factory → AI CoWorkers**.
2. Select an existing coworker, reuse a sample, or create one.
3. Configure instructions, checklist, deliverables, reference files, and a save folder.
4. Open **Factory → Add tab → AI CoWorker** and select a coworker.
5. Describe the task, confirm the folder and model, and launch.
6. Follow the conversation and checklist. Open or download the resulting documents from the run.

## Coworker names

Keep the earlier names prominent. Show the role as secondary text so people can choose by name or responsibility.

| Coworker         | Role                |
| ---------------- | ------------------- |
| Dan Shipper      | PM                  |
| Boris Cherny     | Plan / trial        |
| Jason Cohen      | Discovery           |
| Teresa Torres    | Research            |
| Julie Zhuo       | Design              |
| Marty Cagan      | Plan review         |
| Peter Steinbergh | Architecture        |
| Michael Bolton   | Architecture review |
| Kent Beck        | Build               |
| Martin Fowler    | Integration         |
| Lisa Crispin     | Review              |

Reuse the existing role guidance as starting instructions. Let users edit the name and configuration. A separate reporting preset can use Dan Shipper with **Progress reporter** underneath; the prototype includes that example.

## Configuration in Settings

Keep configuration in Settings and execution in Factory.

| Field                         | Expected behavior                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Name                          | Required; displayed in the library, launch screen, and run.                                                            |
| What they help with           | A short description of the coworker’s purpose.                                                                         |
| Instructions                  | Formatted reading view and a simple editor. Markdown source is optional. Support headings, emphasis, lists, and links. |
| Checklist                     | Editable, ordered steps with a required or optional flag. Add, remove, and reorder steps.                              |
| Deliverables                  | Document title, filename, format, and required or optional flag. Start with Markdown, Word, and PDF.                   |
| Reference files and templates | Attach existing documents in their original formats. Identify templates separately from reference material.            |
| Save location                 | A configured folder on the selected host, shown clearly to the user.                                                   |
| More options                  | Optional model, group, tags, and icon; inherit workspace defaults where appropriate.                                   |

Support creating a coworker, duplicating one, and starting from a sample. Saving changes affects future launches. Keep unsaved edits when validation fails; show the error beside the relevant configuration. Before navigating away, allow saving, discarding, or continuing to edit.

## Launch from Factory

**Add tab → AI CoWorker** opens the coworker chooser. Each choice shows its name, role, purpose, checklist, expected files, reference material, and default folder.

Choosing a coworker names the tab after that coworker, with the role in its tooltip and run header. Each new tab starts with a chooser; it never silently reopens another tab’s run. Changing coworkers before launch keeps the task and added references.

The launch screen asks what the user wants done. It shows the inherited checklist and deliverables, allows additional references, and lets the user confirm the save folder and model. Reject an empty task or save location with a clear error.

Launching creates one coworker agent conversation owned by the selected project using the existing agent controls and permissions. New conversations run from their unique run folder so relative Inputs, Templates, Outputs and progress.json paths cannot collide with another run. The captured instructions identify the selected project as the source of working context. Older conversations keep their recorded directory, workspace and instructions; continuing a run does not relocate it. Missing project context remains explicit. Keep **Project plan** and **Project progress report** as optional shortcuts into this same launch flow.

## Conversation and progress

Keep the conversation and composer visible. Checklist and Files icon buttons expand or collapse secondary details; they start collapsed. Wide panes open details beside the conversation. Compact panes open a bounded section below it. Switching or hiding details preserves the conversation and its draft. Use labelled, keyboard-accessible icons with an expanded state.

Users can send direction, attach files, stop the run, and inspect the instructions captured at launch. Keep composer drafts when progress updates.

Show working, needs input, completed, failed, and stopped states with text and icons. A failed or stopped run retains its conversation, checklist progress, references, and any files already produced. [Shared quota recovery](agent-lifecycle.md#quota-recovery) keeps the captured launch model and records a replacement execution model separately. Before sending another message, confirm that the conversation uses that acknowledged model. An unexplained model change or missing acknowledgement retains the draft and files and withholds another send. Stop must cancel pending recovery even while the failed conversation is inactive; show stopped only after acknowledgement.

Checklist steps show their state and whether they are required. Completion requires every required step to be done and every required deliverable to exist. An agent saying “done” is insufficient. Show incomplete work and unavailable files explicitly.

## Pair coworkers

Use **Pair** in a run header or the tab menu. Choose an open coworker or agent in the same project, or **A new coworker** to choose a role before starting the partner. A new partner joins the pair when its conversation exists.

Pair retains the named run tabs, individual models, instructions, checklists and files. Desktop shows both runs beside each other; compact layouts switch through the paired strip. Coworker Pair options start folded and can expand without hiding the conversation. The selected send destination remains visible when options fold. The existing [Pair behavior](pair-split.md) owns message/session sharing, composer targets, limits and queued delivery to busy partners. Closing or archiving a partner ends that pair.

## Files and documents

Store inputs and generated work under the configured host folder. Give every launch a unique run folder with **Inputs**, **Templates**, and **Outputs**. Preserve original uploads and avoid overwriting work from another run.

Accept reference uploads in their original formats. If a format cannot be read or previewed, keep the original available and explain the limitation. Do not imply that an unreadable file informed the result.

Show generated files as document rows with title, filename, format, and location. Offer **Open**, **Download**, and **Copy link**. Links resolve through the connected app and host, including from another device. They identify the run and document, open a document view without another conversation composer, and read through the run’s verified file boundary. A host filesystem path is not a shareable URL.

Render Markdown as a readable document. Preview PDF and Word where supported; otherwise offer the original file for download. Generated files must match their selected format. Report missing or failed outputs with a retry or recovery action.

## Persistence

Save coworker configurations on the selected host. A run captures the instructions, checklist, deliverables, task, model, references, and save location used at launch. Later configuration edits do not change that run.

Configuration, run history, file references, and progress must survive restarting the app and host. Reopening a run restores its recorded state. If evidence or a document is unavailable, show that state instead of inventing completion.

## Visual design

Follow the existing Factory design: Paper and Ink surfaces, Lemon for the primary action, system font, quiet dividers, and familiar controls. Show readable content by default. Keep optional configuration collapsed.

Support light and dark themes, keyboard navigation, visible focus, and compact touch layouts. Long coworker names, filenames, and folder paths must fit without horizontal page scrolling.

## First version

Prioritize configuring a coworker, launching a single run, following its checklist, and retrieving usable documents. Reuse existing role samples and agent infrastructure.

Scheduling, automatic handoffs between coworkers, coworker teams, a public marketplace, and collaborative configuration editing can follow later.

## Acceptance checks

1. Save and reopen a named coworker with formatted instructions, an ordered checklist, and configured deliverables.
2. Upload both a reference document and a template; retain their original files after restart.
3. Launch from Factory with a specific task and confirm the run uses a snapshot of the saved configuration.
4. Send direction while progress updates without losing the composer draft.
5. Complete a run and open or download its required files from the configured folder.
6. Fail or stop a run and retain completed work, partial files, and the explanation.
7. Withhold a required output and verify the run does not show completed.
8. Change a coworker’s configuration and verify the earlier run remains unchanged.
9. Verify Settings, launch, conversation, checklist, and document views on desktop and compact layouts in both themes.

## Current prototype coverage

The HTML supports editing and saving configurations in browser storage, named samples, checklists, deliverable formats, reference uploads, a launch dialog, simulated progress and conversation, and sample document previews and downloads.

Agent execution and conversation responses are simulated. Uploads use browser storage. Host folders and document locations are illustrative. Server persistence, restart recovery, remote document links, real output verification, additional references in the launch dialog, and failed-run recovery remain implementation work.
