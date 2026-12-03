import { app } from "electron";
import { createNoopAnalyticsPort } from "./analytics-port.js";
import {
  createInstallationAnalytics,
  type InstallationAnalytics,
} from "./installation-analytics.js";

let singleton: InstallationAnalytics | null = null;

export function resolvePackagedAnalytics(): InstallationAnalytics {
  if (singleton) return singleton;
  const transport = createNoopAnalyticsPort();
  singleton = createInstallationAnalytics({
    userDataPath: app.getPath("userData"),
    analytics: transport,
    appVersion: () => app.getVersion(),
  });
  return singleton;
}

export function resetPackagedAnalyticsForTests(): void {
  singleton = null;
}
