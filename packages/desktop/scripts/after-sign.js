const { smokePackagedDesktopApp } = require("../e2e/packaged-app-smoke.js");
const { resolvePackagedMacAppPath } = require("./packaged-app-path.cjs");
const { verifySignedBundledOpenWiki } = require("./bundled-openwiki-native.cjs");

function createAfterSignHandler({
  verifySigned = verifySignedBundledOpenWiki,
  smoke = smokePackagedDesktopApp,
  env = process.env,
} = {}) {
  return async function afterSign(context) {
    if (context.electronPlatformName !== "darwin") return;
    // This read-only native gate is mandatory and runs only once signing is
    // complete. The GUI smoke opt-in must never bypass native verification.
    await verifySigned(context);
    if (env.OPENKALS_DESKTOP_SMOKE !== "1") return;
    await smoke({ appPath: resolvePackagedMacAppPath(context) });
  };
}

exports.createAfterSignHandler = createAfterSignHandler;
exports.default = createAfterSignHandler();
