import { describe, expect, it, vi } from "vitest";

const { confirmDialogMock } = vi.hoisted(() => ({ confirmDialogMock: vi.fn() }));

vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: confirmDialogMock }));

import { requestDesktopAppUpdateInstall } from "./confirm-desktop-app-update";

const t = ((key: string) => key) as never;

describe("requestDesktopAppUpdateInstall", () => {
  it("does not install when the restart confirmation is dismissed", async () => {
    confirmDialogMock.mockResolvedValueOnce(false);
    const installUpdate = vi.fn();

    requestDesktopAppUpdateInstall({
      t,
      installUpdate,
      onConfirmationError: vi.fn(),
    });
    await Promise.resolve();

    expect(installUpdate).not.toHaveBeenCalled();
  });

  it("downloads only after explicit confirmation", async () => {
    confirmDialogMock.mockResolvedValueOnce(true);
    const installUpdate = vi.fn().mockResolvedValue(undefined);

    requestDesktopAppUpdateInstall({
      t,
      installUpdate,
      onConfirmationError: vi.fn(),
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(installUpdate).toHaveBeenCalledOnce();
  });
});
