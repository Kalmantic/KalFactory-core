import type {
  AppUpdateCheckResult,
  AppUpdateInstallResult,
  AppUpdateService,
} from "./app-update-service.js";

export const SELF_HOSTED_UPDATE_UNAVAILABLE_MESSAGE =
  "Configure your own update feed or install a new build manually.";

export function createDistributionAwareAppUpdateService(input: {
  officialUpdater(): boolean;
  delegate: AppUpdateService;
}): AppUpdateService {
  return {
    checkForAppUpdate: async (request): Promise<AppUpdateCheckResult> => {
      if (!input.officialUpdater()) {
        return {
          hasUpdate: false,
          readyToInstall: false,
          currentVersion: request.currentVersion,
          latestVersion: request.currentVersion,
          body: null,
          date: null,
          errorMessage: SELF_HOSTED_UPDATE_UNAVAILABLE_MESSAGE,
        };
      }
      return input.delegate.checkForAppUpdate(request);
    },
    downloadAndInstallUpdate: async (request, onBeforeQuit): Promise<AppUpdateInstallResult> => {
      if (!input.officialUpdater()) {
        return {
          installed: false,
          version: request.currentVersion,
          message: SELF_HOSTED_UPDATE_UNAVAILABLE_MESSAGE,
        };
      }
      return input.delegate.downloadAndInstallUpdate(request, onBeforeQuit);
    },
    installUpdateOnQuit: async (request): Promise<boolean> => {
      if (!input.officialUpdater()) return false;
      return input.delegate.installUpdateOnQuit(request);
    },
  };
}
