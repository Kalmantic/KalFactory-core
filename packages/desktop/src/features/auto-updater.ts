import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { app } from "electron";
import { CancellationToken, UUID } from "builder-util-runtime";
import { autoUpdater } from "electron-updater";
import {
  createAppUpdateService,
  type AppUpdateCheckResult,
  type AppUpdateInstallResult,
  type AppUpdateRuntime,
  type AppUpdateRuntimeConfiguration,
  type RuntimeUpdateCheckResult,
  type RuntimeUpdateInfo,
  getSafeAppUpdateErrorMessage,
} from "./app-update-service.js";
import { configuredUpdateFeed, isAllowedSelfHostedUpdateUrl } from "./self-hosted-update-feed.js";
import {
  bucketFromStagingUserId,
  rolloutManifestSchema,
  shouldAdmitAppUpdate,
  type AppReleaseChannel,
  type AppUpdateCheckIntent,
} from "./app-update-rollout.js";
import { createDistributionAwareAppUpdateService } from "./distribution-update-service.js";

export {
  bucketFromStagingUserId,
  rolloutManifestSchema,
  shouldAdmitAppUpdate,
  type AppReleaseChannel,
  type AppUpdateCheckIntent,
  type AppUpdateCheckResult,
  type AppUpdateInstallResult,
};

let cachedStagingUserIdPromise: Promise<string> | null = null;

const UPDATE_CHANNEL_NOT_PUBLISHED_CODE = "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND";

function safeUpdaterError(error: unknown): string {
  return getSafeAppUpdateErrorMessage(error);
}

function isUpdateChannelNotPublished(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === UPDATE_CHANNEL_NOT_PUBLISHED_CODE
  );
}

export function withoutUpdateAuthorization(
  url: string,
  requestHeaders: Record<string, string>,
): Record<string, string> {
  void url;
  return Object.fromEntries(
    Object.entries(requestHeaders).filter(([name]) => name.toLowerCase() !== "authorization"),
  );
}

export function isAllowedUpdateRequest(method: string, url: string): boolean {
  return method === "GET" && isAllowedSelfHostedUpdateUrl(url);
}

export function shouldAdmitToRollout(args: {
  channel: AppReleaseChannel;
  rolloutHours: number | undefined;
  releaseDate: string | undefined;
  now: number;
  bucket: number;
}): boolean {
  return shouldAdmitAppUpdate({ ...args, intent: "automatic" });
}

export async function resolveStagingUserId(filePath: string): Promise<string> {
  try {
    const id = (await readFile(filePath, "utf8")).trim();
    if (UUID.check(id)) {
      return id;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn(`[auto-updater] Couldn't read staging user ID, creating a blank one: ${error}`);
    }
  }

  const id = UUID.v5(randomBytes(4096), UUID.OID);

  try {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, id);
  } catch (error) {
    console.warn(`[auto-updater] Couldn't write out staging user ID: ${error}`);
  }

  return id;
}

export function getStagingUserId(): Promise<string> {
  if (cachedStagingUserIdPromise == null) {
    cachedStagingUserIdPromise = resolveStagingUserId(
      path.join(app.getPath("userData"), ".updaterId"),
    );
  }
  return cachedStagingUserIdPromise;
}

export function shouldInstallAppUpdateOnQuit(input: {
  platform: NodeJS.Platform;
  isAppImage: boolean;
}): boolean {
  if (input.platform === "darwin") return false;
  // AppImage's no-relaunch install path blocks while launching the replacement
  // binary, which can hang after the running file has already been replaced.
  return !(input.platform === "linux" && input.isAppImage);
}

class ElectronAppUpdateRuntime implements AppUpdateRuntime {
  private configured = false;
  private currentConfiguration: AppUpdateRuntimeConfiguration | null = null;

  configureFeed(): void {
    const feed = configuredUpdateFeed();
    if (!feed)
      throw new Error("Configure SOFTWARE_FACTORY_UPDATE_URL to use your own update server.");
    autoUpdater.requestHeaders = null;
    autoUpdater.setFeedURL({ provider: "generic", url: feed.href });
  }

