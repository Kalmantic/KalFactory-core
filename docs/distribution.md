# Distribution

One build selector owns the product identity:

```text
OPENKALS_DISTRIBUTION=official|self-hosted
```

An absent value selects `self-hosted`. Any other non-empty value fails the build. `APP_VARIANT` remains the production/debug selector and does not choose a distribution.

| Contract                         | `official`     | `self-hosted` |
| -------------------------------- | -------------- | ------------- |
| Visible product name             | `open-Factory` | `openKals`    |
| OpenFactory Google callback      | Enabled        | Unavailable   |
| OpenFactory updater and channels | Enabled        | Unavailable   |
| Desktop artifact prefix          | `open-Factory` | `openKals`    |

The brand lockup shows **OpenFactoryAI** in every build, as the website writes it (`brandName`). It is display only. `productName` (`open-Factory`) stays the baked, packaged identity: the app bundle, window title and updater channel.

Both distributions keep the existing `openkals` technical namespace: CLI and executable names, npm packages, storage keys, home directories, environment variables, RPC identifiers, mobile and desktop application identifiers, and `openkals://`. They use the same repository-owned app icon and Quiet Factory theme roles. Side-by-side installation is not a supported consequence of this contract because application identifiers stay unchanged.

Build configuration writes the selected value into Expo configuration and packaged Electron metadata. Packaged runtime behavior reads that marker instead of a launch environment variable. A missing packaged marker resolves to `self-hosted`; a malformed marker aborts startup. Self-hosted account and update entry points fail locally and do not contact OpenFactory OAuth, billing, Firebase, GitHub release, or update-channel services.

Official desktop release preparation supplies `official` explicitly. The Firebase release build, plan, and publisher reject any other distribution before creating an artifact, Apple submission, or network request. A local candidate remains unpublished until a separate release instruction authorizes tagging or channel upload.

Expo embeds distribution and version in the generated JavaScript. Native package metadata and HTML can show the selected name while a cached Metro transform still carries an older distribution or version. Desktop and web exports clear Metro before building. The packaged smoke gate checks the HTML-referenced bundle manifest against the package marker and version, then checks the live document identity and [start chat](run-modes.md#the-start-chat). The start chat has no brand lockup; do not wait for the former Home banner. Account and update calls prove the selected service boundary.

Verify both selections at three boundaries:

1. Resolve Expo and Electron build configuration and inspect the identity marker, visible name, protocols, invariant technical identifiers, service gates, and artifact names.
2. Render the application and inspect product copy, account/update availability, theme parity, and Software Factory loading.
3. Inspect packaged metadata and contents. The official release candidate needs the signed and notarized DMG; a self-hosted directory package is enough to prove the negative service and identity boundary.
