import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FIREBASE_PROJECT = "jusfactory-e5112";
export const FIREBASE_BROWSER_SITE = "openfactoryai-pair";
export const FIREBASE_BROWSER_ORIGIN = "https://openfactoryai-pair.web.app";

export function browserHostingReleasePlan() {
  return {
    mode: "dry-run",
    firebase: {
      project: FIREBASE_PROJECT,
      site: FIREBASE_BROWSER_SITE,
      config: "packages/app/firebase-browser-hosting.json",
      publicDirectory: "packages/app/dist",
    },
    requiredDaemonConfig: {
      app: { baseUrl: FIREBASE_BROWSER_ORIGIN },
      daemon: {
        cors: {
          allowedOrigins: [FIREBASE_BROWSER_ORIGIN],
        },
      },
    },
    releaseOrder: [
      "Create and verify the dedicated Firebase Hosting site.",
      "Build and deploy the browser export to that site.",
      "Daemon defaults already use this origin for app.baseUrl and CORS.",
    ],
  };
}

export async function verifyBrowserHostingConfig(configPath) {
  const config = JSON.parse(await readFile(configPath, "utf8"));
  if (config?.hosting?.site !== FIREBASE_BROWSER_SITE || config?.hosting?.public !== "dist") {
    throw new Error("The browser Hosting configuration must target only openfactoryai-pair/dist.");
  }
  return config;
}

async function main(argv) {
  if (argv.includes("--publish")) {
    throw new Error("Publishing is intentionally not available from this local planner.");
  }
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const configPath = path.resolve(scriptDir, "..", "firebase-browser-hosting.json");
  await verifyBrowserHostingConfig(configPath);
  process.stdout.write(`${JSON.stringify(browserHostingReleasePlan(), null, 2)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Browser hosting plan failed"}\n`,
    );
    process.exitCode = 1;
  });
}
