# Distribution

Lead product documentation with **Open Factory AI** and link to
[openfactoryai.co](https://openfactoryai.co). The product is **Software Factory**.
The repositories are `KalFactory-core`, `KalFactory-plugins` and
`KalFactory-inspector`. The Inspector surface is
**Bottleneck Inspector**.

## Build profiles

`OPENKALS_DISTRIBUTION=official|self-hosted` retains the build profile marker.
An absent value selects `self-hosted`; another non-empty value fails the build.
`APP_VARIANT` selects production/debug independently.

Both profiles display Software Factory, use the window title Software Factory
by Open Factory AI and produce Software-Factory artifacts. The self-hosted
profile needs no managed account, billing service or telemetry backend. Both
profiles disable Firebase sign-in and its OAuth callback registration. Local
desktop authority comes from the private IPC transport; remote steering uses the
host approval rules in [Multiplayer](multiplayer.md).

Keep the existing `openkals` technical namespace for CLI commands, npm packages,
storage keys, home directories, environment variables, RPC identifiers,
application identifiers and the `openkals://` protocol. The main Mac executable
and bundle filename remain `open-Factory` and `open-Factory.app`. Packaged Helper
names follow the visible product name. Resolve those independently when spawning
the CLI or daemon. Side-by-side installation is not supported because application
identifiers stay unchanged.

## Self-hosted connections

Direct connections and device pairing use your daemon. The relay package can be
deployed on your own infrastructure; configure its endpoint rather than relying
on a managed service.

Desktop updates make no requests without an operator-configured
`SOFTWARE_FACTORY_UPDATE_URL`. Use HTTPS, or HTTP on loopback, without embedded
credentials, query or fragment. Downloads must stay on the feed's origin. Manual
installation remains available. Account configuration and update feeds are
independent.

## Packaging checks

Build configuration writes the profile into Expo configuration and Electron
metadata. A packaged app reads that marker rather than a launch override. A
missing marker resolves to self-hosted; a malformed marker aborts startup.

Expo embeds profile and version in generated JavaScript. Cached Metro transforms
can retain older values even when HTML and package metadata are current. Clear
Metro for desktop/web exports. The packaged smoke compares the HTML-referenced
bundle manifest, package marker and version before checking the rendered
[start chat](run-modes.md#the-start-chat), bundled CLI/daemon, plugin loading and
account/update request ledger.

[Local candidates](release.md) own signing, exact mounted-DMG checks and isolation
requirements. Candidate preparation never publishes an update or installs into
`/Applications`.
