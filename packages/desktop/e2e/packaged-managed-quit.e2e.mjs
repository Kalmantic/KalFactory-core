#!/usr/bin/env node

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import packagedDistribution from "./packaged-distribution-network.cjs";

const { createPackagedSmokeDaemonConfig, readPackagedDistribution } = packagedDistribution;
const APP_NAME = "open-Factory";
const REVIEWED_APP_PATH =
  "/Users/k/work/openfactory-selfhosted-137-20261003-tc125/mac-arm64/Software Factory.app";
const EVIDENCE_ROOT = "/Users/k/OpenkTest/packaged-managed-quit";
const TIMEOUT_MS = 120_000;
const EXIT_TIMEOUT_MS = 15_000;
const FORBIDDEN_LOG =
  /Uncaught Exception|Object has been destroyed|failed to stop managed daemon on quit/i;
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDir, "../../..");

function fail(message) {
  throw new Error(message);
}

function command(commandName, args) {
  const result = spawnSync(commandName, args, { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    fail(`${commandName} ${args.join(" ")} failed: ${result.error ?? result.stderr.trim()}`);
  }
  return result.stdout;
}

function processIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  const result = spawnSync(
    "ps",
    ["-p", String(pid), "-o", "pid=", "-o", "ppid=", "-o", "lstart="],
    {
      encoding: "utf8",
    },
  );
  if (result.status !== 0 || !result.stdout.trim()) return null;
  const match = result.stdout.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
  if (!match || Number(match[1]) !== pid) fail(`Invalid process identity for PID ${pid}`);
  const openFiles = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "txt", "-Fn"], {
    encoding: "utf8",
  });
  if (openFiles.status !== 0) return null;
  const executables = openFiles.stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith("n"))
    .map((line) => line.slice(1));
  return { pid, ppid: Number(match[2]), startedAt: match[3], executables };
}

function directChildSignature(pid, executablePath) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  const read = (field) => {
    const result = spawnSync("ps", ["-p", String(pid), "-o", `${field}=`], { encoding: "utf8" });
    return result.status === 0 ? result.stdout.trim() : "";
  };
  const ppid = Number(read("ppid"));
  const startedAt = read("lstart");
  const commandLine = read("command");
  if (
    ppid !== process.pid ||
    !startedAt ||
    (commandLine !== executablePath && !commandLine.startsWith(`${executablePath} `))
  ) {
    return null;
  }
  return { pid, ppid, startedAt, commandLine };
}

function sameDirectChild(signature, executablePath) {
  if (!signature) return false;
  const current = directChildSignature(signature.pid, executablePath);
  return (
    current?.startedAt === signature.startedAt && current.commandLine === signature.commandLine
  );
}

function sameProcess(expected) {
  if (!expected) return false;
  const current = processIdentity(expected.pid);
  return (
    current !== null &&
    current.startedAt === expected.startedAt &&
    expected.executables.some((executable) => current.executables.includes(executable))
  );
}

function processParents() {
  const rows = command("ps", ["-axo", "pid=,ppid="]);
  return new Map(
    rows
      .split(/\r?\n/)
      .map((row) => row.trim().match(/^(\d+)\s+(\d+)$/))
      .filter(Boolean)
      .map((match) => [Number(match[1]), Number(match[2])]),
  );
}

function isDescendant(pid, ancestorPid, parents) {
  const seen = new Set();
  for (let current = pid; current > 1 && !seen.has(current); current = parents.get(current) ?? 0) {
    if (current === ancestorPid) return true;
    seen.add(current);
  }
  return false;
}

function listenerOwners(port) {
  const result = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"], {
    encoding: "utf8",
  });
  if (result.status === 1 && !result.stdout.trim()) return [];
  if (result.error || result.status !== 0) {
    fail(`lsof listener inspection failed: ${result.error ?? result.stderr.trim()}`);
  }
  const owners = [];
  let pid = null;
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    if (line.startsWith("n") && pid !== null) owners.push({ pid, address: line.slice(1) });
  }
  return owners;
}

async function reservePort(excluded = new Set()) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = randomInt(49_152, 65_536);
    if (excluded.has(port)) continue;
    const available = await new Promise((resolve, reject) => {
      const server = net.createServer();
      let settled = false;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        callback(value);
      };
      server.once("error", (error) => {
        if (error.code === "EADDRINUSE") finish(resolve, false);
        else finish(reject, error);
      });
      server.listen(port, "127.0.0.1", () => {
        server.close((error) => finish(error ? reject : resolve, error ?? true));
      });
    });
    if (available) return port;
  }
  fail("Could not reserve a distinct safe loopback port");
}

