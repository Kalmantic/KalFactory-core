import {
  rolloutManifestSchema,
  shouldAdmitAppUpdate,
  type AppReleaseChannel,
  type AppUpdateCheckIntent,
} from "./app-update-rollout.js";

export interface AppUpdateCheckResult {
  hasUpdate: boolean;
  readyToInstall: boolean;
  currentVersion: string;
  latestVersion: string;
  body: string | null;
  date: string | null;
  errorMessage: string | null;
}

export interface AppUpdateInstallResult {
  installed: boolean;
  version: string | null;
  message: string;
}

export interface RuntimeUpdateInfo {
  version: string;
  releaseNotes?: unknown;
  releaseDate?: unknown;
  rolloutHours?: unknown;
}

export interface RuntimeUpdateCheckResult {
  isUpdateAvailable: boolean;
  updateInfo: RuntimeUpdateInfo;
}

export interface AppUpdateRuntimeConfiguration {
  releaseChannel: AppReleaseChannel;
  shouldAdmitUpdate(info: RuntimeUpdateInfo): boolean | Promise<boolean>;
  onUpdateAvailable(info: RuntimeUpdateInfo): void;
  onUpdateDownloaded(info: RuntimeUpdateInfo): void;
  onUpdateNotAvailable(): void;
  onError(error: unknown): void;
}

export interface AppUpdateRuntime {
  configure(input: AppUpdateRuntimeConfiguration): void;
  checkForUpdates(): Promise<RuntimeUpdateCheckResult | null>;
  downloadUpdate(signal?: AbortSignal): Promise<unknown>;
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void;
}

/** Main-process authorization lease used to bind checks and installs to one account. */
export interface AppUpdateAuthorizationLease {
  signal: AbortSignal;
  isCurrent(): boolean;
}

export interface AppUpdateService {
  checkForAppUpdate(input: {
    currentVersion: string;
    releaseChannel: AppReleaseChannel;
    intent: AppUpdateCheckIntent;
  }): Promise<AppUpdateCheckResult>;
  downloadAndInstallUpdate(
    input: {
      currentVersion: string;
      releaseChannel: AppReleaseChannel;
    },
    onBeforeQuit?: () => Promise<void>,
  ): Promise<AppUpdateInstallResult>;
  installUpdateOnQuit(input: {
    currentVersion: string;
    releaseChannel: AppReleaseChannel;
    signal: AbortSignal;
  }): Promise<boolean>;
}

export interface AppUpdateServiceDeps {
  runtime: AppUpdateRuntime;
  isPackaged(): boolean;
  now(): number;
  bucket(): Promise<number>;
  /** Refreshes and applies main-process-only update authorization. */
  prepareRuntime?(input: {
    releaseChannel: AppReleaseChannel;
    intent: AppUpdateCheckIntent;
  }): Promise<AppUpdateAuthorizationLease | void>;
  reportCheckError?(error: unknown): void;
  reportRuntimeError?(error: unknown): void;
  reportInstallError?(message: string): void;
}

function buildCheckResult(input: {
  currentVersion: string;
  hasUpdate: boolean;
  readyToInstall: boolean;
  info?: RuntimeUpdateInfo | null;
  errorMessage?: string | null;
}): AppUpdateCheckResult {
  const { currentVersion, hasUpdate, readyToInstall, info, errorMessage = null } = input;

  return {
    hasUpdate,
    readyToInstall,
    currentVersion,
    latestVersion: info?.version ?? currentVersion,
    body: typeof info?.releaseNotes === "string" ? info.releaseNotes : null,
    date: typeof info?.releaseDate === "string" ? info.releaseDate : null,
    errorMessage,
  };
}

async function performQuitAndInstall(
  runtime: AppUpdateRuntime,
  input: {
    onBeforeQuit?: () => Promise<void>;
    restart: boolean;
    canProceed?: () => boolean;
  },
): Promise<boolean> {
  const { onBeforeQuit, restart } = input;
  if (input.canProceed && !input.canProceed()) return false;
  if (onBeforeQuit) await onBeforeQuit();
  if (input.canProceed && !input.canProceed()) return false;
  runtime.quitAndInstall(/* isSilent */ !restart, /* isForceRunAfter */ restart);
  return true;
}

const SAFE_UPDATE_TRANSPORT_FAILURE = "Unable to contact the update service.";

