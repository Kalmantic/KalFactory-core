# Historical Firebase adapters

Current builds disable Firebase login and credential restoration in both build
profiles. The Firebase SDK is a development dependency for retained adapter tests;
it is not a desktop production dependency. No Firebase account or project
configuration is needed to install or share Software Factory.

Older account adapters remain in source for compatibility and reference. Setting
`OPENKALS_DISTRIBUTION=official` does not enable them. Existing host ownership is
preserved; local control and sharing follow [Multiplayer](multiplayer.md).

Do not commit client configuration, service accounts, OAuth secrets or tokens.
