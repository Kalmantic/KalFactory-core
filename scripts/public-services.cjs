"use strict";
const fs = require("node:fs");
const path = require("node:path");
const FIREBASE_FIELDS = Object.freeze({
  apiKey: "EXPO_PUBLIC_FIREBASE_API_KEY",
  authDomain: "EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN",
  projectId: "EXPO_PUBLIC_FIREBASE_PROJECT_ID",
  storageBucket: "EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET",
  messagingSenderId: "EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID",
  appId: "EXPO_PUBLIC_FIREBASE_APP_ID",
});
function publicServiceEnvironment(environment = process.env) {
  const result = { ...environment };
  const file = environment.OPENKALS_PUBLIC_SERVICES_FILE;
  if (!file) return result;
  if (!path.isAbsolute(file)) throw new Error("OPENKALS_PUBLIC_SERVICES_FILE must be absolute");
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error("Cannot read public service configuration; check its path and JSON syntax");
  }
  for (const [field, variable] of Object.entries(FIREBASE_FIELDS)) {
    const value = data.firebase?.[field];
    if (typeof value !== "string")
      throw new Error(`Missing Firebase configuration field: ${field}`);
    result[variable] = value;
  }
  for (const [field, variable] of Object.entries({
    apiKey: "OPENFACTORY_POSTHOG_KEY",
    host: "OPENFACTORY_POSTHOG_HOST",
  })) {
    const value = data.analytics?.[field];
    if (value !== undefined) {
      if (typeof value !== "string")
        throw new Error(`Invalid analytics configuration field: ${field}`);
      result[variable] = value;
    }
  }
  return result;
}
function firebasePublicConfiguration(environment) {
  const config = Object.fromEntries(
    Object.entries(FIREBASE_FIELDS).map(([field, variable]) => [
      field,
      environment[variable] ?? "",
    ]),
  );
  if (
    environment.OPENKALS_DISTRIBUTION === "official" &&
    Object.values(config).some((value) => !value.trim())
  ) {
    throw new Error(
      "Account-enabled builds require Firebase configuration via OPENKALS_PUBLIC_SERVICES_FILE or EXPO_PUBLIC_FIREBASE_* variables",
    );
  }
  return config;
}
module.exports = { FIREBASE_FIELDS, publicServiceEnvironment, firebasePublicConfiguration };
