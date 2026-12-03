"use strict";
const { writeFileSync } = require("node:fs");
const path = require("node:path");
const {
  publicServiceEnvironment,
  firebasePublicConfiguration,
} = require("../../../scripts/public-services.cjs");
const environment = publicServiceEnvironment();
const output = path.resolve(__dirname, "../dist");
const firebase = firebasePublicConfiguration(environment);
for (const [relative, name, config] of [
  ["account/firebase-public-configuration.js", "openFactoryFirebasePublicConfiguration", firebase],
]) {
  writeFileSync(
    path.join(output, relative),
    `export const ${name} = Object.freeze(${JSON.stringify(config)});\n`,
  );
}
console.log(
  "Stamped deployment client configuration into compiled desktop output; tracked source is unchanged.",
);
