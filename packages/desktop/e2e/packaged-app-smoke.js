const { spawn, spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { chromium } = require("playwright");
const { proveManagedOpenWikiRuntime } = require("./packaged-openwiki-runtime.cjs");
const {
  assertPackagedExpoIdentity,
  assertSelfHostedBoundaryResults,
  createPackagedSmokeDaemonConfig,
  isOfficialServiceRequest,
  readPackagedDistribution,
} = require("./packaged-distribution-network.cjs");

// The executable is a technical package identifier. Distribution changes the visible product and
// artifact names, while the existing executable name remains stable.
const EXECUTABLE_NAME = "open-Factory";
const SMOKE_TIMEOUT_MS = 120_000;
const EXIT_TIMEOUT_MS = 10_000;
const TERMINAL_CAPTURE_ATTEMPTS = 20;
const TERMINAL_CAPTURE_INTERVAL_MS = 500;
const REQUIRED_DESKTOP_BRIDGE_KEYS = [
  "platform",
  "accountRequired",
  "invoke",
  "getPendingOpenProject",
  "events",
  "window",
  "dialog",
  "notification",
  "opener",
  "editor",
  "webUtils",
  "menu",
  "browser",
];

function createTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function assertExecutable(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} does not exist: ${filePath}`);
  }
  if (process.platform !== "win32") {
    fs.accessSync(filePath, fs.constants.X_OK);
  }
}

function getExecutablePath(appPath) {
  if (process.platform === "darwin") {
    return path.join(appPath, "Contents", "MacOS", EXECUTABLE_NAME);
  }

  if (process.platform === "win32") {
    return path.join(appPath, `${EXECUTABLE_NAME}.exe`);
  }

  return path.join(appPath, EXECUTABLE_NAME);
}

function getCliShimPath(appPath) {
  if (process.platform === "darwin") {
    return path.join(appPath, "Contents", "Resources", "bin", "openkals");
  }

  if (process.platform === "win32") {
    return path.join(appPath, "resources", "bin", "openkals.cmd");
  }

  return path.join(appPath, "resources", "bin", "openkals");
}

function getMacMainExecutablePath(appPath) {
  return path.join(appPath, "Contents", "MacOS", EXECUTABLE_NAME);
}

function ensureLinuxSandboxPermissions(appPath) {
  if (process.platform !== "linux") {
    return;
  }

  const sandboxPath = path.join(appPath, "chrome-sandbox");
  if (!fs.existsSync(sandboxPath)) {
    throw new Error(`Chromium sandbox helper does not exist: ${sandboxPath}`);
  }

  const hasRequiredPermissions = () => {
    const stat = fs.statSync(sandboxPath);
    return stat.uid === 0 && (stat.mode & 0o7777) === 0o4755;
  };
  if (hasRequiredPermissions()) {
    return;
  }

  const chown = spawnSync("sudo", ["-n", "chown", "root:root", sandboxPath], {
    encoding: "utf8",
  });
  const chmod =
    chown.status === 0
      ? spawnSync("sudo", ["-n", "chmod", "4755", sandboxPath], { encoding: "utf8" })
      : null;
  if (chown.error || chown.status !== 0 || chmod?.error || chmod?.status !== 0) {
    throw new Error(
      `Failed to configure Chromium sandbox helper ${sandboxPath}. Run: sudo chown root:root ${sandboxPath} && sudo chmod 4755 ${sandboxPath}.\n${chown.stderr?.trim() || chmod?.stderr?.trim() || chown.error || chmod?.error || "Permissions remained incorrect."}`,
    );
  }
  if (!hasRequiredPermissions()) {
    throw new Error(`Chromium sandbox helper permissions remained incorrect: ${sandboxPath}`);
  }
}

function getLaunchCommand(executablePath) {
  if (process.platform !== "linux") {
    return {
      command: executablePath,
      args: [],
    };
  }

  return {
    command: "xvfb-run",
    args: ["-a", "--server-args=-screen 0 1280x800x24", executablePath],
  };
}

function shellQuote(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function shellQuoteCliArg(value) {
  if (process.platform === "win32") {
    return `"${String(value).replace(/"/g, '""')}"`;
  }

  return shellQuote(String(value));
}

function getTerminalHookSmokeCommand(marker) {
  if (process.platform === "win32") {
    const script = [
      "& $env:OPENKALS_HOOK_CLI hooks codex Stop",
      "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
      `Write-Output '${marker}'`,
    ].join("; ");
    const encodedScript = Buffer.from(script, "utf16le").toString("base64");
    return `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encodedScript}`;
  }

  return `"$OPENKALS_HOOK_CLI" hooks codex Stop && echo ${marker}`;
}

function getShellCommand(script) {
  if (process.platform === "win32") {
    return {
      command: "cmd.exe",
      args: ["/d", "/c", script],
    };
  }

  return {
    command: "/bin/sh",
    args: ["-lc", script],
  };
}

function createDefaultDaemonEnv(extraEnv) {
  const env = {
    ...process.env,
    ...extraEnv,
  };

  delete env.OPENKALS_HOME;
  delete env.OPENKALS_LISTEN;
  return env;
}