/** Renderer-facing update failures must not expose provider credentials. */
export function getSafeAppUpdateErrorMessage(error: unknown): string {
  const message =
    error instanceof Error && typeof error.message === "string" ? error.message : String(error);
  if (
    /["']?(?:authorization|idtoken|access[_-]?token|refresh[_-]?token)["']?\s*[:=]/i.test(
      message,
    ) ||
    /firebase\s+[A-Za-z0-9._~-]+/i.test(message) ||
    /https:\/\/storage\.googleapis\.com\/[^\s]*\?/i.test(message) ||
    /[?&]X-Goog-(?:Credential|Signature)=/i.test(message)
  ) {
    return SAFE_UPDATE_TRANSPORT_FAILURE;
  }
  return message;
}

function buildDeferredInstallResult(currentVersion: string): AppUpdateInstallResult {
  return {
    installed: false,
    version: currentVersion,
    message: "Update download was cancelled. Restart to update when you are ready.",
  };
}

function combineAbortSignals(...signals: Array<AbortSignal | undefined>): {
  signal: AbortSignal | undefined;
  dispose(): void;
} {
  const activeSignals = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  if (activeSignals.length < 2) return { signal: activeSignals[0], dispose: () => undefined };

  const controller = new AbortController();
  const abort = () => controller.abort();
  if (activeSignals.some((signal) => signal.aborted)) {
    controller.abort();
    return { signal: controller.signal, dispose: () => undefined };
  }
  for (const signal of activeSignals) signal.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      for (const signal of activeSignals) signal.removeEventListener("abort", abort);
    },
  };
}

async function downloadUpdateWithSignals(
  runtime: AppUpdateRuntime,
  signal: AbortSignal | undefined,
  authorizationSignal: AbortSignal | undefined,
): Promise<void> {
  const combinedSignal = combineAbortSignals(signal, authorizationSignal);
  try {
    await runtime.downloadUpdate(combinedSignal.signal);
  } finally {
    combinedSignal.dispose();
  }
}

