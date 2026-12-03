const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { WebSocket } = require("ws");
const asar = require("@electron/asar");
const { smokePackagedDesktopApp } = require("./packaged-app-smoke.js");
const { createLocalOwnerFixture, checkLocalOwnerPage } = require("./local-owner-upgrade.cjs");
const exec = promisify(execFile);

async function smokePackagedLocalControl({ appPath }) {
  const evidence =
    process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR ||
    fs.mkdtempSync(path.join(os.tmpdir(), "software-factory-local-control-evidence-"));
  fs.mkdirSync(evidence, { recursive: true });
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "software-factory-local-control-"));
  const fixture = createLocalOwnerFixture(fixtureRoot);
  const owner = {
    uid: "retained-pre-firebase-owner",
    email: null,
    setAt: new Date().toISOString(),
  };
  const summary = {
    appPath,
    modelInference: false,
    guiIsolation:
      "current login; temporary app/daemon data; random ports; OS protocol registration disabled",
    passed: false,
  };
  try {
    const files = asar.listPackage(path.join(appPath, "Contents/Resources/app.asar"));
    assert(
      !files.some((file) => /[/\\]node_modules[/\\](firebase|@firebase)([/\\]|$)/.test(file)),
      "Firebase SDK must not be packaged",
    );
    summary.firebaseSdkPackaged = false;
    await smokePackagedDesktopApp({
      appPath,
      skipFactorySmoke: true,
      async prepareDaemon({ env }) {
        assert.notEqual(Number(env.OPENKALS_LISTEN.split(":").at(-1)), 6767);
        fs.writeFileSync(
          path.join(env.OPENKALS_HOME, "people.json"),
          JSON.stringify({ version: 1, owner, blocked: [] }),
        );
      },
      async additionalSmoke({ env, page, serverId }) {
        const cli = path.join(appPath, "Contents/Resources/bin/openkals");
        await exec(
          cli,
          ["plugin", "install", fixture.directory, "--host", env.OPENKALS_LISTEN, "--json"],
          { env, timeout: 30_000 },
        );
        for (const [layout, width, height] of [
          ["desktop", 1280, 900],
          ["compact", 390, 844],
        ]) {
          await page.setViewportSize({ width, height });
          summary[layout] = await checkLocalOwnerPage(page, serverId);
          await page.screenshot({ path: path.join(evidence, `local-owner-${layout}.png`) });
        }
        const retained = JSON.parse(
          fs.readFileSync(path.join(env.OPENKALS_HOME, "people.json"), "utf8"),
        );
        assert.deepEqual(retained.owner, owner);
        summary.ownerPreserved = true;
        const { DaemonClient } = await import("../../client/dist/daemon-client.js");
        const browser = new DaemonClient({
          url: `ws://${env.OPENKALS_LISTEN}/ws`,
          clientId: "unapproved-browser-regression",
          reconnect: { enabled: false },
          webSocketFactory: (url, options) =>
            new WebSocket(url, options?.protocols, { origin: "openkals://app" }),
        });
        try {
          await browser.connect();
          assert.equal((await browser.getSteering()).access.status, "pending");
          await assert.rejects(
            browser.sendMessage("no-agent", "Unapproved message"),
            (error) => error.code === "steer_pending_approval",
          );
          summary.unapprovedBrowserBlocked = true;
        } finally {
          await browser.close();
        }
        summary.daemonListen = env.OPENKALS_LISTEN;
      },
    });
    summary.passed = true;
    console.log(
      "Signed-app local control passed in desktop and compact layouts; retained owner preserved, unapproved browser blocked, Firebase SDK absent. No model inference.",
    );
  } catch (error) {
    summary.error = String(error.stack || error);
    throw error;
  } finally {
    fs.writeFileSync(
      path.join(evidence, "local-control-smoke.json"),
      JSON.stringify(summary, null, 2) + "\n",
    );
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

module.exports = { smokePackagedLocalControl };
