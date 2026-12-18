import path from "node:path";
import type {
  PluginPackagedRuntimeLocation,
  PluginTrustedHostContext,
} from "@openkals/plugin/server";

export type PackagedRuntimeLocation = Readonly<PluginPackagedRuntimeLocation>;

export const PACKAGED_REA_POLICY = Object.freeze({
  productName: "KalFactory R Edition",
  bundleIdentifier: "app.openfactory.desktop",
  teamId: "W9YFTLP24W",
  requirement:
    'anchor apple generic and certificate leaf[subject.OU] = "W9YFTLP24W" and identifier "app.openfactory.desktop"',
});
const HELPER_SUFFIX =
  "/KalFactory R Edition.app/Contents/Frameworks/KalFactory R Edition Helper.app/Contents/MacOS/KalFactory R Edition Helper";
function canonicalAbsolute(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 4096 &&
    !value.includes("\0") &&
    !value.includes("\\") &&
    path.posix.isAbsolute(value) &&
    path.posix.normalize(value) === value
  );
}
/** Pure lexical derivation only. Parent-verified installed/sealed code remains the
 * bootstrap trust prerequisite; strings do not authenticate mutable same-UID files. */
export function derivePackagedRuntime(
  execPath: string,
  platform: string,
): PackagedRuntimeLocation | null {
  if (platform !== "darwin" || !canonicalAbsolute(execPath) || !execPath.endsWith(HELPER_SUFFIX))
    return null;
  const prefix = execPath.slice(0, -HELPER_SUFFIX.length);
  if (prefix.endsWith("/")) return null;
  return Object.freeze({
    resourcesPath: `${prefix}/KalFactory R Edition.app/Contents/Resources`,
    nodeExecPath: execPath,
  });
}
/** Missing or malformed private metadata only disables packaged REA. */
export function snapshotPackagedRuntime(value: unknown): PackagedRuntimeLocation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  try {
    if (Object.keys(value).sort().join(",") !== "nodeExecPath,resourcesPath") return null;
    const node = Object.getOwnPropertyDescriptor(value, "nodeExecPath");
    const resources = Object.getOwnPropertyDescriptor(value, "resourcesPath");
    if (
      !node ||
      !("value" in node) ||
      !resources ||
      !("value" in resources) ||
      typeof node.value !== "string"
    )
      return null;
    const derived = derivePackagedRuntime(node.value, "darwin");
    return derived && resources.value === derived.resourcesPath ? derived : null;
  } catch {
    return null;
  }
}
export function createPluginTrustedHostContext(
  pluginId: string,
  serverInfo: unknown,
  packagedRuntime: unknown,
): Readonly<PluginTrustedHostContext> | undefined {
  try {
    if (
      typeof pluginId !== "string" ||
      !pluginId ||
      pluginId.length > 256 ||
      pluginId.includes("\0")
    )
      return undefined;
    if (!serverInfo || typeof serverInfo !== "object") return undefined;
    const server = Object.getOwnPropertyDescriptor(serverInfo, "serverId");
    const home = Object.getOwnPropertyDescriptor(serverInfo, "home");
    if (
      !server ||
      !("value" in server) ||
      typeof server.value !== "string" ||
      !server.value.trim() ||
      server.value.length > 256 ||
      server.value.includes("\0")
    )
      return undefined;
    if (!home || !("value" in home) || !canonicalAbsolute(home.value)) return undefined;
    return Object.freeze({
      serverId: server.value,
      home: home.value,
      pluginId,
      installationId: pluginId,
      packagedRuntime: snapshotPackagedRuntime(packagedRuntime),
    });
  } catch {
    return undefined;
  }
}
