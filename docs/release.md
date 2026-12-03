# Local desktop candidates

Build unpublished arm64 Mac candidates from clean, pushed sources. Never install
into `/Applications`, restart the user's daemon or publish an update as part of
candidate preparation.

## Sources

Clone Software-Factory-Core, Software-Factory-Plugins and Software-Factory-Inspector
as sibling directories. Install Core dependencies and build its workspace stack,
then install the plugins and build Inspector's engine. Keep tracked sources clean
and pushed before packing; do not commit while a pack is running.

```sh
scripts/release-candidate.sh --execute \
  --notary-profile your-existing-keychain-profile \
  --out /absolute/path/to/a-new-candidate-directory
```

The script builds a self-hosted candidate, stages Factory, Bottleneck Inspector,
Linear, OpenWiki and REA, signs with hardened runtime, submits to Apple, staples
and records a receipt. It uses no GitHub CI and publishes no packages or channels.

## Local-only testing

When signing credentials are unavailable, use `--local-only --execute` with a
fresh output directory. Source cleanliness/push checks and arm64 constraints
still apply. This creates an ad-hoc-signed test app and verifies its DMG image;
it performs no Apple submission and grants no Gatekeeper/notarization claim.
The receipt marks notarization pending. Use the normal command for a notarized
candidate when the Keychain is available.

## Signing on this Mac

Use an existing Developer ID Application certificate/private-key identity and
notarization Keychain profile. Keep their private material in Keychain. A locked
login keychain can report the profile as missing. Validate access before starting
and keep the login awake through signing and submission.

Native modules must use the platform SDK selected by the developer directory;
the candidate build resolves it with `xcrun -sdk macosx --show-sdk-path`.

## Verify the artifact

Verify the app and DMG signatures, Apple's acceptance, stapling and Gatekeeper.
Mount the exact DMG and test its app using isolated app/daemon state and a random
port. Leave the user's production daemon and its agents untouched. Disable URL
handler registration in automated smoke. Record the artifact SHA-256, plugin
loading, Inspector report, relevant UI checks and any remaining limitations.

The canonical separate-GUI-login/VM smoke remains a distinct acceptance step.
A current-login smoke with temporary data must be recorded as such. Keep
`smokePending` true until the required smoke is satisfied. Never claim a run,
test, signature or notarization succeeded without its evidence.
