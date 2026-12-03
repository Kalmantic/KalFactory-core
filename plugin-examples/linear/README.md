# Linear plugin

The canonical implementation is [plugins/linear](../../plugins/linear). This directory
is a documentation pointer, not a second installable implementation. Configure an
existing directory installation to use the canonical path explicitly; no running
daemon configuration is migrated automatically.

Enable Linear through the host's normal plugin controls. Its setup surface explains
environment-only `LINEAR_API_KEY` configuration on the selected daemon machine and
offers an explicit connection check. No key is collected or saved in the app.
A running daemon retains its launch environment; plugin Reload cannot add a changed
variable. Apply it on a future normal launch without interrupting running work.

“Attach Linear issue” searches identifiers, Linear issue URLs or titles and captures a bounded read-only
snapshot. Selecting it does not submit a message, create an agent or modify Linear.
See [local plugins](../../docs/plugins.md) for trust, lifecycle and installation rules.
