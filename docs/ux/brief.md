# Factory screen

The person is a builder with an idea or a reference site. They want a working app on their own machine, without babysitting a terminal. They are the client of a factory, and the factory operates the tools.

## What the person does

They do only three things:

1. Say what they want: type, speak, paste a URL, or drop a screenshot.
2. Make the calls only a human can make: approve a design direction, or pass a login, captcha, or second factor.
3. Look at the running result and say what to change.

The factory does everything else.

## Four states

The test: if at any moment the person wonders what they are supposed to do now, the screen failed.

**Ask.** The question sits in the center of the window. One question, "What should we build?", and one large input. The placeholder says to describe an app, paste a site, or drop a screenshot. Mic and Build sit inside the input. Three example chips sit under it. The bottom line names the agent in use, for example "Using Antigravity · signed in", with Change beside it. A first run that is missing a signed-in agent installs Antigravity or asks for that one sign-in, then returns here.

**Working.** The nine-person team is on the left: Researcher April Dunford, Interviewer Rob Fitzpatrick, PM Jason Cohen, Designer Julie Zhuo, Architect Martin Fowler, Frontend and Backend Boris Cherny, Tester Kent Beck, Verifier Margaret Hamilton. Each card says who they think like. Research and interviews run in the background. The line narrates outcomes in plain words, such as "Captured 12 pages" or "Found and fixed a crash on the signup page". There is no next action while the factory is working.

**Your turn.** Interrupt only when the human is truly needed. One card, one sentence, one primary button. When the step needs the site, the live browser opens beside the card. Example: "analog.com wants to check you're human. Do it here, then we'll take it from there." When the check passes, the factory continues on its own. A stuck bug also waits here.

**Done.** The running app, its localhost link, a quiet green check when the bug count is zero, a short research card the person can open, and one box to change something. Done stays closed while the last run still has an open error. Raw stack traces stay behind Details in Show activity. A change returns to Working and makes a new version.

## What stays off these states

Model pickers, the agent chat composer, the terminal, sources, and Accept edits never appear in the four states. The recommended agent lives in Settings, under Factory. The sidebar lists APPS, each with a status dot, the name, and the localhost port. Settings sits at the bottom.

Show activity opens a read-only timeline of what the factory did. The preview toolbar holds the other actions as labeled buttons.

The factory ground is warm off-white. Indigo is the one primary button. Headlines are 28 to 32 pixels. Body text is 15 to 16 pixels. Ask uses the center of the window. Working, Your turn, and Done split the window: a column of about 400 pixels on the left, the preview or the site on the right. Each screen has one normal-sized primary button.

Every screen has exactly one obvious next action, or none while the factory is working.

## The browser

When a step needs the site, the window splits. Status stays in a left column. A live browser fills the rest, with the address, back, reload, Open in Chrome, and Pop out. A login redirect or a new window becomes another tab in that same pane.

If the browser cannot attach, the screen says so and offers the same actions.

Open in Chrome opens the site in Chrome with a KalFactory profile. After the check, the factory reads that Chrome window.

## What stays running

Generated apps live in `~/KalFactory/apps/<name>`, with a git commit per version. Each version keeps its run logs in `.factory/logs/`. The Tester and the Verifier watch those logs while the app runs. The desktop process keeps the dev server up after the window closes. The menu bar lists each running app, with Open and Copy URL. Keep running after login restarts those apps at the next login. Settings, under Factory, holds Your team. Each member is a card with a monogram, the role, who they think like, and a one-line principle. Edit persona opens the name and prompt, with Reset to default. Each prompt is a file in `~/KalFactory/team`.