function createIsolatedDesktopEnv({
  home,
  listen,
  userData,
  cdpPort,
  factoryParent,
  requestLedgerProxyUrl,
}) {
  const proxyFlag = requestLedgerProxyUrl ? ` --proxy-server=${requestLedgerProxyUrl}` : "";
  const env = {
    ...process.env,
    OPENKALS_HOME: home,
    OPENKALS_LISTEN: listen,
    OPENKALS_ELECTRON_USER_DATA_DIR: userData,
    OPENKALS_DISABLE_SINGLE_INSTANCE_LOCK: "1",
    OPENKALS_DESKTOP_SMOKE: "1",
    OPENKALS_SMOKE_SKIP_OS_PROTOCOL: "1",
    // Match Playwright's Chromium defaults so an inactive test window keeps painting.
    OPENKALS_ELECTRON_FLAGS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdpPort} --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding${proxyFlag}`,
    OPENFACTORY_SSO_DISABLED: "1",
  };
  if (requestLedgerProxyUrl) {
    env.HTTP_PROXY = requestLedgerProxyUrl;
    env.HTTPS_PROXY = requestLedgerProxyUrl;
    env.NO_PROXY = "127.0.0.1,localhost,::1";
    env.NODE_USE_ENV_PROXY = "1";
  }
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.OPENKALS_DESKTOP_CLI;
  if (factoryParent) {
    env.OPENFACTORY_PARENT = factoryParent;
  }
  return env;
}

async function startRequestLedgerProxy(requests) {
  const record = (method, url, source) => {
    requests.push({ at: new Date().toISOString(), method, url, source });
  };
  const server = http.createServer((request, response) => {
    record(request.method ?? "GET", request.url ?? "", "proxy-http");
    response.writeHead(502, { "content-type": "text/plain" });
    response.end("Packaged self-hosted request ledger blocks external traffic.\n");
  });
  server.on("connect", (request, socket) => {
    record("CONNECT", `https://${request.url ?? ""}/`, "proxy-connect");
    socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
    socket.destroy();
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Packaged request ledger proxy did not bind a TCP port");
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function writePackagedNetworkLedger({ distribution, requests, operations }) {
  const artifactDir = process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR?.trim();
  const forbiddenRequests = requests.filter((request) => isOfficialServiceRequest(request.url));
  const ledger = {
    schemaVersion: 1,
    distribution,
    operations,
    requests,
    forbiddenRequests,
    passed: forbiddenRequests.length === 0,
  };
  if (artifactDir) {
    fs.mkdirSync(artifactDir, { recursive: true });
    fs.writeFileSync(
      path.join(artifactDir, "packaged-network-ledger.json"),
      `${JSON.stringify(ledger, null, 2)}\n`,
    );
  }
  return ledger;
}

async function capturePackagedIdentity({ page, distribution }) {
  if (process.env.OPENKALS_DESKTOP_SMOKE_CAPTURE_IDENTITY !== "1") {
    return;
  }
  const artifactDir = process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR?.trim();
  if (!artifactDir) {
    throw new Error("Packaged identity capture requires an artifact directory");
  }
  const identity = await page.evaluate(() => ({
    title: document.title,
    appleMobileWebAppTitle: document
      .querySelector('meta[name="apple-mobile-web-app-title"]')
      ?.getAttribute("content"),
    rootText: document.querySelector("#root")?.textContent?.trim().slice(0, 4_000) ?? "",
    url: location.href,
  }));
  if (
    identity.title !== distribution.productName ||
    identity.appleMobileWebAppTitle !== distribution.productName
  ) {
    throw new Error(`Packaged renderer identity mismatch: ${JSON.stringify(identity)}`);
  }
  fs.mkdirSync(artifactDir, { recursive: true });
  const screenshotPath = path.join(artifactDir, "packaged-renderer-identity.png");
  const screenshot = await page.screenshot({ path: screenshotPath, fullPage: true });
  fs.writeFileSync(
    path.join(artifactDir, "packaged-renderer-identity.json"),
    `${JSON.stringify(
      {
        distribution,
        ...identity,
        screenshotPath,
        screenshotSha256: createHash("sha256").update(screenshot).digest("hex"),
      },
      null,
      2,
    )}\n`,
  );
}

async function exerciseSelfHostedDistributionBoundary(page) {
  return await page.evaluate(async () => {
    const invoke = window.openkalsDesktop?.invoke;
    if (typeof invoke !== "function") {
      throw new Error("Packaged desktop invoke bridge is unavailable");
    }
    return {
      accountSnapshot: await invoke("get_account_snapshot"),
      googleSignIn: await invoke("sign_in_account_google"),
      hostClaim: await invoke("publish_account_host_claim", {
        url: "openkals://pair#offer=packaged-self-hosted-proof",
        hostname: "packaged-self-hosted-proof",
      }),
      updateCheck: await invoke("check_app_update", {
        releaseChannel: "stable",
        intent: "manual",
      }),
      updateInstall: await invoke("install_app_update", { releaseChannel: "stable" }),
    };
  });
}

function configureIsolatedDaemonHome(home, listen) {
  fs.writeFileSync(
    path.join(home, "config.json"),
    `${JSON.stringify(createPackagedSmokeDaemonConfig(listen), null, 2)}\n`,
  );
}

function reserveLocalTcpPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to reserve a TCP port for smoke test")));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        // The packaged smoke must never touch the live desktop daemon port.
        if (port === 6767) {
          resolve(reserveLocalTcpPort());
          return;
        }
        resolve(port);
      });
    });
  });
}

async function waitForFile(filePath, label) {
  const deadline = Date.now() + SMOKE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, "utf8");
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for ${label}: ${filePath}`);
}

async function waitForChildPids(parentPid) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const childPids = listChildPids(parentPid);
    if (childPids.length > 0) {
      return childPids;
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for daemon worker child of supervisor PID ${parentPid}`);
}

function listChildPids(parentPid) {
  const result = spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`ps failed while listing child processes: ${result.stderr.trim()}`);
  }

  const children = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    const [pidText, ppidText] = line.trim().split(/\s+/);
    const pid = Number(pidText);
    const ppid = Number(ppidText);
    if (Number.isInteger(pid) && ppid === parentPid) {
      children.push(pid);
    }
  }
  return children;
}

function listDarwinTextExecutables(pid) {
  const result = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"], {
    encoding: "utf8",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `lsof failed while inspecting PID ${pid}: ${
        result.stderr.trim() || result.stdout.trim() || "<empty>"
      }`,
    );
  }

  return result.stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith("n"))
    .map((line) => line.slice(1));
}

function assertDarwinProcessDoesNotUseMainAppExecutable({ appPath, pid, label }) {
  const mainExecutablePath = getMacMainExecutablePath(appPath);
  assertExecutable(mainExecutablePath, "Packaged app executable");

  const textExecutables = listDarwinTextExecutables(pid);
  if (textExecutables.includes(mainExecutablePath)) {
    throw new Error(
      `${label} PID ${pid} launched through the main app executable ${mainExecutablePath}.\nText executables:\n${textExecutables.join(
        "\n",
      )}`,
    );
  }
}

function readIfExists(filePath) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : null;
}

