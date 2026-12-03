import type { PackagedRuntimeLocation } from "./packaged-runtime.js";
import type { PluginRpcCaller } from "@openkals/plugin/server";
export type PluginProcessRequest =
  | {
      type: "initialize";
      pluginId: string;
      bundle: string;
      packagedRuntime?: PackagedRuntimeLocation | null;
    }
  | {
      type: "invoke";
      requestId: string;
      method: string;
      input: unknown;
      caller: PluginRpcCaller | null;
    }
  | { type: "shutdown" }
  | { type: "openkals_frame"; data: string | Uint8Array; isBinary: boolean }
  | { type: "openkals_close" };

export type PluginProcessMessage =
  | { type: "ready"; methods: string[]; readOnlyMethods?: string[] }
  | { type: "result"; requestId: string; output: unknown }
  | { type: "error"; requestId: string; error: string }
  | { type: "fatal"; error: string }
  | { type: "openkals_frame"; data: string | Uint8Array; isBinary: boolean; readOnly?: boolean }
  | { type: "openkals_close" };