async function waitUntil(label, deadline, inspect) {
  let last;
  while (Date.now() < deadline) {
    last = await inspect();
    if (last) return last;
    await delay(250);
  }
  fail(`Timed out waiting for ${label}; last observation: ${JSON.stringify(last)}`);
}

function parseArguments() {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== "--app" || args[2] !== "--output") {
    fail(
      "Usage: node packaged-managed-quit.e2e.mjs --app <self-hosted .app> --output <new directory>",
    );
  }
  return { appArg: args[1], outputArg: args[3] };
}

function preflight(appArg, outputArg) {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    fail("This packaged managed-quit harness requires macOS arm64");
  }
  const appPath = fs.realpathSync(appArg);
  if (appPath !== fs.realpathSync(REVIEWED_APP_PATH)) {
    fail(`Refusing app other than reviewed paired self-hosted bundle: ${appPath}`);
  }
  if (
    !appPath.endsWith(".app") ||
    appPath.startsWith("/Applications/") ||
    appPath.startsWith("/System/Applications/")
  ) {
    fail(`Refusing installed or non-directory app path: ${appPath}`);
  }
  const executablePath = path.join(appPath, "Contents", "MacOS", APP_NAME);
  fs.accessSync(executablePath, fs.constants.X_OK);
  const distribution = readPackagedDistribution(appPath);
  if (distribution.id !== "self-hosted") fail("Refusing non-self-hosted packaged app");
  const version = command("plutil", [
    "-extract",
    "CFBundleShortVersionString",
    "raw",
    "-o",
    "-",
    path.join(appPath, "Contents", "Info.plist"),
  ]).trim();
  if (version !== "1.2.37") fail(`Expected paired self-hosted 1.2.37 app, got ${version}`);
  const outputDir = path.resolve(outputArg);
  if (fs.realpathSync(path.dirname(EVIDENCE_ROOT)) !== "/Users/k/OpenkTest") {
    fail("Evidence root parent is not the approved directory");
  }
  if (!fs.existsSync(EVIDENCE_ROOT)) fs.mkdirSync(EVIDENCE_ROOT);
  const evidenceRoot = fs.realpathSync(EVIDENCE_ROOT);
  if (
    outputDir === "/" ||
    outputDir === path.resolve(".") ||
    outputDir === appPath ||
    outputDir.startsWith(`${appPath}${path.sep}`) ||
    outputDir === repositoryRoot ||
    outputDir.startsWith(`${repositoryRoot}${path.sep}`) ||
    path.dirname(outputDir) !== EVIDENCE_ROOT ||
    evidenceRoot !== EVIDENCE_ROOT ||
    fs.existsSync(outputDir)
  ) {
    fail(`Output must be a new, dedicated directory: ${outputDir}`);
  }
  fs.mkdirSync(outputDir, { recursive: true });
  return { appPath, executablePath, distribution, version, outputDir };
}