function formatLogs({ stdout, stderr, userData, daemonHome }) {
  const desktopLog = readIfExists(path.join(userData, "logs", "main.log"));
  const daemonLog = readIfExists(path.join(daemonHome, "daemon.log"));
  return [
    `App stdout:\n${stdout.join("").trim() || "<empty>"}`,
    `App stderr:\n${stderr.join("").trim() || "<empty>"}`,
    `Desktop log:\n${desktopLog?.trim() || "<missing>"}`,
    `Daemon log:\n${daemonLog?.trim() || "<missing>"}`,
  ].join("\n\n");
}

async function writeFailureArtifacts({ page, stdout, stderr, userData, daemonHome, error }) {
  const artifactDir = process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR?.trim();
  if (!artifactDir) {
    return;
  }

  fs.mkdirSync(artifactDir, { recursive: true });
  fs.writeFileSync(
    path.join(artifactDir, "failure.txt"),
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n\n${formatLogs({
      stdout,
      stderr,
      userData,
      daemonHome,
    })}\n`,
  );

  const desktopLog = readIfExists(path.join(userData, "logs", "main.log"));
  if (desktopLog !== null) {
    fs.writeFileSync(path.join(artifactDir, "desktop-main.log"), desktopLog);
  }
  const daemonLog = readIfExists(path.join(daemonHome, "daemon.log"));
  if (daemonLog !== null) {
    fs.writeFileSync(path.join(artifactDir, "daemon.log"), daemonLog);
  }

  if (page) {
    const renderer = await page
      .evaluate(() => ({
        url: window.location.href,
        title: document.title,
        rootChildCount: document.querySelector("#root")?.childElementCount ?? 0,
        rootText: document.querySelector("#root")?.textContent?.trim().slice(0, 2_000) ?? "",
        bridgeKeys:
          typeof window.openkalsDesktop === "object" && window.openkalsDesktop !== null
            ? Object.keys(window.openkalsDesktop)
            : [],
      }))
      .catch((evaluationError) => ({ evaluationError: String(evaluationError) }));
    fs.writeFileSync(
      path.join(artifactDir, "renderer.json"),
      `${JSON.stringify(renderer, null, 2)}\n`,
    );
    await page
      .screenshot({ path: path.join(artifactDir, "renderer.png"), fullPage: true })
      .catch(() => undefined);
  }
}

function isRunning(child) {
  return child.exitCode === null && child.signalCode === null;
}

function terminateChild(child, signal = "SIGTERM") {
  if (!isRunning(child)) {
    return;
  }

  if (process.platform === "win32" && child.pid) {
    spawnSync("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    return;
  }

  if (child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {}
  }

  child.kill(signal);
}

function waitForChildExit(child, timeoutMs = EXIT_TIMEOUT_MS) {
  if (!isRunning(child)) {
    return Promise.resolve(true);
  }

  let onExit;
  const exitPromise = new Promise((resolve) => {
    onExit = () => resolve(true);
    child.once("exit", onExit);
  });

  return Promise.race([exitPromise, delay(timeoutMs, false)]).finally(() => {
    child.off("exit", onExit);
  });
}

function releaseChildHandles(child) {
  child.stdin?.destroy();
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref();
}

async function removeTempDir(tempDir) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!["EBUSY", "ENOTEMPTY", "EPERM"].includes(error?.code) || attempt === 4) {
        console.warn(`Packaged desktop smoke: failed to remove temp dir ${tempDir}: ${error}`);
        return;
      }
      await delay(250);
    }
  }
}

function remainingTime(deadline) {
  return Math.max(1, deadline - Date.now());
}

async function connectToPackagedApp({
  child,
  cdpPort,
  stdout,
  stderr,
  userData,
  daemonHome,
  deadline,
}) {
  let lastError = null;

  while (Date.now() < deadline) {
    if (!isRunning(child)) {
      throw new Error(
        `Packaged app exited before opening its debugging endpoint (code ${child.exitCode}, signal ${
          child.signalCode ?? "none"
        }).\n${formatLogs({ stdout, stderr, userData, daemonHome })}`,
      );
    }

    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
    } catch (error) {
      lastError = error;
      await delay(250);
    }
  }

  throw new Error(
    `Timed out connecting to the packaged app over CDP: ${lastError}.\n${formatLogs({
      stdout,
      stderr,
      userData,
      daemonHome,
    })}`,
  );
}

async function waitForPackagedAppPage(browser, deadline) {
  while (Date.now() < deadline) {
    const page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((candidate) => candidate.url().startsWith("openkals://app/"));
    if (page) {
      return page;
    }
    await delay(250);
  }
  throw new Error("Timed out waiting for the packaged openkals://app/ renderer");
}

async function assertPackagedRendererLoaded(page, deadline) {
  await page.waitForFunction(
    () => {
      const root = document.querySelector("#root");
      return root instanceof HTMLElement && root.childElementCount > 0;
    },
    undefined,
    { timeout: remainingTime(deadline) },
  );

  const bridgeKeys = await page.evaluate(() =>
    typeof window.openkalsDesktop === "object" && window.openkalsDesktop !== null
      ? Object.keys(window.openkalsDesktop)
      : [],
  );
  const missingBridgeKeys = REQUIRED_DESKTOP_BRIDGE_KEYS.filter((key) => !bridgeKeys.includes(key));
  if (missingBridgeKeys.length > 0) {
    throw new Error(
      `Packaged renderer is missing desktop preload bridge keys: ${missingBridgeKeys.join(", ")}. Present keys: ${bridgeKeys.join(", ") || "<none>"}`,
    );
  }
}

async function assertPackagedRenderedIdentity(page, distribution, deadline) {
  await page.getByTestId("run-mode-empty-state-agent").waitFor({
    state: "visible",
    timeout: remainingTime(deadline),
  });
  await page.getByTestId("workspace-create-submit").waitFor({
    state: "visible",
    timeout: remainingTime(deadline),
  });
  // The start chat has no brand lockup. Distribution identity lives in the
  // compiled Expo manifest (checked before launch) and the rendered document.
  const metadata = await page.evaluate(() => ({
    pathname: location.pathname,
    title: document.title,
    appleMobileWebAppTitle: document
      .querySelector('meta[name="apple-mobile-web-app-title"]')
      ?.getAttribute("content"),
  }));
  if (
    metadata.pathname !== "/new" ||
    metadata.title !== distribution.productName ||
    metadata.appleMobileWebAppTitle !== distribution.productName
  ) {
    throw new Error(
      `Packaged renderer identity does not match the distribution marker: ${JSON.stringify({
        distribution,
        metadata,
      })}`,
    );
  }
  for (const mode of ["factory", "pr", "agent"]) {
    await page.getByTestId(`run-mode-${mode}`).click({ timeout: remainingTime(deadline) });
    await page.getByTestId(`run-mode-empty-state-${mode}`).waitFor({
      state: "visible",
      timeout: remainingTime(deadline),
    });
  }
  console.log("Packaged desktop smoke: start chat loaded; Agent, Factory and PR modes work");
}

async function waitForRendererStartedDaemon({
  page,
  daemonHome,
  listen,
  stdout,
  stderr,
  userData,
  deadline,
}) {
  let lastStatus = null;
  let lastError = null;

  while (Date.now() < deadline) {
    try {
      lastStatus = await page.evaluate(() =>
        window.openkalsDesktop.invoke("desktop_daemon_status"),
      );
      if (
        lastStatus?.status === "running" &&
        lastStatus.desktopManaged === true &&
        typeof lastStatus.pid === "number" &&
        typeof lastStatus.serverId === "string" &&
        lastStatus.serverId.length > 0 &&
        lastStatus.listen === listen &&
        path.resolve(lastStatus.home) === path.resolve(daemonHome)
      ) {
        return lastStatus;
      }
    } catch (error) {
      lastError = error;
    }
    await delay(250);
  }

  throw new Error(
    `Packaged renderer did not start its desktop-managed daemon. Last status: ${JSON.stringify(lastStatus)}. Last error: ${lastError}.\n${formatLogs({ stdout, stderr, userData, daemonHome })}`,
  );
}

function runShellCommand({ script, env, label }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const shell = getShellCommand(script);
    const child = spawn(shell.command, shell.args, {
      detached: process.platform !== "win32",
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsVerbatimArguments: process.platform === "win32",
    });
    const stdout = [];
    const stderr = [];

    const finish = (callback, value) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      releaseChildHandles(child);
      callback(value);
    };

    const timer = setTimeout(() => {
      terminateChild(child);
      finish(
        reject,
        new Error(
          `${label} timed out.\nStdout:\n${stdout.join("").trim() || "<empty>"}\n\nStderr:\n${
            stderr.join("").trim() || "<empty>"
          }`,
        ),
      );
    }, SMOKE_TIMEOUT_MS);

    child.stdout.on("data", (chunk) => stdout.push(chunk.toString()));
    child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));
    child.once("error", (error) => finish(reject, error));
    child.once("exit", (code, signal) => {
      if (code === 0) {
        finish(resolve, {
          stdout: stdout.join(""),
          stderr: stderr.join(""),
        });
        return;
      }

      finish(
        reject,
        new Error(
          `${label} failed (code ${code}, signal ${signal ?? "none"}).\nStdout:\n${
            stdout.join("").trim() || "<empty>"
          }\n\nStderr:\n${stderr.join("").trim() || "<empty>"}`,
        ),
      );
    });
  });
}

function getCliShimScript(cliShimPath, args) {
  const commandArgs = args.map(shellQuoteCliArg).join(" ");
  if (process.platform === "win32") {
    return `call "${cliShimPath}" ${commandArgs}`;
  }

  return `${shellQuote(cliShimPath)} ${commandArgs}`;
}

async function runCliShimCommand({ appPath, env, args, label }) {
  const cliShimPath = getCliShimPath(appPath);
  assertExecutable(cliShimPath, "Bundled CLI shim");

  return await runShellCommand({
    script: getCliShimScript(cliShimPath, args),
    env,
    label,
  });
}

async function runCliShimJsonCommand({ appPath, env, args, label }) {
  const result = await runCliShimCommand({
    appPath,
    env,
    args: [...args, "--json"],
    label,
  });
  const output = result.stdout.trim();
  if (!output) {
    throw new Error(`${label} produced empty JSON output`);
  }

  try {
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`${label} produced invalid JSON: ${output}`, { cause: error });
  }
}

async function smokeCliShim({ appPath, env }) {
  console.log("Packaged desktop smoke: running bundled CLI shim daemon status");
  const result = await runCliShimCommand({
    appPath,
    env,
    args: ["daemon", "status"],
    label: "Bundled CLI shim daemon status",
  });
  assertCleanDaemonStatusOutput(`${result.stdout}\n${result.stderr}`);
}

async function smokeColdCliDaemonStart({ appPath }) {
  const home = createTempDir("openkals-smoke-cli-daemon-home-");
  const pidPath = path.join(home, "openkals.pid");
  const port = await reserveLocalTcpPort();
  const listen = `127.0.0.1:${port}`;
  const env = createDefaultDaemonEnv();

  try {
    console.log("Packaged desktop smoke: cold-starting daemon through bundled CLI shim");
    await runCliShimCommand({
      appPath,
      env,
      args: [
        "daemon",
        "start",
        "--home",
        home,
        "--listen",
        listen,
        "--no-relay",
        "--no-mcp",
        "--no-inject-mcp",
      ],
      label: "Bundled CLI shim cold daemon start",
    });

    const pidInfo = JSON.parse(await waitForFile(pidPath, "cold CLI daemon pid file"));
    if (!pidInfo || typeof pidInfo.pid !== "number") {
      throw new Error(`Cold CLI daemon wrote invalid pid file: ${JSON.stringify(pidInfo)}`);
    }

    if (process.platform === "darwin") {
      assertDarwinProcessDoesNotUseMainAppExecutable({
        appPath,
        pid: pidInfo.pid,
        label: "Cold CLI daemon supervisor",
      });
      const childPids = await waitForChildPids(pidInfo.pid);
      for (const childPid of childPids) {
        assertDarwinProcessDoesNotUseMainAppExecutable({
          appPath,
          pid: childPid,
          label: "Cold CLI daemon worker",
        });
      }
    }
  } finally {
    if (fs.existsSync(pidPath)) {
      await runCliShimCommand({
        appPath,
        env,
        args: ["daemon", "stop", "--home", home, "--force"],
        label: "Bundled CLI shim cold daemon stop",
      }).catch((error) => {
        console.warn(`Packaged desktop smoke: failed to stop cold CLI daemon: ${error}`);
      });
    }
    await removeTempDir(home);
  }
}

function assertCleanDaemonStatusOutput(output) {
  const failureNeedles = [
    "Get-CimInstance",
    "Get-Process :",
    "Cannot bind parameter",
    "wmic failed",
  ];
  const failure = failureNeedles.find((needle) => output.includes(needle));
  if (failure) {
    throw new Error(`Bundled CLI shim daemon status included process lookup failure: ${failure}`);
  }
}

async function smokeCliTerminal({ appPath, env }) {
  const cwd = createTempDir("openkals-smoke-terminal-cwd-");
  const marker = `openkals-packaged-terminal-smoke-${Date.now()}`;
  const name = `packaged-smoke-${process.pid}-${Date.now()}`;
  let terminalId = null;

  try {
    console.log("Packaged desktop smoke: creating terminal through bundled CLI shim");
    const created = await runCliShimJsonCommand({
      appPath,
      env,
      args: ["terminal", "create", "--cwd", cwd, "--name", name],
      label: "Bundled CLI shim terminal create",
    });
    if (!created || typeof created.id !== "string" || created.id.length === 0) {
      throw new Error(`Terminal create returned unexpected payload: ${JSON.stringify(created)}`);
    }
    terminalId = created.id;

    const terminals = await runCliShimJsonCommand({
      appPath,
      env,
      args: ["terminal", "ls", "--all"],
      label: "Bundled CLI shim terminal ls",
    });
    if (!Array.isArray(terminals) || !terminals.some((terminal) => terminal.id === terminalId)) {
      throw new Error(`Terminal ${terminalId} was not listed after create`);
    }

    await runCliShimJsonCommand({
      appPath,
      env,
      args: ["terminal", "send-keys", terminalId, getTerminalHookSmokeCommand(marker), "Enter"],
      label: "Bundled CLI shim terminal hook command",
    });

    for (let attempt = 1; attempt <= TERMINAL_CAPTURE_ATTEMPTS; attempt += 1) {
      const capture = await runCliShimJsonCommand({
        appPath,
        env,
        args: ["terminal", "capture", terminalId, "--scrollback"],
        label: "Bundled CLI shim terminal capture",
      });
      const lines = Array.isArray(capture?.lines) ? capture.lines : [];
      if (lines.join("\n").includes(marker)) {
        console.log("Packaged desktop smoke: terminal hook command completed");
        if (process.platform === "darwin") {
          await proveManagedOpenWikiRuntime({
            appPath,
            cwd,
            artifactDir: process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR,
            sendCommand: (command) =>
              runCliShimJsonCommand({
                appPath,
                env,
                args: ["terminal", "send-keys", terminalId, command, "Enter"],
                label: "Fresh desktop daemon OpenWiki runtime pair",
              }),
          });
          console.log("Packaged Mac smoke: inherited OpenWiki pair and native SQL verified");
        }
        return;
      }

      if (attempt < TERMINAL_CAPTURE_ATTEMPTS) {
        await delay(TERMINAL_CAPTURE_INTERVAL_MS);
      }
    }

    throw new Error(`Timed out waiting for terminal capture marker ${marker}`);
  } finally {
    if (terminalId) {
      await runCliShimJsonCommand({
        appPath,
        env,
        args: ["terminal", "kill", terminalId],
        label: "Bundled CLI shim terminal kill",
      }).catch((error) => {
        console.warn(`Packaged desktop smoke: failed to kill terminal ${terminalId}: ${error}`);
      });
    }
    await removeTempDir(cwd);
  }
}

function factoryPluginError(plugin) {
  return typeof plugin?.error === "string" && plugin.error.length > 0 ? plugin.error : null;
}

async function waitForBundledFactoryPlugin({ appPath, env }) {
  console.log("Packaged desktop smoke: listing bundled Software Factory plugin");
  const deadline = Date.now() + SMOKE_TIMEOUT_MS;
  let plugins = [];
  while (Date.now() < deadline) {
    plugins = await runCliShimJsonCommand({
      appPath,
      env,
      args: ["plugin", "ls", "--host", env.OPENKALS_LISTEN],
      label: "Bundled CLI shim plugin ls",
    });
    const factory = Array.isArray(plugins)
      ? plugins.find((plugin) => plugin.id === "software-factory")
      : null;
    if (factory?.enabled === true && !factoryPluginError(factory)) {
      return factory;
    }
    await delay(500);
  }
  throw new Error(
    `Software Factory was not enabled after first launch: ${JSON.stringify(plugins)}`,
  );
}

async function invokeFactoryRpc({ appPath, env, method, input, label }) {
  return await runCliShimJsonCommand({
    appPath,
    env,
    args: [
      "plugin",
      "rpc",
      "software-factory",
      method,
      "--input",
      JSON.stringify(input),
      "--host",
      env.OPENKALS_LISTEN,
    ],
    label,
  });
}

function isTransientFactoryDiscoveryWait(result) {
  return (
    result?.ok === false &&
    result.code === "waiting_for_provider" &&
    result.snapshot == null &&
    Array.isArray(result.factoryIds) &&
    result.factoryIds.length === 0 &&
    result.resume === "none" &&
    result.message === "Provider discovery is still in progress."
  );
}

async function startFactoryAfterProviderDiscovery({
  start,
  deadline,
  wait = delay,
  now = Date.now,
}) {
  let result = await start();
  while (isTransientFactoryDiscoveryWait(result)) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) return result;
    await wait(Math.min(1000, remainingMs));
    if (now() >= deadline) return result;
    result = await start();
  }
  return result;
}

function isFactoryBuilding(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return false;
  }
  if (snapshot.status === "running") {
    return true;
  }
  const spans = snapshot.watch?.spans;
  if (Array.isArray(spans) && spans.length > 0) {
    return true;
  }
  const tasks = snapshot.watch?.tasks;
  if (!Array.isArray(tasks)) {
    return false;
  }
  return tasks.some(
    (task) =>
      task?.status === "started" ||
      task?.status === "queued" ||
      (typeof task?.agentId === "string" && task.agentId.length > 0),
  );
}

async function approveAndWaitForFactoryBuild({ appPath, env, cwd, workspaceId, started }) {
  const snapshot = started.snapshot;
  const factoryId = snapshot?.factoryId;
  const revision = snapshot?.revision;
  const decisionId = snapshot?.pendingDecision?.id;
  if (typeof factoryId !== "string" || typeof revision !== "number") {
    throw new Error(`factory.start snapshot is incomplete: ${JSON.stringify(started)}`);
  }
  if (decisionId && decisionId !== "accept_plan") {
    throw new Error(`factory.start waited on ${decisionId}, not roster approval`);
  }

  console.log("Packaged desktop smoke: approving Factory roster to begin building");
  const accepted = await invokeFactoryRpc({
    appPath,
    env,
    method: "factory.command",
    input: {
      cwd,
      workspaceId,
      factoryId,
      command: {
        id: `cmd_accept_plan_${factoryId}`,
        expectedRevision: revision,
        kind: "accept_plan",
      },
    },
    label: "Bundled CLI shim factory.command accept_plan",
  });
  if (!accepted || accepted.ok !== true || accepted.snapshot == null) {
    throw new Error(`accept_plan did not start building: ${JSON.stringify(accepted)}`);
  }

  const deadline = Date.now() + SMOKE_TIMEOUT_MS;
  let current = accepted.snapshot;
  while (Date.now() < deadline) {
    if (isFactoryBuilding(current)) {
      console.log(`Packaged desktop smoke: Factory build is ${current.status}`);
      return current;
    }
    if (current.status === "failed" || current.status === "waiting_for_provider") {
      throw new Error(`Factory build stalled: ${JSON.stringify(current)}`);
    }
    await delay(1000);
    const polled = await invokeFactoryRpc({
      appPath,
      env,
      method: "factory.snapshot",
      input: { cwd, workspaceId, factoryId },
      label: "Bundled CLI shim factory.snapshot",
    });
    current = polled?.snapshot;
    if (!current) {
      throw new Error(`factory.snapshot returned no snapshot: ${JSON.stringify(polled)}`);
    }
  }
  throw new Error(`Factory did not begin building: ${JSON.stringify(current)}`);
}

async function smokeBundledFactoryFirstRun({ appPath, env, factoryParent }) {
  const loaded = await waitForBundledFactoryPlugin({ appPath, env });
  const loadedError = factoryPluginError(loaded);
  if (loadedError) {
    throw new Error(`Software Factory loaded with an error: ${loadedError}`);
  }

  console.log("Packaged desktop smoke: preparing a Factory without extra plugin install");
  const prepared = await invokeFactoryRpc({
    appPath,
    env,
    method: "factory.prepare",
    input: { title: "Smoke Factory" },
    label: "Bundled CLI shim factory.prepare",
  });
  if (
    !prepared ||
    prepared.ok !== true ||
    typeof prepared.cwd !== "string" ||
    typeof prepared.workspaceId !== "string" ||
    !prepared.cwd.startsWith(factoryParent)
  ) {
    throw new Error(
      `factory.prepare did not create an isolated Factory: ${JSON.stringify(prepared)}`,
    );
  }
  if (!fs.existsSync(path.join(prepared.cwd, ".git"))) {
    throw new Error(`factory.prepare did not initialize git at ${prepared.cwd}`);
  }

  const preflight = await invokeFactoryRpc({
    appPath,
    env,
    method: "factory.preflight",
    input: { cwd: prepared.cwd, workspaceId: prepared.workspaceId },
    label: "Bundled CLI shim factory.preflight",
  });
  if (!preflight || preflight.ok !== true) {
    throw new Error(`factory.preflight failed: ${JSON.stringify(preflight)}`);
  }

  console.log("Packaged desktop smoke: starting a Factory app-building run");
  const started = await startFactoryAfterProviderDiscovery({
    deadline: Date.now() + SMOKE_TIMEOUT_MS,
    start: () =>
      invokeFactoryRpc({
        appPath,
        env,
        method: "factory.start",
        input: {
          cwd: prepared.cwd,
          workspaceId: prepared.workspaceId,
          goal: "Build a tiny local hello webpage that serves GET /health with 200.",
          packId: "software-application.v1",
          defaultMakerProvider: "pi/minimax/MiniMax-M3.1-Flash",
          defaultCheckerProvider: "claude/claude-haiku-4-5",
          providerPool: ["pi/minimax/MiniMax-M3.1-Flash", "claude/claude-haiku-4-5"],
        },
        label: "Bundled CLI shim factory.start",
      }),
  });
  if (!started || started.ok !== true || started.snapshot == null) {
    throw new Error(`factory.start did not begin an app-building run: ${JSON.stringify(started)}`);
  }
  await approveAndWaitForFactoryBuild({
    appPath,
    env,
    cwd: prepared.cwd,
    workspaceId: prepared.workspaceId,
    started,
  });
  console.log("Packaged desktop smoke: Factory first-run prepare/start/build succeeded");
  return {
    cwd: prepared.cwd,
    workspaceId: prepared.workspaceId,
    factoryId: started.snapshot.factoryId,
  };
}

async function smokePackagedInspector({ appPath, env, page, serverId, factory }) {
  const controls = await invokeFactoryRpc({
    appPath,
    env,
    method: "factory.station.controls.get",
    input: factory,
    label: "Bundled CLI shim factory.station.controls.get",
  });
  const artifactDir = process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR?.trim();
  if (artifactDir) {
    fs.mkdirSync(artifactDir, { recursive: true });
    fs.writeFileSync(
      path.join(artifactDir, "inspector-station-controls.json"),
      JSON.stringify(controls, null, 2),
    );
  }
  await page.goto(
    `openkals://app/h/${encodeURIComponent(serverId)}/workspace/${encodeURIComponent(factory.workspaceId)}?open=factory%3Afactory-floor`,
  );
  await page.getByRole("tab", { name: "Bottleneck Inspector", exact: true }).click();
  await page.getByTestId("factory-inspector-title").waitFor({ state: "visible" });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const id of ["repo", "held", "evals", "models"]) {
      await page.getByTestId(`factory-inspector-tab-${id}`).click();
      await page.getByTestId(`factory-inspector-panel-${id}`).waitFor({ state: "visible" });
      if (artifactDir) {
        fs.mkdirSync(artifactDir, { recursive: true });
        await page.screenshot({
          path: path.join(artifactDir, `packaged-inspector-${id}-${width}.png`),
        });
      }
    }
  }
  console.log("Packaged desktop smoke: all four Inspector tabs work at desktop and compact widths");
}

