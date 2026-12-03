import { describe, expect, it } from "vitest";
import type { AppUpdateService } from "./app-update-service.js";
import {
  createDistributionAwareAppUpdateService,
  SELF_HOSTED_UPDATE_UNAVAILABLE_MESSAGE,
} from "./distribution-update-service.js";

function recordingUpdateService() {
  const calls = { check: 0, install: 0, quit: 0, beforeQuit: 0 };
  const service: AppUpdateService = {
    checkForAppUpdate: async ({ currentVersion }) => {
      calls.check += 1;
      return {
        hasUpdate: false,
        readyToInstall: false,
        currentVersion,
        latestVersion: currentVersion,
        body: null,
        date: null,
        errorMessage: null,
      };
    },
    downloadAndInstallUpdate: async ({ currentVersion }, onBeforeQuit) => {
      calls.install += 1;
      if (onBeforeQuit) {
        calls.beforeQuit += 1;
        await onBeforeQuit();
      }
      return { installed: true, version: currentVersion, message: "installed" };
    },
    installUpdateOnQuit: async () => {
      calls.quit += 1;
      return true;
    },
  };
  return { calls, service };
}

describe("distribution update boundary", () => {
  it("returns local unavailable results without invoking official update operations", async () => {
    const recording = recordingUpdateService();
    const service = createDistributionAwareAppUpdateService({
      officialUpdater: () => false,
      delegate: recording.service,
    });

    await expect(
      service.checkForAppUpdate({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        intent: "manual",
      }),
    ).resolves.toMatchObject({
      hasUpdate: false,
      latestVersion: "1.2.3",
      errorMessage: SELF_HOSTED_UPDATE_UNAVAILABLE_MESSAGE,
    });
    await expect(
      service.downloadAndInstallUpdate(
        { currentVersion: "1.2.3", releaseChannel: "stable" },
        async () => {
          recording.calls.beforeQuit += 1;
        },
      ),
    ).resolves.toEqual({
      installed: false,
      version: "1.2.3",
      message: SELF_HOSTED_UPDATE_UNAVAILABLE_MESSAGE,
    });
    await expect(
      service.installUpdateOnQuit({
        currentVersion: "1.2.3",
        releaseChannel: "stable",
        signal: new AbortController().signal,
      }),
    ).resolves.toBe(false);
    expect(recording.calls).toEqual({ check: 0, install: 0, quit: 0, beforeQuit: 0 });
  });

  it("delegates all operations for the official distribution", async () => {
    const recording = recordingUpdateService();
    const service = createDistributionAwareAppUpdateService({
      officialUpdater: () => true,
      delegate: recording.service,
    });

    await service.checkForAppUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      intent: "automatic",
    });
    await service.downloadAndInstallUpdate({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
    });
    await service.installUpdateOnQuit({
      currentVersion: "1.2.3",
      releaseChannel: "stable",
      signal: new AbortController().signal,
    });

    expect(recording.calls).toMatchObject({ check: 1, install: 1, quit: 1 });
  });
});
