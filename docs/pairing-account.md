# Pairing account

Same Google account on the Mac and on the pairing page can list that Mac.
The cryptographic offer is still the trust anchor. Sign-in is not a gate
on the phone or pairing page.

Desktop Google SSO bounce stays in [design/openfactory-sso.md](../design/openfactory-sso.md).
It exists only in the official distribution; see [Distribution](distribution.md).
Relay encryption stays in [SECURITY.md](../SECURITY.md).

## Goal

A person signed into packaged open-Factory and into
`https://openfactoryai-pair.web.app` with the same Google account can tap the
Mac on the pairing page and complete the existing trusted-host confirmation.
QR and `#offer=` keep working while signed out.

## What sign-in is not

Google does not find the daemon by email. The Mac must **publish** a host
claim after relay is on. The claim is the same public material as the QR:
`serverId`, daemon public key, relay endpoint. The daemon secret never leaves
the machine. Offers stay out of query strings, analytics, and billing.

## Flow

1. Mac: Sign in with Google in the official packaged desktop.
2. Mac: Settings → Pair a device → Enable relay.
3. Desktop publishes `users/{uid}/hosts/{serverId}` in Firestore while signed
   in. Failure is visible on that card; signed-out is silent.
4. Phone: open the pairing page. Sign in with Google is optional.
5. Before Google redirect, stash `#offer=` in `sessionStorage`. Restore it
   after return. Do not put the offer on Google's `continueUri`.
6. Signed-in pairing page lists published machines. Tap one, reconstruct
   `https://openfactoryai-pair.web.app/#offer=…`, run the existing confirmation
   sheet.
7. Traffic still goes through `relay.openfactoryai.co` with E2E encryption.

## Surfaces

Browser web (not Electron, not native) shows the signed-in list on:

- Welcome, when this browser has no hosts yet
- Settings → Add host, after Connections already exist (hosted reload skips Welcome)

Google's `continueUri` stays the pairing origin (`/`). After OAuth, open Add host
if Welcome is gone. The session is in `localStorage`.

Tap a machine on either surface. Confirmation is the existing pairing sheet.
Do not nest that sheet inside Add host; hand the reconstructed `#offer=` URL
to the paste-link sheet.

Native iOS/Android stay ungated. The shared-link path is the hosted pairing
page in the phone browser.

## Continue URI

Desktop Google keeps `https://factory.openfactoryai.co/`. The pairing page
uses **its own origin** (`https://openfactoryai-pair.web.app/` or local
Metro). Register that origin as a Firebase authorized domain and as a Google
Web OAuth `redirect_uri`. Do not bounce pairing auth through
`openfactory://` — that scheme is the desktop app.

## Firestore

Rules live in `packages/desktop/firestore.hosts.rules`. Deploy them before
calling the list/publish path live; a 403 is a visible load/publish error, not
a silent empty list pretending success.

Path: `users/{uid}/hosts/{serverId}`. Read/write only when
`request.auth.uid == uid`.

## Not in this slice

- Native app Firebase Auth
- Offer expiry or revocation
- Required SSO on the pairing page
- Putting claims in the relay worker
