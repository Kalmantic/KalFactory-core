# open-Factory desktop sign-in — system browser

**Status:** Google is implemented; Microsoft client integration is under verification. The system-browser return remains `openfactory://auth/google` for both providers. Microsoft authorization initiation passed against Firebase; actual Microsoft sign-in and restoration remain release checks.
**Product:** packaged open-Factory desktop only. Mobile and the pairing page stay ungated.
Optional Google on the pairing page, and publishing the Mac as a host claim, are
[docs/pairing-account.md](../docs/pairing-account.md).
**Return scheme:** `openfactory://` — do not use `openkals://` for this callback.
**Handler app:** hyphenated open-Factory (`productName: open-Factory`, `appId: app.openfactory.desktop`). Do not hand `openfactory://` to the 0.6 `openFactory` preview (same bundle id, different `CFBundleName`).

Review [docs/architecture.md](../docs/architecture.md) for the shipped gate (`OPENFACTORY_SSO*`, PostHog email, no email/password). This file owns the system-browser return, including why Google's `redirect_uri` is a first-party Hosting origin with no path.

---

## Decision

Open the chosen provider in the **system browser**. Return to the running open-Factory app with `openfactory://auth/google`. The Identity Toolkit `continueUri` is `https://factory.openfactoryai.co/`. Keep that legacy transport so existing installed clients and the deployed bounce continue working without a Hosting or OS-handler migration. Choose the provider from the encrypted pending attempt, never the callback path or query. Do not use a path on `openfactoryai.co` or loopback. Do not keep the embedded Electron Google window, the `User-Agent: Chrome` spoof, the `g.co/sc` paste helper, or a Firebase Hosting service worker on `/__/auth/handler`.

`openfactory.co` is an unrelated site we do not control. The bounce is a dedicated Hosting site (`openfactoryai-factory`) on **factory.openfactoryai.co**, not the marketing site.

## Why

Google treats the Electron auth window as an embedded browser. Passkeys, workspace 2FA, and "this browser isn't secure" fail there even after the UA spoof. `/__/auth/handler` is a Firebase reserved namespace, so Hosting cannot replace that path with a bounce page. Google's Web OAuth client rejects `https://openfactoryai.co/factory` as a redirect URI. A subdomain origin with no path is a registerable `redirect_uri`. A `http://127.0.0.1:PORT/__/auth/handler` continue URI fails `redirect_uri_mismatch`.

Do not attach `factory.openfactoryai.co` to the marketing Hosting site. That site's `/` is the Next homepage.

## Flow

1. The chosen provider calls Identity Toolkit `accounts:createAuthUri` with `continueUri` = `https://factory.openfactoryai.co/`. Microsoft uses Firebase's authorization-code flow and configured server-side credentials; never embed a client secret or substitute a Microsoft access token.
2. Main stores the provider-bound pending attempt encrypted, then opens its `authUri` with `shell.openExternal`. No start page or embedded provider window.
3. The provider redirects to `https://factory.openfactoryai.co/` with `code` (or `error`) on the query.
4. That page `location.replace`s `openfactory://auth/google` plus the same search and hash, and keeps a clickable **Open open-Factory** link with the same URL. Chrome on a Mac that has never opened this scheme blocks the automatic `location.replace` (no user gesture). Safari and a Chrome profile that already allowed the scheme still follow the replace. Canonical file: `packages/desktop/resources/google-auth-hosting/index.html`. Deploy that folder to Hosting site `openfactoryai-factory`.
5. Packaged Electron claims `openfactory` for open-Factory at ready, then again immediately before `openExternal`. macOS `open-url`, Windows/Linux second-instance argv. Cold start waits until `app.whenReady` then completes sign-in. On packaged macOS, Launch Services is refreshed against this `.app` so the hyphenated binary wins over a sibling `openFactory.app`. A laptop that already completed Google once can look fine while a first-time laptop times out on the bounce.
6. Main runs `accounts:signInWithIdp` (`requestUri` = the full `https://factory.openfactoryai.co/?…` URL, plus the `sessionId` from step 1). Bind the result to the pending provider before persisting credentials. The two-minute deadline covers browser return, exchange and queued credential-write admission; cold start does not extend it. Drop the gate and focus the app only after a valid session is saved.

`openfactory://auth/google` is auth-only. It must not load the renderer as `openfactory://app/...`. Unsupported auth URLs are consumed before project/agent routing or command-line logging. Never log callback codes or tokens. The renderer load scheme stays separate.

Keep account ownership keyed by Firebase UID. Matching email addresses do not authorize merging users or host claims. A provider collision asks the person to use their existing sign-in method; linking requires a separate authenticated action. An expired or legacy pending attempt asks for a new sign-in without deleting the saved account.

## Register

| Where                                  | Value                                                                                                                                                                                                                                                                                                                |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Web OAuth client `redirect_uri` | `https://factory.openfactoryai.co/` exactly. Also add `https://factory.openfactoryai.co` until Google is proven to keep the trailing slash. JavaScript origin is `https://factory.openfactoryai.co` (no path). Leave the old Firebase handler URI until this path is proven, then remove it.                         |
| Microsoft Azure app                    | Microsoft must be enabled in Firebase Auth project `jusfactory-e5112`, with that Azure app's credentials. Register the exact continuation URI returned by Firebase and verify the supported account types. A generated authorization URL alone does not prove Azure accepts its redirect or completes code exchange. |
| Firebase authorized domains            | `factory.openfactoryai.co` (a parent domain does not authorize the subdomain).                                                                                                                                                                                                                                       |
| Bounce                                 | Hosting site `openfactoryai-factory` at `/` → `openfactory://auth/google` + original search, plus a clickable Open open-Factory link. Do not deploy this as the marketing site root.                                                                                                                                 |
| OS protocol                            | `openfactory` claimed by packaged open-Factory. If macOS offers a picker, choose the hyphenated name, not `openFactory` 0.6.                                                                                                                                                                                         |

Do not add `openfactory://` as Google's `redirect_uri`. Google never sees the custom scheme.

## Out of scope

- Loopback Option C (needs a Google Desktop OAuth client).
- Email and password on the gate.
- Signing out Codex or Claude when the open-Factory account signs out.
- Turning the gate off. Packaged launch still requires an account unless `OPENFACTORY_SSO_DISABLED=1`.
- Microsoft on the optional browser pairing page; it retains its separate Google flow.
- Automatic account linking, Microsoft mail/calendar access or signing out agent providers.
- Shipping this inside an unrelated leftover cut. Land it, then cut.

## Done when

Packaged open-Factory, signed out: Sign in with Google opens the default browser, 2FA/passkeys work there, open-Factory (not the 0.6 preview) comes to the front signed in, and no Electron Google window appears. A first-time Chrome Mac can click Open open-Factory on the bounce if the automatic return is blocked. Cancel in the browser shows a cancelled error. A wait with no return shows a timeout that tells the user to click that link, not "unavailable for this install". Playwright smoke still uses `OPENFACTORY_SSO_DISABLED=1`.

Microsoft must complete the same real boundary with the account types configured in Azure: sign in, return, secure persistence, relaunch/refresh and sign out. Replayed, mismatched, cancelled and expired callbacks must not save credentials. Retain Google regression evidence. Authorization initiation and in-memory adapter tests are not end-to-end login proof.