function assertListenerOwnership({ port, ownerPid, appPath, label }) {
  const owners = listenerOwners(port);
  if (owners.length === 0) return null;
  const expectedAddress = `127.0.0.1:${port}`;
  const parents = processParents();
  if (
    owners.some(
      (owner) => owner.address !== expectedAddress || !isDescendant(owner.pid, ownerPid, parents),
    )
  ) {
    fail(`${label} listener has unexpected owner or address: ${JSON.stringify(owners)}`);
  }
  const identities = owners.map((owner) => processIdentity(owner.pid));
  if (identities.some((identity) => !identity)) return null;
  if (
    identities.some((identity) =>
      identity.executables.every((executable) => !executable.startsWith(`${appPath}${path.sep}`)),
    )
  ) {
    fail(`${label} listener executable is outside reviewed app bundle`);
  }
  return { owners, identities };
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function copyIfPresent(from, to) {
  if (fs.existsSync(from)) fs.copyFileSync(from, to);
}

function stillAlive(pid) {
  const result = spawnSync("ps", ["-p", String(pid), "-o", "stat="], { encoding: "utf8" });
  return (
    result.status === 0 && result.stdout.trim() !== "" && !result.stdout.trim().startsWith("Z")
  );
}

function safeSignal(identity, signal) {
  if (!sameProcess(identity)) return false;
  try {
    process.kill(identity.pid, signal);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    throw error;
  }
}

function recoverIsolatedDaemonIdentity({ daemonHome, listen, daemonPort, appIdentity, appPath }) {
  const lockPath = path.join(daemonHome, "openkals.pid");
  if (!fs.existsSync(lockPath)) return null;
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  if (lock.desktopManaged !== true || lock.listen !== listen || !Number.isInteger(lock.pid)) {
    return null;
  }
  const identity = processIdentity(lock.pid);
  if (
    !identity?.executables.some((executable) => executable.startsWith(`${appPath}${path.sep}`)) ||
    !Number.isFinite(Date.parse(lock.startedAt)) ||
    !Number.isFinite(Date.parse(identity.startedAt)) ||
    Math.abs(Date.parse(lock.startedAt) - Date.parse(identity.startedAt)) > 60_000
  ) {
    return null;
  }
  if (sameProcess(appIdentity) && !isDescendant(identity.pid, appIdentity.pid, processParents())) {
    return null;
  }
  const listener = assertListenerOwnership({
    port: daemonPort,
    ownerPid: identity.pid,
    appPath,
    label: "Recovered daemon",
  });
  return listener ? { daemon: identity, listeners: listener.identities } : null;
}

function isolatedLockOwnerAlive(daemonHome, listen) {
  const lockPath = path.join(daemonHome, "openkals.pid");
  if (!fs.existsSync(lockPath)) return false;
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  return lock.desktopManaged === true && lock.listen === listen && stillAlive(lock.pid);
}

// The process lifetime stays in one try/finally so no failure can bypass evidence or PID-checked cleanup.
// oxlint-disable-next-line complexity
async function run() {
  const { appArg, outputArg } = parseArguments();
  const { appPath, executablePath, distribution, version, outputDir } = preflight(
    appArg,
    outputArg,
  );
  const userData = fs.mkdtempSync(path.join(outputDir, "user-data-"));
  const daemonHome = fs.mkdtempSync(path.join(outputDir, "daemon-home-"));
  const factoryParent = fs.mkdtempSync(path.join(outputDir, "factories-"));
  const daemonPort = await reservePort();
  const cdpPort = await reservePort(new Set([daemonPort]));
  const listen = `127.0.0.1:${daemonPort}`;
  const configPath = path.join(daemonHome, "config.json");
  writeJson(configPath, createPackagedSmokeDaemonConfig(listen));
  const env = {
    ...process.env,
    OPENKALS_HOME: daemonHome,
    OPENKALS_LISTEN: listen,
    OPENKALS_ELECTRON_USER_DATA_DIR: userData,
    OPENKALS_DISABLE_SINGLE_INSTANCE_LOCK: "1",
    OPENKALS_ELECTRON_FLAGS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdpPort}`,
    OPENFACTORY_SSO_DISABLED: "1",
    OPENFACTORY_PARENT: factoryParent,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.OPENKALS_DESKTOP_CLI;
  const stdout = [];
  const stderr = [];
  const evidence = {
    schemaVersion: 1,
    appPath,
    executablePath,
    distribution,
    version,
    outputDir,
    userData,
    daemonHome,
    factoryParent,
    listen,
    cdpPort,
    preSignal: null,
    postSignal: null,
    cleanup: [],
    passed: false,
  };
  let child;
  let spawnSignature;
  let appIdentity;
  let cdpIdentities = [];
  let daemonIdentity;
  let listenerIdentities = [];
  let browser;
  try {
    child = spawn(executablePath, [], { env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8").on("data", (chunk) => stdout.push(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => stderr.push(chunk));
    let launchError = null;
    child.once("error", (error) => {
      launchError = error;
    });
    spawnSignature = await waitUntil("direct child signature", Date.now() + 10_000, () => {
      if (launchError) throw launchError;
      return directChildSignature(child.pid, executablePath);
    });
    appIdentity = await waitUntil("packaged app PID identity", Date.now() + 10_000, () => {
      if (launchError) throw launchError;
      return processIdentity(child.pid);
    });
    if (
      appIdentity.startedAt !== spawnSignature.startedAt ||
      !appIdentity.executables.includes(executablePath)
    ) {
      fail(`Spawned PID ${child.pid} does not own exact executable ${executablePath}`);
    }
    const deadline = Date.now() + TIMEOUT_MS;
    const cdpListener = await waitUntil("app-owned loopback CDP listener", deadline, () => {
      if (!sameProcess(appIdentity)) fail("Packaged app exited before CDP became ready");
      return assertListenerOwnership({
        port: cdpPort,
        ownerPid: appIdentity.pid,
        appPath,
        label: "CDP",
      });
    });
    cdpIdentities = cdpListener.identities;
    browser = await waitUntil("packaged app CDP", deadline, async () => {
      if (!sameProcess(appIdentity)) fail("Packaged app exited before CDP became ready");
      const currentCdpOwners = assertListenerOwnership({
        port: cdpPort,
        ownerPid: appIdentity.pid,
        appPath,
        label: "CDP",
      });
      if (!currentCdpOwners) return null;
      return chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`).catch(() => null);
    });
    const connectedCdpListener = assertListenerOwnership({
      port: cdpPort,
      ownerPid: appIdentity.pid,
      appPath,
      label: "CDP after connect",
    });
    if (
      !connectedCdpListener ||
      connectedCdpListener.identities.some(
        (identity) =>
          !cdpIdentities.some(
            (before) => before.pid === identity.pid && before.startedAt === identity.startedAt,
          ),
      )
    ) {
      fail("CDP listener owner changed while connecting");
    }
    const page = await waitUntil(
      "packaged app renderer",
      deadline,
      () =>
        browser
          .contexts()
          .flatMap((context) => context.pages())
          .find((candidate) => candidate.url().startsWith("openkals://app/")) ?? null,
    );
    await page.waitForFunction(
      () => Boolean(document.querySelector("#root")?.childElementCount),
      undefined,
      {
        timeout: Math.max(1, deadline - Date.now()),
      },
    );
    const preSignal = await waitUntil("isolated desktop-managed daemon", deadline, async () => {
      if (!sameProcess(appIdentity)) fail("Packaged app exited before daemon became ready");
      const status = await page
        .evaluate(() => window.openkalsDesktop.invoke("desktop_daemon_status"))
        .catch(() => null);
      if (
        status?.status !== "running" ||
        status.desktopManaged !== true ||
        status.home !== daemonHome ||
        status.listen !== listen ||
        !Number.isInteger(status.pid)
      )
        return null;
      const settings = await page.evaluate(() =>
        window.openkalsDesktop.invoke("get_desktop_settings"),
      );
      if (
        settings?.daemon?.manageBuiltInDaemon !== true ||
        settings.daemon.keepRunningAfterQuit !== false
      ) {
        fail(`Unexpected quit settings: ${JSON.stringify(settings)}`);
      }
      const lock = JSON.parse(fs.readFileSync(path.join(daemonHome, "openkals.pid"), "utf8"));
      if (lock.pid !== status.pid || lock.desktopManaged !== true)
        fail("Isolated daemon PID lock disagrees with desktop status");
      const parents = processParents();
      if (!isDescendant(status.pid, appIdentity.pid, parents)) {
        fail(`Managed daemon PID ${status.pid} is not a child of app PID ${appIdentity.pid}`);
      }
      const daemonListener = assertListenerOwnership({
        port: daemonPort,
        ownerPid: status.pid,
        appPath,
        label: "Daemon",
      });
      if (!daemonListener) return null;
      daemonIdentity = processIdentity(status.pid);
      listenerIdentities = daemonListener.identities;
      if (!daemonIdentity || listenerIdentities.some((identity) => !identity)) return null;
      if (
        daemonIdentity.executables.every(
          (executable) => !executable.startsWith(`${appPath}${path.sep}`),
        )
      ) {
        fail(`Managed daemon PID ${status.pid} executable is outside reviewed app bundle`);
      }
      return {
        app: appIdentity,
        cdpListener,
        status,
        settings,
        lock,
        daemon: daemonIdentity,
        listeners: daemonListener.owners,
        listenerProcesses: listenerIdentities,
      };
    });
    evidence.preSignal = preSignal;
    writeJson(path.join(outputDir, "pre-signal.json"), preSignal);
    if (!sameProcess(appIdentity)) fail("App PID identity changed immediately before SIGTERM");
    const exitPromise = new Promise((resolve) =>
      child.once("exit", (code, signal) => resolve({ code, signal })),
    );
    if (!safeSignal(appIdentity, "SIGTERM")) fail("App PID identity changed before SIGTERM");
    const exit = await Promise.race([exitPromise, delay(EXIT_TIMEOUT_MS, { timedOut: true })]);
    if (exit.timedOut) fail("Packaged app did not exit after targeted SIGTERM");
    const gone = await waitUntil(
      "managed daemon PID and listener shutdown",
      Date.now() + EXIT_TIMEOUT_MS,
      () => {
        const owners = listenerOwners(daemonPort);
        return !stillAlive(daemonIdentity.pid) && owners.length === 0
          ? { daemonAlive: false, listeners: owners }
          : null;
      },
    );
    evidence.postSignal = { exit, ...gone, recordedAt: new Date().toISOString() };
    if (exit.code !== 0 || exit.signal !== null)
      fail(`Packaged app exit was ${JSON.stringify(exit)}, expected code 0`);
    const desktopLog = fs.existsSync(path.join(userData, "logs", "main.log"))
      ? fs.readFileSync(path.join(userData, "logs", "main.log"), "utf8")
      : "";
    const allLogs = [
      stdout.join(""),
      stderr.join(""),
      desktopLog,
      fs.existsSync(path.join(daemonHome, "daemon.log"))
        ? fs.readFileSync(path.join(daemonHome, "daemon.log"), "utf8")
        : "",
    ].join("\n");
    const appOutput = stdout.join("");
    const requested = appOutput.includes(
      `[desktop daemon] desktop daemon stop requested { pid: ${appIdentity.pid}, reason: 'quit'`,
    );
    const completionStart = appOutput.indexOf("[desktop daemon] desktop daemon stop completed {");
    const completionEnd = completionStart < 0 ? -1 : appOutput.indexOf("\n}", completionStart);
    const completion = completionEnd < 0 ? "" : appOutput.slice(completionStart, completionEnd + 2);
    const expectedCompletion = [
      `pid: ${appIdentity.pid}`,
      "reason: 'quit'",
      "action: 'stopped'",
      `home: '${daemonHome}'`,
      `pid: '${daemonIdentity.pid}'`,
      "forced: false",
      "usedLifecycleRpc: true",
      "reason: 'lifecycle_shutdown_rpc'",
      "message: 'Daemon stopped gracefully'",
    ];
    if (!requested || expectedCompletion.some((fragment) => !completion.includes(fragment))) {
      fail("Captured app stdout lacks owned graceful managed-daemon quit completion");
    }
    if (FORBIDDEN_LOG.test(allLogs))
      fail("Packaged quit logs contain an uncaught/destroyed/stop error");
    evidence.passed = true;
  } catch (error) {
    evidence.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.exitCode = 1;
  } finally {
    evidence.artifactErrors = [];
    const attempt = async (label, action) => {
      try {
        return await action();
      } catch (error) {
        evidence.artifactErrors.push({ label, error: String(error) });
        evidence.passed = false;
        process.exitCode = 1;
        return null;
      }
    };
    await attempt("capture stdout", () =>
      fs.writeFileSync(path.join(outputDir, "app-stdout.log"), stdout.join("")),
    );
    await attempt("capture stderr", () =>
      fs.writeFileSync(path.join(outputDir, "app-stderr.log"), stderr.join("")),
    );
    await attempt("capture desktop log", () =>
      copyIfPresent(
        path.join(userData, "logs", "main.log"),
        path.join(outputDir, "desktop-main.log"),
      ),
    );
    await attempt("capture daemon log", () =>
      copyIfPresent(path.join(daemonHome, "daemon.log"), path.join(outputDir, "daemon.log")),
    );
    evidence.beforeCleanup = await attempt("before-cleanup process snapshot", () => ({
      appAlive: appIdentity ? sameProcess(appIdentity) : null,
      daemonAlive: daemonIdentity ? sameProcess(daemonIdentity) : null,
      listenerOwners: listenerOwners(daemonPort),
      cdpOwners: listenerOwners(cdpPort),
    }));
    if (!daemonIdentity) {
      const recovered = await attempt("recover isolated daemon identity", () =>
        recoverIsolatedDaemonIdentity({
          daemonHome,
          listen,
          daemonPort,
          appIdentity,
          appPath,
        }),
      );
      if (recovered) {
        daemonIdentity = recovered.daemon;
        listenerIdentities = recovered.listeners;
      }
    }
    if (!spawnSignature && child?.pid && child.exitCode === null && child.signalCode === null) {
      spawnSignature = await attempt("derive direct child signature for cleanup", () =>
        directChildSignature(child.pid, executablePath),
      );
      evidence.fallbackSignatureDerived = spawnSignature !== null;
    }
    const cleanupIdentities = Array.from(
      new Map(
        [appIdentity, ...cdpIdentities, ...listenerIdentities, daemonIdentity]
          .filter(Boolean)
          .map((identity) => [identity.pid, identity]),
      ).values(),
    );
    if (
      !appIdentity &&
      child?.pid &&
      child.exitCode === null &&
      child.signalCode === null &&
      sameDirectChild(spawnSignature, executablePath)
    ) {
      await attempt("direct child fallback SIGTERM", () => {
        const sent = child.kill("SIGTERM");
        evidence.cleanup.push({
          pid: child.pid,
          signal: sent ? "SIGTERM" : "skipped",
          owner: "spawn handle",
        });
      });
    }
    for (const identity of cleanupIdentities) {
      await attempt(`cleanup SIGTERM ${identity.pid}`, () => {
        const sent = safeSignal(identity, "SIGTERM");
        if (sent) evidence.cleanup.push({ pid: identity.pid, signal: "SIGTERM" });
      });
    }
    await delay(1_000);
    if (
      !appIdentity &&
      child?.pid &&
      child.exitCode === null &&
      child.signalCode === null &&
      sameDirectChild(spawnSignature, executablePath)
    ) {
      await attempt("direct child fallback SIGKILL", () => {
        const sent = child.kill("SIGKILL");
        evidence.cleanup.push({
          pid: child.pid,
          signal: sent ? "SIGKILL" : "skipped",
          owner: "spawn handle",
        });
      });
    }
    if (
      !appIdentity &&
      child?.pid &&
      child.exitCode === null &&
      child.signalCode === null &&
      stillAlive(child.pid)
    ) {
      evidence.artifactErrors.push({
        label: "unverified direct child remains",
        error: `Refused to signal PID ${child.pid} without matching captured start time and exact executable`,
      });
      evidence.passed = false;
      process.exitCode = 1;
    }
    for (const identity of cleanupIdentities) {
      await attempt(`cleanup SIGKILL ${identity.pid}`, () => {
        const sent = safeSignal(identity, "SIGKILL");
        if (sent) evidence.cleanup.push({ pid: identity.pid, signal: "SIGKILL" });
      });
    }
    await attempt("disconnect CDP", () => browser?.close());
    evidence.afterCleanup = await attempt("after-cleanup process snapshot", () => ({
      appAlive: appIdentity ? sameProcess(appIdentity) : null,
      daemonAlive: daemonIdentity ? sameProcess(daemonIdentity) : null,
      directChildAlive: child?.pid ? stillAlive(child.pid) : false,
      isolatedLockOwnerAlive: isolatedLockOwnerAlive(daemonHome, listen),
      listenerOwners: listenerOwners(daemonPort),
      cdpOwners: listenerOwners(cdpPort),
    }));
    if (
      !evidence.afterCleanup ||
      evidence.afterCleanup.appAlive ||
      evidence.afterCleanup.daemonAlive ||
      evidence.afterCleanup.directChildAlive ||
      evidence.afterCleanup.isolatedLockOwnerAlive ||
      evidence.afterCleanup.listenerOwners.length > 0 ||
      evidence.afterCleanup.cdpOwners.length > 0
    ) {
      evidence.passed = false;
      process.exitCode = 1;
      evidence.artifactErrors.push({
        label: "residual owned process or listener",
        error: JSON.stringify(evidence.afterCleanup),
      });
    }
    await attempt("write result", () => writeJson(path.join(outputDir, "result.json"), evidence));
    await attempt("write checksums", () => {
      const hashes = {};
      for (const name of [
        "pre-signal.json",
        "app-stdout.log",
        "app-stderr.log",
        "desktop-main.log",
        "daemon.log",
        "result.json",
      ]) {
        const filePath = path.join(outputDir, name);
        if (fs.existsSync(filePath))
          hashes[name] = createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
      }
      writeJson(path.join(outputDir, "sha256.json"), hashes);
    });
    console.log(`${evidence.passed ? "PASS" : "FAIL"} packaged managed quit: ${outputDir}`);
    if (!evidence.passed) console.error(evidence.error);
  }
}

await run();
