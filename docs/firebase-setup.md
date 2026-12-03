# Optional Firebase identity

The default self-hosted app uses local daemon/password and device-pairing
authentication. Firebase is optional and has no checked-in project keys.

For an account-enabled deployment, provide your own Firebase configuration in
a JSON file outside every repository, referenced by the absolute
`OPENKALS_PUBLIC_SERVICES_FILE` environment variable:

```json
{
  "firebase": {
    "apiKey": "",
    "authDomain": "",
    "projectId": "",
    "storageBucket": "",
    "messagingSenderId": "",
    "appId": ""
  }
}
```

Do not commit the populated file. The loader maps these values to
`EXPO_PUBLIC_FIREBASE_*` for the browser bundle and stamps the compiled desktop
configuration. Client configuration is embedded in an account-enabled artifact;
private service accounts, OAuth provider secrets and user tokens are never build
inputs or repository content.

Run an account-enabled development command through
`node scripts/with-public-services.cjs -- npm run dev:desktop`. Configure your own
OAuth providers, authorized domains, desktop callback hosting, browser hosting
and Firestore rules. The callback flow and its current domain assumptions are
documented in [Desktop SSO](../design/openfactory-sso.md); adapt them for your own
deployment before enabling it. [Pairing account](pairing-account.md) owns host
claims and [Multiplayer](multiplayer.md) owns verified identity and steering.

Native Firebase sign-in remains unfinished. This optional integration is not a
self-hosted identity server. Local use does not require Firebase.