  configure(input: AppUpdateRuntimeConfiguration): void {
    this.currentConfiguration = input;
    // Downloads use only the explicitly configured self-hosted feed.
    autoUpdater.autoDownload = process.platform !== "darwin";
    autoUpdater.autoRunAppAfterInstall = true;
    // Updates only install from an explicit renderer confirmation. The updater's
    // own quit hook must stay disabled as well as our application quit path.
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.disableDifferentialDownload = process.platform === "darwin";
    autoUpdater.allowPrerelease = input.releaseChannel === "beta";
    autoUpdater.channel = input.releaseChannel === "beta" ? "beta" : "latest";
    autoUpdater.allowDowngrade = false;
    autoUpdater.isUserWithinRollout = async (info) => {
      const configuration = this.currentConfiguration;
      if (!configuration) return false;
      try {
        return await configuration.shouldAdmitUpdate(info as RuntimeUpdateInfo);
      } catch {
        return false;
      }
    };

    if (this.configured) return;
    this.configured = true;

    if (process.platform === "darwin") {
      autoUpdater.netSession.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: !isAllowedUpdateRequest(details.method, details.url) });
      });
      autoUpdater.netSession.webRequest.onBeforeSendHeaders((details, callback) => {
        callback({
          cancel: !isAllowedUpdateRequest(details.method, details.url),
          requestHeaders: withoutUpdateAuthorization(details.url, details.requestHeaders),
        });
      });
    }

    // electron-updater logs every emitted error before consumers can classify it.
    // openKals reports genuine check, runtime, and install failures through the
    // callbacks below, so leave internal error logging disabled to avoid both
    // duplicate logs and expected missing-channel noise.
    const updaterLogger = autoUpdater.logger;
    autoUpdater.logger =
      process.platform === "darwin"
        ? {
            debug: () => undefined,
            error: () => undefined,
            info: () => undefined,
            warn: () => undefined,
          }
        : {
            debug: updaterLogger?.debug ? (message) => updaterLogger.debug?.(message) : undefined,
            error: () => undefined,
            info: (message) => updaterLogger?.info(message),
            warn: (message) => updaterLogger?.warn(message),
          };

    autoUpdater.on("update-available", (info) => {
      this.currentConfiguration?.onUpdateAvailable(info as RuntimeUpdateInfo);
    });
    autoUpdater.on("update-downloaded", (info) => {
      this.currentConfiguration?.onUpdateDownloaded(info as RuntimeUpdateInfo);
    });
    autoUpdater.on("update-not-available", () => {
      this.currentConfiguration?.onUpdateNotAvailable();
    });
    autoUpdater.on("error", (error) => {
      if (isUpdateChannelNotPublished(error)) return;
      this.currentConfiguration?.onError(error);
    });
  }

  async checkForUpdates(): Promise<RuntimeUpdateCheckResult | null> {
    try {
      const result = await autoUpdater.checkForUpdates();
      if (!result) return null;
      return {
        isUpdateAvailable: result.isUpdateAvailable,
        updateInfo: result.updateInfo as RuntimeUpdateInfo,
      };
    } catch (error) {
      if (isUpdateChannelNotPublished(error)) return null;
      throw error;
    }
  }

  downloadUpdate(signal?: AbortSignal): Promise<unknown> {
    const cancellationToken = new CancellationToken();
    if (signal?.aborted) cancellationToken.cancel();
    const onAbort = () => cancellationToken.cancel();
    signal?.addEventListener("abort", onAbort, { once: true });
    return autoUpdater.downloadUpdate(cancellationToken).finally(() => {
      signal?.removeEventListener("abort", onAbort);
      cancellationToken.dispose();
    });
  }

  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void {
    autoUpdater.autoRunAppAfterInstall = isForceRunAfter;
    autoUpdater.quitAndInstall(isSilent, isForceRunAfter);
  }
}

const electronRuntime = new ElectronAppUpdateRuntime();

const appUpdateService = createAppUpdateService({
  runtime: electronRuntime,
  isPackaged: () => app.isPackaged,
  now: () => Date.now(),
  bucket: async () => bucketFromStagingUserId(await getStagingUserId()),
  prepareRuntime: async () => {
    electronRuntime.configureFeed();
  },
  reportCheckError: (error) => {
    console.error("[auto-updater] Failed to check for updates:", safeUpdaterError(error));
  },
  reportRuntimeError: (error) => {
    console.error("[auto-updater] Updater event failed:", safeUpdaterError(error));
  },
  reportInstallError: (message) => {
    console.error("[auto-updater] Failed to download/install update:", message);
  },
});

const distributionAwareAppUpdateService = createDistributionAwareAppUpdateService({
  officialUpdater: () => configuredUpdateFeed() !== null,
  delegate: appUpdateService,
});

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function checkForAppUpdate({
  currentVersion,
  releaseChannel,
  intent,
}: {
  currentVersion: string;
  releaseChannel: AppReleaseChannel;
  intent: AppUpdateCheckIntent;
}): Promise<AppUpdateCheckResult> {
  return distributionAwareAppUpdateService.checkForAppUpdate({
    currentVersion,
    releaseChannel,
    intent,
  });
}

export async function downloadAndInstallUpdate(
  {
    currentVersion,
    releaseChannel,
  }: {
    currentVersion: string;
    releaseChannel: AppReleaseChannel;
  },
  onBeforeQuit?: () => Promise<void>,
): Promise<AppUpdateInstallResult> {
  return distributionAwareAppUpdateService.downloadAndInstallUpdate(
    { currentVersion, releaseChannel },
    onBeforeQuit,
  );
}

export async function installAppUpdateOnQuit({
  currentVersion,
  releaseChannel,
  signal,
}: {
  currentVersion: string;
  releaseChannel: AppReleaseChannel;
  signal: AbortSignal;
}): Promise<boolean> {
  if (
    !shouldInstallAppUpdateOnQuit({
      platform: process.platform,
      isAppImage: Boolean(process.env.APPIMAGE),
    })
  ) {
    return false;
  }
  return distributionAwareAppUpdateService.installUpdateOnQuit({
    currentVersion,
    releaseChannel,
    signal,
  });
}
