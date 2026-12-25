# CloneFactory

CloneFactory has two pieces. The web front takes the request and shows the screens. The worker inside KalFactory R Edition does the clone on a Mac. The front never clones.

The clone reuses the desktop clone factory (`packages/desktop/src/clone`) and the studio personas (`packages/desktop/src/studio`). The worker lives in `packages/desktop/src/clonefactory`. The front lives in `packages/clonefactory-web`.

## Local test on this machine

The front binds to localhost only. Nothing is deployed.

```bash
npm install
npm run clonefactory
```

The front prints a pairing token and serves `http://127.0.0.1:8787`. Open `/pair` to read the token again.

In a second terminal, start the same worker code the desktop app uses. On Linux this process labels itself as a local test, not a Mac:

```bash
CLONEFACTORY_TOKEN=<token from the front> npm run clonefactory:worker
```

Reset the one-run-per-company and daily caps:

```bash
npm run clonefactory:reset
```

`CLONEFACTORY_DAILY_CAP` defaults to 20. `CLONEFACTORY_PORT` defaults to 8787. Screenshot scripts write to `CLONEFACTORY_CAPTURE_DIR`, or `/opt/cursor/artifacts/clonefactory` when that is unset.

## Mac demo with the DMG

Build the DMG on the Mac. Do not use GitHub Actions.

1. Start the front on the Mac: `npm run clonefactory`. Leave it on `http://127.0.0.1:8787`.
2. Copy the pairing token the front printed.
3. Open KalFactory R Edition.
4. Open Settings, then Factory.
5. Turn on **CloneFactory worker**. It is off by default.
6. Set Front URL to `http://127.0.0.1:8787`.
7. Paste the pairing token.
8. Leave the app open. The worker only makes outbound calls. No inbound port is opened on the Mac.
9. Open `http://127.0.0.1:8787` and start a clone.

The badge reads `Built on a Mac by KalFactory R Edition` plus the machine name and chip from `system_profiler` and `sysctl`. Those values are never hardcoded.

The running job appears in the studio list, tagged `CloneFactory request`. Clones stay in `~/KalFactory/clonefactory/runs/<id>` on the Mac. The front only stores a private preview behind the per-run token, with `noindex`.

If no worker is online, the front shows that the factory is busy and saves the request. Email is not sent yet.

## Models

Antigravity (`agy`) is the default, through the same `askModel` path as KalFactory. If Antigravity does not answer, the worker uses `OPENAI_BASE_URL` or a local Ollama server. Claude is not required.

Before a job, the worker checks that Antigravity is signed in or that a model answers. If neither is ready, it shows a calm note and still builds the clone from labeled templated notes.

## Guardrails

- Public pages only. No login, no form submit on the target.
- The crawl stays on the requested path and its child pages. A home-page URL may follow the rest of the site.
- robots.txt is honored. Crawl depth, page count, and a one-second delay are capped.
- Each run is stored on the worker in `~/KalFactory/clonefactory/runs/<id>`.
- The front serves shots and the preview only with an unguessable token.
- Responses send `X-Robots-Tag: noindex, nofollow, noarchive`.
- One successful run per company domain. A failed run frees that company so it can try again. The front still enforces the daily cap.

## Copy that still needs Rajan

- Offer line on the plan screen: `TODO-copy-approval-Rajan` in `packages/clonefactory-web/src/copy.ts`
- The CTA `Want us to build this for real?` is approved.
- Hosting and domain are undecided. A later Linux deploy of the front is possible. Do not publish a URL now.
