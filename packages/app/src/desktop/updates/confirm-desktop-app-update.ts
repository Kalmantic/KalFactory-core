import type { TFunction } from "i18next";
import { confirmDialog } from "@/utils/confirm-dialog";

export function requestDesktopAppUpdateInstall(input: {
  t: TFunction;
  installUpdate(): Promise<unknown>;
  onConfirmationError(error: unknown): void;
}): void {
  void confirmDialog({
    title: input.t("settings.about.updates.installTitle"),
    message: input.t("settings.about.updates.installMessage"),
    confirmLabel: input.t("settings.about.updates.installConfirm"),
    cancelLabel: input.t("common.actions.cancel"),
  })
    .then((confirmed) => (confirmed ? input.installUpdate() : undefined))
    .catch(input.onConfirmationError);
}
