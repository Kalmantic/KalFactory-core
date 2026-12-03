import type { DesktopAppUpdateStatus } from "@/desktop/updates/use-desktop-app-updater";
import type { DesktopReleaseChannel } from "@/desktop/updates/desktop-updates";
import { i18n } from "@/i18n/i18next";

export type UpdateCalloutBody =
  | { kind: "available"; versionLabel: string | null }
  | { kind: "installing" }
  | { kind: "error"; message: string };

export type UpdateCalloutActionRole = "changelog" | "install" | "later" | "retry";

export interface UpdateCalloutActionDescriptor {
  role: UpdateCalloutActionRole;
  label: string;
  variant?: "primary" | "secondary";
  disabled?: boolean;
}

export interface UpdateCalloutDescriptor {
  id: "desktop-update";
  dismissalKey: string;
  priority: number;
  title: string;
  body: UpdateCalloutBody;
  showGiftIcon: boolean;
  variant: "default" | "error";
  actions: UpdateCalloutActionDescriptor[];
  testID: "update-callout";
}

export interface ResolveUpdateCalloutInput {
  isDesktopApp: boolean;
  releaseChannel: DesktopReleaseChannel;
  status: DesktopAppUpdateStatus;
  isInstalling: boolean;
  availableUpdate: { latestVersion?: string | null; readyToInstall?: boolean | null } | null;
  errorMessage: string | null;
}

function formatVersionLabel(latestVersion: string | null | undefined): string | null {
  if (!latestVersion) return null;
  return `v${latestVersion.replace(/^v/i, "")}`;
}

export function resolveUpdateCalloutDescriptor(
  input: ResolveUpdateCalloutInput,
): UpdateCalloutDescriptor | null {
  if (!input.isDesktopApp) return null;
  if (input.status !== "available" && input.status !== "installing" && input.status !== "error") {
    return null;
  }

  const isError = input.status === "error";
  const isInstalling = input.isInstalling;
  const isAvailable = !isInstalling && !isError;

  const latestVersion = input.availableUpdate?.latestVersion ?? null;
  const dismissalKey = `desktop-update:${input.releaseChannel}:${input.status}:${latestVersion ?? "unknown"}`;

  let title: string;
  let body: UpdateCalloutBody;
  if (isInstalling) {
    title = i18n.t("desktop.updates.callout.installingTitle");
    body = { kind: "installing" };
  } else if (isError) {
    title = i18n.t("desktop.updates.callout.failedTitle");
    body = {
      kind: "error",
      message: input.errorMessage ?? i18n.t("desktop.updates.callout.genericError"),
    };
  } else {
    title = i18n.t("desktop.updates.callout.availableTitle");
    body = { kind: "available", versionLabel: formatVersionLabel(latestVersion) };
  }

  if (isError) {
    return {
      id: "desktop-update",
      dismissalKey,
      priority: 200,
      title,
      body,
      showGiftIcon: isAvailable,
      variant: "error",
      actions: [
        { role: "changelog", label: i18n.t("desktop.updates.callout.whatsNew") },
        { role: "retry", label: i18n.t("common.actions.retry"), variant: "primary" },
      ],
      testID: "update-callout",
    };
  }

  const actions: UpdateCalloutActionDescriptor[] = [];
  if (isInstalling) {
    actions.push({
      role: "install",
      label: i18n.t("desktop.updates.callout.installingAction"),
      variant: "primary",
      disabled: true,
    });
  } else {
    actions.push({
      role: "later",
      label: i18n.t("desktop.updates.callout.later"),
      variant: "secondary",
    });
    actions.push({
      role: "install",
      label: input.availableUpdate?.readyToInstall
        ? i18n.t("desktop.updates.callout.restartToUpdate")
        : i18n.t("desktop.updates.callout.downloadAndRestart"),
      variant: "primary",
    });
  }

  return {
    id: "desktop-update",
    dismissalKey,
    priority: 200,
    title,
    body,
    showGiftIcon: isAvailable,
    variant: isError ? "error" : "default",
    actions,
    testID: "update-callout",
  };
}