export function createAppUpdateService(deps: AppUpdateServiceDeps): AppUpdateService {
  let cachedUpdateInfo: RuntimeUpdateInfo | null = null;
  let downloadedUpdateVersion: string | null = null;
  let configuredReleaseChannel: AppReleaseChannel | null = null;
  let preparationError: { version: string; message: string } | null = null;
  let preparingUpdateVersion: string | null = null;
  let authorizationLease: AppUpdateAuthorizationLease | null = null;
  let checkQueue: Promise<void> = Promise.resolve();

  function isReadyToInstallVersion(version: string): boolean {
    return downloadedUpdateVersion === version;
  }

  function clearUpdateState(): void {
    cachedUpdateInfo = null;
    downloadedUpdateVersion = null;
    preparationError = null;
    preparingUpdateVersion = null;
  }

  function hasCurrentAuthorization(): boolean {
    return authorizationLease?.isCurrent() ?? true;
  }

  function canContinueUpdate(signal?: AbortSignal): boolean {
    return !signal?.aborted && hasCurrentAuthorization();
  }

  function shouldRetryDownload(
    attemptedVersion: string,
    readyVersion: string,
    signal?: AbortSignal,
  ): boolean {
    return (
      attemptedVersion !== readyVersion &&
      cachedUpdateInfo?.version === readyVersion &&
      !signal?.aborted
    );
  }

  function shouldMarkDownloadReady(attemptedVersion: string, readyVersion: string): boolean {
    return attemptedVersion === readyVersion && !isReadyToInstallVersion(readyVersion);
  }

  function configureRuntime(releaseChannel: AppReleaseChannel, intent: AppUpdateCheckIntent): void {
    if (configuredReleaseChannel !== releaseChannel) {
      clearUpdateState();
      configuredReleaseChannel = releaseChannel;
    }

    deps.runtime.configure({
      releaseChannel,
      shouldAdmitUpdate: async (info) => {
        const parsed = rolloutManifestSchema.parse(info);
        return shouldAdmitAppUpdate({
          channel: releaseChannel,
          intent,
          rolloutHours: parsed.rolloutHours,
          releaseDate: parsed.releaseDate,
          now: deps.now(),
          bucket: await deps.bucket(),
        });
      },
      onUpdateAvailable(info) {
        if (!hasCurrentAuthorization()) {
          clearUpdateState();
          return;
        }
        const alreadyReady = downloadedUpdateVersion === info.version;
        cachedUpdateInfo = info;
        downloadedUpdateVersion = alreadyReady ? info.version : null;
        if (!alreadyReady && preparingUpdateVersion === null) {
          preparingUpdateVersion = info.version;
        }
      },
      onUpdateDownloaded(info) {
        if (!hasCurrentAuthorization()) {
          clearUpdateState();
          return;
        }
        // A superseded download can finish after a newer manifest check. Keep
        // the validated manifest as the install target in that case.
        cachedUpdateInfo ??= info;
        downloadedUpdateVersion = info.version;
        if (preparingUpdateVersion === info.version) {
          preparingUpdateVersion = null;
        }
        if (preparationError?.version === info.version) {
          preparationError = null;
        }
      },
      onUpdateNotAvailable() {
        clearUpdateState();
      },
      onError(error) {
        if (preparingUpdateVersion) {
          preparationError = {
            version: preparingUpdateVersion,
            message: getSafeAppUpdateErrorMessage(error),
          };
          preparingUpdateVersion = null;
        }
        deps.reportRuntimeError?.(new Error(getSafeAppUpdateErrorMessage(error)));
      },
    });
  }

  function runUpdateExclusively<T>(operation: () => Promise<T>): Promise<T> {
    const result = checkQueue.then(operation, operation);
    checkQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function checkForAppUpdateInsideQueue({
    currentVersion,
    releaseChannel,
    intent,
  }: {
    currentVersion: string;
    releaseChannel: AppReleaseChannel;
    intent: AppUpdateCheckIntent;
  }): Promise<AppUpdateCheckResult> {
    if (!deps.isPackaged()) {
      return buildCheckResult({
        currentVersion,
        hasUpdate: false,
        readyToInstall: false,
      });
    }

    try {
      authorizationLease = null;
      if (deps.prepareRuntime) {
        const lease = await deps.prepareRuntime({ releaseChannel, intent });
        authorizationLease = lease ?? null;
        if (!hasCurrentAuthorization()) {
          clearUpdateState();
          throw new Error("Update authorization changed. Check again.");
        }
      }
      configureRuntime(releaseChannel, intent);
      const result = await deps.runtime.checkForUpdates();
      if (!hasCurrentAuthorization()) {
        clearUpdateState();
        throw new Error("Update authorization changed. Check again.");
      }
      if (!result || !result.updateInfo || !result.isUpdateAvailable) {
        clearUpdateState();
        return buildCheckResult({
          currentVersion,
          hasUpdate: false,
          readyToInstall: false,
        });
      }

      const info = result.updateInfo;
      const latestVersion = info.version;
      const hasUpdate = latestVersion !== currentVersion;

      if (hasUpdate) {
        cachedUpdateInfo = info;
        const errorMessage =
          preparationError?.version === latestVersion ? preparationError.message : null;
        if (!errorMessage) {
          preparationError = null;
        }
        return buildCheckResult({
          currentVersion,
          hasUpdate: true,
          readyToInstall: isReadyToInstallVersion(latestVersion),
          info,
          errorMessage,
        });
      }

      clearUpdateState();
      return buildCheckResult({
        currentVersion,
        hasUpdate: false,
        readyToInstall: false,
      });
    } catch (error) {
      const message = getSafeAppUpdateErrorMessage(error);
      deps.reportCheckError?.(new Error(message));
      return buildCheckResult({
        currentVersion,
        hasUpdate: false,
        readyToInstall: false,
        errorMessage: message,
      });
    }
  }

  async function checkForAppUpdate(input: {
    currentVersion: string;
    releaseChannel: AppReleaseChannel;
    intent: AppUpdateCheckIntent;
  }): Promise<AppUpdateCheckResult> {
    return runUpdateExclusively(() => checkForAppUpdateInsideQueue(input));
  }

  async function downloadAndInstallUpdate(
    {
      currentVersion,
      releaseChannel,
    }: {
      currentVersion: string;
      releaseChannel: AppReleaseChannel;
    },
    onBeforeQuit?: () => Promise<void>,
  ): Promise<AppUpdateInstallResult> {
    if (!deps.isPackaged()) {
      return {
        installed: false,
        version: currentVersion,
        message: "Auto-update is not available in development mode.",
      };
    }

    return runUpdateExclusively(async () => {
      const check = await checkForAppUpdateInsideQueue({
        currentVersion,
        releaseChannel,
        intent: "manual",
      });
      if (!check.hasUpdate) {
        return {
          installed: false,
          version: currentVersion,
          message: check.errorMessage ?? "No update available.",
        };
      }

      // The fresh manual check directly above configured the provider that
      // owns this download. Replacing its feed after that check would not
      // replace electron-updater's retained provider/token.
      return installCachedUpdate(currentVersion, { onBeforeQuit, restart: true });
    });
  }

  async function ensureUpdateDownloaded(
    readyVersion: string,
    signal?: AbortSignal,
  ): Promise<"ready" | "aborted" | "superseded"> {
    while (!isReadyToInstallVersion(readyVersion)) {
      if (!canContinueUpdate(signal)) {
        clearUpdateState();
        return "aborted";
      }
      if (cachedUpdateInfo?.version !== readyVersion) return "superseded";

      const attemptedVersion: string = preparingUpdateVersion ?? readyVersion;
      preparingUpdateVersion ??= readyVersion;
      try {
        await downloadUpdateWithSignals(deps.runtime, signal, authorizationLease?.signal);
      } catch (error) {
        if (!canContinueUpdate(signal)) {
          clearUpdateState();
          return "aborted";
        }
        if (shouldRetryDownload(attemptedVersion, readyVersion, signal)) {
          continue;
        }
        throw error;
      }

      if (!canContinueUpdate(signal)) {
        clearUpdateState();
        return "aborted";
      }

      // electron-updater can return an older, already-running download. Its
      // event clears that version, then the next iteration starts the newly
      // validated release instead of treating the stale artifact as ready.
      if (shouldMarkDownloadReady(attemptedVersion, readyVersion)) {
        downloadedUpdateVersion = readyVersion;
        preparingUpdateVersion = null;
      }
    }

    return canContinueUpdate(signal) ? "ready" : "aborted";
  }

  async function installCachedUpdate(
    currentVersion: string,
    {
      onBeforeQuit,
      signal,
      restart,
    }: {
      onBeforeQuit?: () => Promise<void>;
      signal?: AbortSignal;
      restart: boolean;
    },
  ): Promise<AppUpdateInstallResult> {
    if (!cachedUpdateInfo) {
      return {
        installed: false,
        version: currentVersion,
        message: "No update available. Check for updates first.",
      };
    }

    const readyVersion = cachedUpdateInfo.version;
    if (signal?.aborted || !hasCurrentAuthorization()) {
      return buildDeferredInstallResult(currentVersion);
    }

    if (isReadyToInstallVersion(readyVersion)) {
      const installed = await performQuitAndInstall(deps.runtime, {
        onBeforeQuit,
        restart,
        canProceed: () => !signal?.aborted && hasCurrentAuthorization(),
      });
      if (!installed) return buildDeferredInstallResult(currentVersion);
      return {
        installed: true,
        version: readyVersion,
        message: "Update downloaded. The app will restart shortly.",
      };
    }

    try {
      const preparation = await ensureUpdateDownloaded(readyVersion, signal);
      if (preparation === "aborted") {
        return buildDeferredInstallResult(currentVersion);
      }
      if (preparation === "superseded") {
        return {
          installed: false,
          version: currentVersion,
          message: "A newer update was found. Check again to download it.",
        };
      }
      if (signal?.aborted || !hasCurrentAuthorization()) {
        return buildDeferredInstallResult(currentVersion);
      }
      const installed = await performQuitAndInstall(deps.runtime, {
        onBeforeQuit,
        restart,
        canProceed: () => !signal?.aborted && hasCurrentAuthorization(),
      });
      if (!installed) return buildDeferredInstallResult(currentVersion);

      return {
        installed: true,
        version: readyVersion,
        message: "Update downloaded. The app will restart shortly.",
      };
    } catch (error) {
      const message = getSafeAppUpdateErrorMessage(error);
      deps.reportInstallError?.(message);
      return {
        installed: false,
        version: currentVersion,
        message: `Update failed: ${message}`,
      };
    }
  }

  async function installUpdateOnQuit({
    currentVersion,
    releaseChannel,
    signal,
  }: {
    currentVersion: string;
    releaseChannel: AppReleaseChannel;
    signal: AbortSignal;
  }): Promise<boolean> {
    if (!deps.isPackaged() || !downloadedUpdateVersion) {
      return false;
    }

    return runUpdateExclusively(async () => {
      const check = await checkForAppUpdateInsideQueue({
        currentVersion,
        releaseChannel,
        intent: "automatic",
      });
      if (signal.aborted || !check.hasUpdate) {
        return false;
      }

      const result = await installCachedUpdate(currentVersion, { signal, restart: false });
      return result.installed;
    });
  }

  return {
    checkForAppUpdate,
    downloadAndInstallUpdate,
    installUpdateOnQuit,
  };
}
