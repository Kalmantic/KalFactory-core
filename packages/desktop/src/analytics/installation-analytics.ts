import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AnalyticsPort, AnalyticsProperties } from "./analytics-port.js";

export type AnalyticsSurface =
  | "onboarding"
  | "home"
  | "history"
  | "schedules"
  | "new-workspace"
  | "add-project"
  | "new-factory"
  | "floor"
  | "brief"
  | "input"
  | "wiki"
  | "watch"
  | "prototype"
  | "verification"
  | "output"
  | "agent"
  | "terminal"
  | "browser"
  | "files"
  | "changes"
  | "pull-request"
  | "health"
  | "settings"
  | "help"
  | "root-recovery";

export type AnalyticsModelSurface = "factory" | "workspace";

export type InstallationAnalyticsEvent =
  | {
      readonly name: "application.opened";
      readonly properties?: { readonly version?: string; readonly build_id?: string };
    }
  | { readonly name: "screen.viewed"; readonly properties?: { readonly screen?: AnalyticsSurface } }
  | { readonly name: "factory.created" }
  | {
      readonly name: "factory.started";
      readonly properties?: {
        readonly source?: "folder" | "git" | "new-factory";
        readonly provider?: string;
        readonly model?: string;
      };
    }
  | {
      readonly name: "agent.created";
      readonly properties?: {
        readonly provider?: string;
        readonly model?: string;
        readonly surface?: AnalyticsModelSurface;
      };
    }
  | {
      readonly name: "factory.completed";
      readonly properties?: { readonly proof_state?: "verified" | "reviewed-not-tested" };
    }
  | {
      readonly name: "verification.completed";
      readonly properties?: { readonly mode?: "sandbox" | "adversarial-review" };
    }
  | {
      readonly name: "output.launched";
      readonly properties?: { readonly kind?: "static-server" | "project-command" };
    }
  | {
      readonly name: "operation.failed";
      readonly properties?: {
        readonly surface?: AnalyticsSurface;
        readonly component?: string;
        readonly error_code?: string;
        readonly retryable?: boolean;
        readonly recovery_action?: string;
      };
    };

const allowedEvents = new Set<string>([
  "application.opened",
  "screen.viewed",
  "factory.created",
  "factory.started",
  "agent.created",
  "factory.completed",
  "verification.completed",
  "output.launched",
  "operation.failed",
]);

const allowedPropertyKeys: Readonly<Record<InstallationAnalyticsEvent["name"], readonly string[]>> =
  {
    "application.opened": ["version", "build_id"],
    "screen.viewed": ["screen"],
    "factory.created": [],
    "factory.started": ["source", "provider", "model"],
    "agent.created": ["provider", "model", "surface"],
    "factory.completed": ["proof_state"],
    "verification.completed": ["mode"],
    "output.launched": ["kind"],
    "operation.failed": ["surface", "component", "error_code", "retryable", "recovery_action"],
  };

export interface AnalyticsIdentityRecord {
  installationId: string;
  anonymousDistinctId: string;
  accountDistinctId: string | null;
}

export interface InstallationAnalytics {
  identity(): Promise<AnalyticsIdentityRecord>;
  capture(event: InstallationAnalyticsEvent): Promise<void>;
  aliasAccount(accountDistinctId: string): Promise<void>;
  rotateAnonymousIdentity(): Promise<AnalyticsIdentityRecord>;
}

export function accountAnalyticsDistinctId(email: string | null | undefined): string | null {
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  if (!normalized.includes("@") || normalized.length > 320) return null;
  return normalized;
}

export function isPackagedAnalyticsEnabled(
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.OPENFACTORY_ANALYTICS_DISABLED === "1") return false;
  return isPackaged || env.OPENFACTORY_ANALYTICS === "1";
}

export function createInstallationAnalytics(input: {
  readonly userDataPath: string;
  readonly analytics: AnalyticsPort;
  readonly now?: () => string;
  readonly appVersion?: () => string;
}): InstallationAnalytics {
  const storePath = path.join(input.userDataPath, "analytics-identity.json");
  const now = input.now ?? (() => new Date().toISOString());
  let cache: AnalyticsIdentityRecord | null = null;

  async function load(): Promise<AnalyticsIdentityRecord> {
    if (cache) return cache;
    try {
      const parsed = JSON.parse(
        await readFile(storePath, "utf8"),
      ) as Partial<AnalyticsIdentityRecord>;
      if (
        typeof parsed.installationId === "string" &&
        typeof parsed.anonymousDistinctId === "string"
      ) {
        cache = {
          installationId: parsed.installationId,
          anonymousDistinctId: parsed.anonymousDistinctId,
          accountDistinctId:
            typeof parsed.accountDistinctId === "string" ? parsed.accountDistinctId : null,
        };
        return cache;
      }
    } catch {
      // Missing or corrupt identity files mint a new anonymous epoch.
    }
    cache = {
      installationId: mintId("install"),
      anonymousDistinctId: mintId("anon"),
      accountDistinctId: null,
    };
    await persist(cache);
    return cache;
  }

  async function persist(record: AnalyticsIdentityRecord): Promise<void> {
    await mkdir(path.dirname(storePath), { recursive: true });
    await writeFile(storePath, `${JSON.stringify(record)}\n`, "utf8");
    cache = record;
  }

  return {
    identity: load,
    async capture(event) {
      if (!allowedEvents.has(event.name)) return;
      const identity = await load();
      const occurredAt = now();
      if (Number.isNaN(Date.parse(occurredAt))) return;
      const version = input.appVersion?.() ?? "";
      await input.analytics.capture({
        name: event.name,
        distinctId: identity.accountDistinctId ?? identity.anonymousDistinctId,
        occurredAt,
        properties: {
          ...safeProperties(event.name, "properties" in event ? event.properties : undefined),
          identity_type: identity.accountDistinctId ? "account" : "installation",
          ...(isShortToken(version, 32) ? { version } : {}),
        },
      });
    },
    async aliasAccount(accountDistinctId) {
      const identity = await load();
      if (identity.accountDistinctId === accountDistinctId) return;
      await input.analytics.alias({
        previousDistinctId: identity.anonymousDistinctId,
        distinctId: accountDistinctId,
      });
      await input.analytics.identify({
        distinctId: accountDistinctId,
        traits: { email: accountDistinctId },
      });
      await persist({ ...identity, accountDistinctId });
    },
    async rotateAnonymousIdentity() {
      const identity = await load();
      const next: AnalyticsIdentityRecord = {
        installationId: identity.installationId,
        anonymousDistinctId: mintId("anon"),
        accountDistinctId: null,
      };
      await persist(next);
      return next;
    },
  };
}