// Opt in for cuts that change first-chat creation. Assert the selected model
// before Send so a missing cheap model cannot start an expensive default.
async function smokePackagedStartChat({ appPath, env, page, serverId }) {
  const artifactDir = process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR?.trim();
  await page.evaluate(() =>
    localStorage.setItem(
      "@openkals:new-chat-model-default",
      JSON.stringify({ providerId: "claude", modelId: "claude-haiku-4-5" }),
    ),
  );
  let firstFolder = null;
  for (const [index, width] of [1280, 390, 1280].entries()) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`openkals://app/new?serverId=${encodeURIComponent(serverId)}`);
    await page.getByTestId("run-mode-agent").click();
    const folder = page.getByTestId("new-workspace-project-picker-trigger");
    await folder.getByText("New chat folder", { exact: true }).waitFor();
    if (index === 2) {
      await folder.click();
      await page.getByText(firstFolder, { exact: true }).last().click();
      await folder.getByText(firstFolder, { exact: true }).waitFor();
    }
    const model = page.getByTestId("combined-model-selector");
    await model.filter({ hasText: /Haiku/i }).waitFor({ timeout: 60000 });
    await page.getByText(/Haiku/i).first().waitFor({ timeout: 60000 });
    const input = page
      .getByTestId("composer-input-field")
      .locator("textarea, [contenteditable=true]")
      .first();
    await input.fill("Reply only OK. Do not run tools or change files.");
    if (artifactDir)
      await page.screenshot({
        path: path.join(artifactDir, `start-chat-before-${index}-${width}.png`),
      });
    await page.getByTestId("workspace-create-submit").click();
    await page.waitForURL(/\/workspace\//, { timeout: 60000 });
    await page
      .getByText(/^OK[.!]?$/, { exact: true })
      .first()
      .waitFor({ timeout: 60000 });
    const agents = await runCliShimJsonCommand({
      appPath,
      env,
      args: ["ls", "--all", "--global", "--host", env.OPENKALS_LISTEN],
      label: "Start-chat agent evidence",
    });
    const rows = Array.isArray(agents) ? agents : agents.data;
    const chats = rows.filter((agent) =>
      /Chat-(?:[2-9]-)?\d{2}-[A-Z][a-z]{2}-\d{4}-\d{2}-\d{2}-[AP]M$/.test(agent.cwd),
    );
    if (
      chats.length !== index + 1 ||
      chats.some((agent) => agent.provider !== "claude/claude-haiku-4-5")
    ) {
      throw new Error(`Start chat created unexpected agents: ${JSON.stringify(rows)}`);
    }
    if (index === 0) firstFolder = path.basename(chats[0].cwd);
    if (index === 1 && new Set(chats.map((agent) => agent.cwd)).size !== 2)
      throw new Error("New chats reused the same folder");
    if (
      index === 2 &&
      chats.filter((agent) => path.basename(agent.cwd) === firstFolder).length !== 2
    )
      throw new Error("Explicit folder was not used");
    if (artifactDir) {
      await page.screenshot({
        path: path.join(artifactDir, `start-chat-after-${index}-${width}.png`),
      });
      fs.writeFileSync(
        path.join(artifactDir, `start-chat-agents-${index}.json`),
        JSON.stringify(rows, null, 2),
      );
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  console.log(
    "Packaged desktop smoke: desktop and compact Send create dated folders; explicit folder is preserved; all chat turns pinned to Haiku",
  );
}

async function smokeBundledProfiler({ appPath, env, cwd }) {
  const status = await runCliShimJsonCommand({
    appPath,
    env,
    args: [
      "plugin",
      "rpc",
      "profiler",
      "profiler.repo_insights.status.request",
      "--input",
      JSON.stringify({ cwd }),
      "--host",
      env.OPENKALS_LISTEN,
    ],
    label: "Bundled CLI shim Profiler status",
  });
  if (!["pending", "ready", "error"].includes(status?.state) || !Array.isArray(status?.findings)) {
    throw new Error(`Bundled Profiler status was unexpected: ${JSON.stringify(status)}`);
  }
  const artifactDir = process.env.OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR?.trim();
  if (artifactDir) {
    fs.mkdirSync(artifactDir, { recursive: true });
    fs.writeFileSync(
      path.join(artifactDir, "packaged-profiler-status.json"),
      JSON.stringify(status, null, 2),
    );
  }
  console.log(
    "Packaged desktop smoke: bundled Profiler loaded AIDA and answered repository status",
  );
}

async function stopCliDaemon({ appPath, env }) {
  console.log("Packaged desktop smoke: stopping daemon through bundled CLI shim");
  await runCliShimCommand({
    appPath,
    env,
    args: ["daemon", "stop", "--force"],
    label: "Bundled CLI shim daemon stop",
  });
}

async function stopSmokeApp(child) {
  if (!child) return;
  if (isRunning(child)) {
    terminateChild(child);
    if (!(await waitForChildExit(child))) {
      terminateChild(child, "SIGKILL");
      await waitForChildExit(child);
    }
  }
  releaseChildHandles(child);
}

async function smokePackagedDesktopApp({
  appPath,
  prepareDaemon,
  additionalSmoke,
  skipFactorySmoke = false,
}) {
  const distribution = readPackagedDistribution(appPath);
  const expoIdentity = assertPackagedExpoIdentity(appPath, distribution);
  console.log(
    `Packaged desktop smoke: Expo bundle ${expoIdentity.bundle} matches ${expoIdentity.name} ${expoIdentity.version}`,
  );
  const executablePath = getExecutablePath(appPath);
  assertExecutable(executablePath, "Packaged app executable");
  ensureLinuxSandboxPermissions(appPath);
  await smokeColdCliDaemonStart({ appPath });

  const userData = createTempDir("openkals-smoke-user-data-");
  const daemonHome = createTempDir("openkals-smoke-daemon-home-");
  const factoryParent = createTempDir("openkals-smoke-factories-");
  const daemonPort = await reserveLocalTcpPort();
  let cdpPort = await reserveLocalTcpPort();
  for (let attempt = 0; cdpPort === daemonPort && attempt < 10; attempt += 1) {
    cdpPort = await reserveLocalTcpPort();
  }
  if (cdpPort === daemonPort) {
    throw new Error("Failed to reserve distinct TCP ports for the daemon and CDP");
  }
  const listen = `127.0.0.1:${daemonPort}`;
  configureIsolatedDaemonHome(daemonHome, listen);
  const networkRequests = [];
  const requestLedgerProxy =
    distribution.id === "self-hosted" ? await startRequestLedgerProxy(networkRequests) : null;
  const env = createIsolatedDesktopEnv({
    home: daemonHome,
    listen,
    userData,
    cdpPort,
    factoryParent,
    requestLedgerProxyUrl: requestLedgerProxy?.url,
  });

  const stdout = [];
  const stderr = [];
  const launch = getLaunchCommand(executablePath);
  let child = null;
  const deadline = Date.now() + SMOKE_TIMEOUT_MS;

  let browser = null;
  let page = null;
  let daemonStopped = false;
  let distributionOperations = null;

  const stopDaemonForCleanup = async () => {
    if (daemonStopped) {
      return;
    }

    await stopCliDaemon({ appPath, env });
    daemonStopped = true;
  };

  try {
    await prepareDaemon?.({ appPath, env: { ...env } });
    console.log(`Packaged desktop smoke: launching ${launch.command} ${launch.args.join(" ")}`);
    child = spawn(launch.command, launch.args, {
      detached: process.platform !== "win32",
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => stdout.push(chunk.toString()));
    child.stderr.on("data", (chunk) => stderr.push(chunk.toString()));
    child.once("error", (error) =>
      stderr.push(`Packaged app launch error: ${error.stack ?? error}\n`),
    );

    browser = await connectToPackagedApp({
      child,
      cdpPort,
      stdout,
      stderr,
      userData,
      daemonHome,
      deadline,
    });
    page = await waitForPackagedAppPage(browser, deadline);
    page.on("request", (request) => {
      networkRequests.push({
        at: new Date().toISOString(),
        method: request.method(),
        url: request.url(),
        source: "renderer",
      });
    });
    await assertPackagedRendererLoaded(page, deadline);
    console.log("Packaged desktop smoke: real app renderer and preload bridge loaded");
    await assertPackagedRenderedIdentity(page, distribution, deadline);
    const status = await waitForRendererStartedDaemon({
      page,
      daemonHome,
      listen,
      stdout,
      stderr,
      userData,
      deadline,
    });
    console.log("Packaged desktop smoke: renderer-started desktop daemon reported running");
    await capturePackagedIdentity({ page, distribution });
    if (distribution.id === "self-hosted") {
      const initialResources = await page.evaluate(() =>
        performance.getEntriesByType("resource").map((entry) => entry.name),
      );
      for (const url of initialResources) {
        networkRequests.push({
          at: new Date().toISOString(),
          method: "GET",
          url,
          source: "renderer-performance",
        });
      }
      distributionOperations = await exerciseSelfHostedDistributionBoundary(page);
      assertSelfHostedBoundaryResults(distributionOperations);
      await delay(500);
      const ledger = writePackagedNetworkLedger({
        distribution,
        requests: networkRequests,
        operations: distributionOperations,
      });
      if (!ledger.passed) {
        throw new Error(
          `Self-hosted packaged app attempted official account/update requests: ${JSON.stringify(ledger.forbiddenRequests)}`,
        );
      }
      console.log("Packaged desktop smoke: self-hosted account/update request ledger is empty");
    }
    await smokeCliShim({ appPath, env });
    await smokeCliTerminal({ appPath, env });
    if (process.env.OPENKALS_DESKTOP_SMOKE_START_CHAT === "1") {
      await smokePackagedStartChat({ appPath, env, page, serverId: status.serverId });
    }
    await additionalSmoke?.({ appPath, env: { ...env }, page, serverId: status.serverId });
    // Focused UI probes can reuse recorded Factory coverage without starting model turns.
    if (!skipFactorySmoke) {
      const factory = await smokeBundledFactoryFirstRun({ appPath, env, factoryParent });
      await smokeBundledProfiler({ appPath, env, cwd: factory.cwd });
      await smokePackagedInspector({
        appPath,
        env,
        page,
        serverId: status.serverId,
        factory,
      });
    }
    await stopDaemonForCleanup();
    console.log(
      `Packaged desktop smoke passed: real renderer and preload loaded; renderer-started desktop daemon pid ${status.pid}, listen ${status.listen}; CLI shim daemon status and terminal smoke succeeded`,
    );
  } catch (error) {
    if (distribution.id === "self-hosted") {
      writePackagedNetworkLedger({
        distribution,
        requests: networkRequests,
        operations: distributionOperations,
      });
    }
    await writeFailureArtifacts({ page, stdout, stderr, userData, daemonHome, error }).catch(
      (artifactError) => {
        console.warn(`Packaged desktop smoke: failed to write failure artifacts: ${artifactError}`);
      },
    );
    if (!daemonStopped) {
      try {
        await stopDaemonForCleanup();
      } catch {}
    }
    throw error;
  } finally {
    await browser?.close().catch(() => undefined);
    await stopSmokeApp(child);
    await removeTempDir(userData);
    await removeTempDir(daemonHome);
    await removeTempDir(factoryParent);
    await requestLedgerProxy?.close().catch(() => undefined);
  }
}

module.exports = {
  createIsolatedDesktopEnv,
  isTransientFactoryDiscoveryWait,
  smokePackagedDesktopApp,
  startFactoryAfterProviderDiscovery,
};

if (require.main === module) {
  const appIndex = process.argv.indexOf("--app");
  const appPath = appIndex >= 0 ? process.argv[appIndex + 1] : null;
  if (!appPath) {
    process.stderr.write("Usage: node smoke-packaged-desktop-app.js --app <packaged-app-path>\n");
    process.exit(2);
  }

  smokePackagedDesktopApp({ appPath }).catch((error) => {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
