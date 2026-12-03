import type { HostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import { formatConnectionStatus } from "@/utils/daemons";

export interface HostStatusDotPresentation {
  readonly kind: "filled" | "ring" | "error";
  readonly colorRole: "foreground" | "foregroundMuted";
  readonly label: string;
}

export function hostStatusDotPresentation(
  status: HostRuntimeConnectionStatus,
): HostStatusDotPresentation {
  const label = formatConnectionStatus(status);
  if (status === "online") return { kind: "filled", colorRole: "foreground", label };
  if (status === "connecting") {
    return { kind: "filled", colorRole: "foregroundMuted", label };
  }
  if (status === "error") return { kind: "error", colorRole: "foregroundMuted", label };
  return { kind: "ring", colorRole: "foregroundMuted", label };
}
