import { QueryClientProvider } from "@tanstack/react-query";
import {
  openKalsApiProvider as OpenKalsApiProvider,
  PluginRpcProvider,
} from "@openkals/plugin/host";
import type { ReactNode } from "react";
import type { InstalledPlugin } from "./types";
import type { PluginSurfaceRuntime } from "./surface-runtime";

export function PluginRuntimeBoundary({
  plugin,
  runtime,
  children,
}: {
  plugin: InstalledPlugin;
  runtime: PluginSurfaceRuntime;
  children: ReactNode;
}) {
  return (
    <QueryClientProvider client={plugin.queryClient}>
      <OpenKalsApiProvider openkals={runtime.openkals}>
        <PluginRpcProvider invoke={runtime.invoke}>{children}</PluginRpcProvider>
      </OpenKalsApiProvider>
    </QueryClientProvider>
  );
}
