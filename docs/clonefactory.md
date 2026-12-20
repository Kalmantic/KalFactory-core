# CloneFactory

CloneFactory is a local lead magnet. A CEO pastes a public page, watches the nine-person team clone what is visible, then reads an estimate and a plan for how the real build would run.

It reuses the desktop clone factory (`packages/desktop/src/clone`) and the studio personas, team-run, model, and bug watch (`packages/desktop/src/studio`). The studio `runStudioTeam` path builds a Next.js app. CloneFactory uses the same personas and team-run against a public clone.

## Run it

```bash
npm install
npm run clonefactory
```

Open `http://127.0.0.1:8787`. The server binds to localhost only. Nothing is deployed.

Reset the one-run-per-company and daily caps:

```bash
npm run clonefactory:reset
```

`CLONEFACTORY_DAILY_CAP` defaults to 20. `CLONEFACTORY_PORT` defaults to 8787.

## Models

Antigravity (`agy`) is the default, through the same `askModel` path as KalFactory. If Antigravity does not answer, CloneFactory uses `OPENAI_BASE_URL` or a local Ollama server. Claude is not required.

## Guardrails

- Public pages only. No login, no form submit on the target.
- robots.txt is honored. Crawl depth, page count, and a one-second delay are capped.
- Each run is stored in `~/KalFactory/clonefactory/runs/<id>` and served only with an unguessable token.
- Responses send `X-Robots-Tag: noindex, nofollow, noarchive`.
- One run per company domain. Friendly messages when a limit is hit.

## Copy that still needs Rajan

- Offer line on the plan screen: `TODO-copy-approval-Rajan` in `packages/clonefactory-web/src/copy.ts`
- CTA: `TODO-copy-from-Rajan` in the same file
- Hosting and domain are undecided. Do not publish a URL.
