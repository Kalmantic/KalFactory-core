import { redactDiagnosticEndpoint } from "@/diagnostics/host-diagnostics-copy";

export type HostEnvironmentKind = "packaged" | "development" | "remote" | "unknown";

export interface HostEnvironmentFacts {
  /** Host-reported. Null when the daemon did not say. */
  desktopManaged: boolean | null;
  connectionType: "tcp" | "local" | "relay" | null;
  /** Display endpoint. Userinfo is ignored. */
  endpoint: string | null;
  /** Host-reported name for a remote daemon. */
  remoteName: string | null;
}

export interface HostEnvironment {
  kind: HostEnvironmentKind;
  port: string | null;
  remoteName: string | null;
}

export function hostConnectionType(
  type: "directTcp" | "directSocket" | "directPipe" | "relay" | null,
): HostEnvironmentFacts["connectionType"] {
  if (type === "relay") return "relay";
  if (type === "directTcp") return "tcp";
  if (type === "directSocket" || type === "directPipe") return "local";
  return null;
}

function endpointPort(endpoint: string | null): string | null {
  if (!endpoint) return null;
  const withoutScheme = endpoint.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  const withoutUser = withoutScheme.includes("@")
    ? (withoutScheme.split("@").pop() ?? "")
    : withoutScheme;
  const match = /:(\d+)$/.exec(withoutUser);
  return match?.[1] ?? null;
}

function safeRemoteName(name: string | null): string | null {
  const trimmed = name?.trim() ?? "";
  if (!trimmed || trimmed.includes("@") || trimmed.includes("://")) return null;
  return trimmed;
}

/**
 * Packaged local chrome stays unlabeled. Environment comes from host-reported
 * desktop management and the connection type, never from the port alone.
 */
export function describeHostEnvironment(input: HostEnvironmentFacts): HostEnvironment {
  const port = endpointPort(input.endpoint);
  const remoteName = safeRemoteName(input.remoteName);
  if (input.connectionType === "relay") {
    return { kind: "remote", port: null, remoteName };
  }
  const local = input.connectionType === "local" || input.connectionType === "tcp";
  if (local && input.desktopManaged === true) {
    return { kind: "packaged", port: null, remoteName: null };
  }
  if (local && input.desktopManaged === false) {
    return { kind: "development", port, remoteName: null };
  }
  return { kind: "unknown", port: null, remoteName: null };
}

export interface HostDetailFacts {
  environment: HostEnvironmentKind;
  version: string | null;
  endpoint: string | null;
  home: string | null;
  connection: HostEnvironmentFacts["connectionType"];
}

function presentText(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

/** Detail facts for the selected host. Missing host facts stay null so the page can say Unknown. */
export function hostDetailFacts(
  input: HostEnvironmentFacts & { version: string | null; home: string | null },
): HostDetailFacts {
  const endpoint = presentText(input.endpoint);
  const home = presentText(input.home);
  return {
    environment: describeHostEnvironment(input).kind,
    version: presentText(input.version),
    endpoint: endpoint ? redactDiagnosticEndpoint(endpoint) : null,
    home: home ? redactDiagnosticEndpoint(home) : null,
    connection: input.connectionType,
  };
}
