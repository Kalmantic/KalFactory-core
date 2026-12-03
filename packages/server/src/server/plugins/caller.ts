import type { PluginRpcCaller } from "@openkals/plugin/server";

export function snapshotPluginCaller(
  caller: PluginRpcCaller | null,
): Readonly<PluginRpcCaller> | null {
  if (!caller) return null;
  const identity = caller.identity ? Object.freeze({ ...caller.identity }) : null;
  return Object.freeze({ ...caller, identity });
}

export class PluginRpcAccessError extends Error {
  readonly code = "not_allowed_to_steer";

  constructor() {
    super("This connection can view plugin data but cannot steer");
    this.name = "PluginRpcAccessError";
  }
}