export function parseInstallationAnalyticsEvent(value: unknown): InstallationAnalyticsEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as { name?: unknown; properties?: unknown };
  if (typeof item.name !== "string" || !allowedEvents.has(item.name)) return null;
  const name = item.name as InstallationAnalyticsEvent["name"];
  const properties =
    item.properties && typeof item.properties === "object" && !Array.isArray(item.properties)
      ? safeProperties(name, item.properties as Record<string, unknown>)
      : undefined;
  return { name, properties } as InstallationAnalyticsEvent;
}

function mintId(prefix: string): string {
  return `${prefix}_${randomBytes(16).toString("hex")}`;
}

function safeProperties(
  event: InstallationAnalyticsEvent["name"],
  properties: object | undefined,
): AnalyticsProperties | undefined {
  if (!properties) return undefined;
  const allowed = new Set(allowedPropertyKeys[event]);
  const safe = Object.entries(properties).flatMap(([key, value]) => {
    if (!allowed.has(key) || !validProperty(event, key, value)) return [];
    return [[key, value] as const];
  });
  return safe.length ? Object.fromEntries(safe) : undefined;
}

const ANALYTICS_SURFACES: readonly AnalyticsSurface[] = [
  "onboarding",
  "home",
  "history",
  "schedules",
  "new-workspace",
  "add-project",
  "new-factory",
  "floor",
  "brief",
  "input",
  "wiki",
  "watch",
  "prototype",
  "verification",
  "output",
  "agent",
  "terminal",
  "browser",
  "files",
  "changes",
  "pull-request",
  "health",
  "settings",
  "help",
  "root-recovery",
];

const ANALYTICS_MODEL_SURFACES: readonly AnalyticsModelSurface[] = ["factory", "workspace"];

function isShortToken(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function validOperationFailed(key: string, value: unknown): boolean {
  if (key === "surface") return oneOf(value, ANALYTICS_SURFACES);
  if (key === "component" || key === "error_code" || key === "recovery_action") {
    return isShortToken(value, 64);
  }
  return key === "retryable" && typeof value === "boolean";
}

function isAnalyticsToken(value: unknown, max: number): value is string {
  return isShortToken(value, max) && /^[A-Za-z0-9._+/-]+$/.test(value) && !value.includes("..");
}

function validFactoryStarted(key: string, value: unknown): boolean {
  if (key === "source") return oneOf(value, ["folder", "git", "new-factory"]);
  if (key === "provider") return isAnalyticsToken(value, 32);
  return key === "model" && isAnalyticsToken(value, 64);
}

function validAgentCreated(key: string, value: unknown): boolean {
  if (key === "surface") return oneOf(value, ANALYTICS_MODEL_SURFACES);
  if (key === "provider") return isAnalyticsToken(value, 32);
  return key === "model" && isAnalyticsToken(value, 64);
}

function validProperty(
  event: InstallationAnalyticsEvent["name"],
  key: string,
  value: unknown,
): value is AnalyticsProperties[string] {
  if (event === "application.opened") return isShortToken(value, 32);
  if (event === "screen.viewed") return oneOf(value, ANALYTICS_SURFACES);
  if (event === "factory.created") return false;
  if (event === "factory.started") return validFactoryStarted(key, value);
  if (event === "agent.created") return validAgentCreated(key, value);
  if (event === "factory.completed") return oneOf(value, ["verified", "reviewed-not-tested"]);
  if (event === "verification.completed") return oneOf(value, ["sandbox", "adversarial-review"]);
  if (event === "output.launched") return oneOf(value, ["static-server", "project-command"]);
  if (event === "operation.failed") return validOperationFailed(key, value);
  return false;
}

function oneOf(value: unknown, values: readonly string[]): boolean {
  return typeof value === "string" && values.includes(value);
}
