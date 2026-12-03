const { smokePackagedDesktopApp } = require("../e2e/packaged-app-smoke.js");
const { smokePackagedLocalControl } = require("../e2e/packaged-local-control-smoke.cjs");
const { resolvePackagedMacAppPath } = require("./packaged-app-path.cjs");
const { verifySignedBundledOpenWiki } = require("./bundled-openwiki-native.cjs");

function createAfterSignHandler({
  verifySigned = verifySignedBundledOpenWiki,
  localSmoke = smokePackagedLocalControl,
  smoke = smokePackagedDesktopApp,
  notarize = (input) => require("@electron/notarize").notarize(input),
  env = process.env,
} = {}) {
  return async function afterSign(context) {
    if (context.electronPlatformName !== "darwin") return;
    await verifySigned(context);
    const submitToApple = env.OPENKALS_NOTARIZE === "1";
    if (submitToApple && !env.APPLE_KEYCHAIN_PROFILE?.trim()) {
      throw new Error("APPLE_KEYCHAIN_PROFILE is required for notarization");
    }
    if (
      !submitToApple &&
      env.OPENKALS_CANDIDATE_SMOKE !== "1" &&
      env.OPENKALS_DESKTOP_SMOKE !== "1"
    )
      return;
    const appPath = resolvePackagedMacAppPath(context);
    // electron-builder's built-in notarization precedes afterSign. Keep it disabled:
    // failed signed-app GUI checks must stop the build before any Apple submission.
    if (submitToApple || env.OPENKALS_CANDIDATE_SMOKE === "1") {
      await localSmoke({ appPath });
    }
    if (env.OPENKALS_DESKTOP_SMOKE === "1") {
      await smoke({ appPath });
    }
    if (submitToApple) {
      console.log("Signed-app checks passed; submitting app to Apple for notarization");
      await notarize({ appPath, keychainProfile: env.APPLE_KEYCHAIN_PROFILE });
    }
  };
}

exports.createAfterSignHandler = createAfterSignHandler;
exports.default = createAfterSignHandler();
