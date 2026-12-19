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

**Ask.** The question sits in the center of the window. One question, "What should we build?", and one input. The first line says the recommended agent. The next line says the first step: "Ready. Step 1: tell us what to build, or paste a site to clone." A first run that is missing a signed-in agent installs Antigravity or asks for that one sign-in, then returns here.

**Working.** A simple line: Understanding, Designing, Building, Checking. The app, or the site being read, appears live on the right. The line narrates outcomes in plain words, such as "Captured 12 pages" or "Built the pricing page". There is no next action while the factory is working.

**Your turn.** Interrupt only when the human is truly needed. One card, one sentence, one primary button. When the step needs the site, the live browser opens beside the card. Example: "analog.com wants to check you're human. Do it here, then we'll take it from there." When the check passes, the factory continues on its own.

**Done.** The running app, its localhost link, short notes from the team, and one box to change something. A change returns to Working and makes a new version.

## What stays off these states

Model pickers, the agent chat composer, the terminal, sources, and Accept edits never appear in the four states. The recommended agent lives in Settings, under Factory. The sidebar lists Apps and Settings.

Show activity opens a read-only timeline of what the factory did. The preview toolbar holds the other actions as labeled buttons.

Headlines are 28 to 32 pixels. Body text is 15 to 16 pixels, in the foreground color. Ask uses the center of the window. Working, Your turn, and Done split the window: steps on the left, the preview or the site on the right. Each screen has one normal-sized primary button.

Every screen has exactly one obvious next action, or none while the factory is working.

## The browser

When a step needs the site, the window splits. Status stays in a left column. A live browser fills the rest, with the address, back, reload, Open in Chrome, and Pop out. A login redirect or a new window becomes another tab in that same pane.

If the browser cannot attach, the screen says so and offers the same actions.

Open in Chrome opens the site in Chrome with a KalFactory profile. After the check, the factory reads that Chrome window.

## What stays running

Generated apps live in `~/KalFactory/apps/<name>`, with a git commit per version. The desktop process keeps the dev server up after the window closes. The menu bar lists each running app, with Open and Copy URL. Keep running after login restarts those apps at the next login.
