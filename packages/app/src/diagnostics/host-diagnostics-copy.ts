export const HOST_DIAGNOSTIC_CATEGORIES = [
  "App and daemon versions",
  "Operating system and connection",
  "Host endpoint without credentials",
  "Provider readiness",
  "Plugins",
  "Recent error codes",
  "Workspace and agent counts",
] as const;

export interface HostDiagnosticsInput {
  appVersion: string | null;
  daemonVersion: string | null;
  platform: string | null;
  connectionType: string | null;
  endpoint: string | null;
  providerSummaries: readonly string[] | null;
  plugins: ReadonlyArray<{ id: string; source: string; status: string }> | null;
  errorCodes: readonly string[] | null;
  workspaceCount: number | null;
  agentCount: number | null;
  includeLogs: boolean;
  logs: readonly string[] | null;
}

export function redactDiagnosticEndpoint(endpoint: string): string {
  return endpoint
    .replace(/^(https?:\/\/)?[^/\s@]+@/i, "$1")
    .replace(/([?&](?:password|token|secret|key)=)[^&\s]+/gi, "$1[redacted]");
}

function line(label: string, value: string): string {
  return `${label}: ${value}`;
}

function omitted(label: string): string {
  return line(label, "omitted (not loaded)");
}

function isErrorCode(value: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(value);
}

export function redactDiagnosticLogLine(value: string): string {
  return value
    .replace(/(password|token|secret|key|authorization)=([^\s&]+)/gi, "$1=[redacted]")
    .replace(/bearer\s+\S+/gi, "bearer [redacted]")
    .replace(/openkals:\/\/\S+/gi, "openkals://[redacted]");
}

function errorCodeLine(codes: readonly string[]): string {
  const safe = codes.filter(isErrorCode);
  if (safe.length === 0 && codes.length > 0) {
    return omitted("Recent error codes");
  }
  return line("Recent error codes", safe.join(", ") || "none");
}

function logsLine(includeLogs: boolean, logs: readonly string[] | null): string {
  if (!includeLogs) return line("Recent logs", "not included");
  if (!logs) return omitted("Recent logs");
  if (logs.length === 0) return line("Recent logs", "none");
  return line("Recent logs", logs.map(redactDiagnosticLogLine).join(" | "));
}

/** A paste-safe host report. Missing categories are named instead of left blank. */
export function buildHostDiagnosticsReport(input: HostDiagnosticsInput): string {
  const versions =
    input.appVersion || input.daemonVersion
      ? line(
          "App and daemon versions",
          `app ${input.appVersion ?? "unknown"}; daemon ${input.daemonVersion ?? "unknown"}`,
        )
      : omitted("App and daemon versions");
  const topology =
    input.platform || input.connectionType
      ? line(
          "Operating system and connection",
          `${input.platform ?? "unknown"}; ${input.connectionType ?? "unknown"}`,
        )
      : omitted("Operating system and connection");
  const endpoint = input.endpoint
    ? line("Host endpoint without credentials", redactDiagnosticEndpoint(input.endpoint))
    : omitted("Host endpoint without credentials");
  const providers = input.providerSummaries
    ? line(
        "Provider readiness",
        input.providerSummaries.length > 0 ? input.providerSummaries.join(", ") : "none",
      )
    : omitted("Provider readiness");
  const plugins = input.plugins
    ? line(
        "Plugins",
        input.plugins.length > 0
          ? input.plugins
              .map((plugin) => `${plugin.id} ${plugin.source} ${plugin.status}`)
              .join(", ")
          : "none",
      )
    : omitted("Plugins");
  const codes = input.errorCodes ? errorCodeLine(input.errorCodes) : omitted("Recent error codes");
  const counts =
    input.workspaceCount !== null || input.agentCount !== null
      ? line(
          "Workspace and agent counts",
          `workspaces ${input.workspaceCount ?? "unknown"}; agents ${input.agentCount ?? "unknown"}`,
        )
      : omitted("Workspace and agent counts");
  const logs = logsLine(input.includeLogs, input.logs);

  return [
    "Host diagnostics",
    versions,
    topology,
    endpoint,
    providers,
    plugins,
    codes,
    counts,
    logs,
  ].join("\n");
}
