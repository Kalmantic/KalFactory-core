import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  isParkedOverlayBranch,
  resolveFactoryPluginCheckout,
} from "./checkout-factory-plugin-path.mjs";
import { FIREBASE_RELEASE_ARCHES } from "./firebase-release-plan.mjs";
import distributionContract from "../../../scripts/distribution.cjs";

const { resolveDistribution } = distributionContract;
import publicServices from "../../../scripts/public-services.cjs";
const { publicServiceEnvironment, firebasePublicConfiguration } = publicServices;

const execFileAsync = promisify(execFile);
const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(desktopRoot, "../..");
export const RELEASE_BUILD_NODE_HEAP_MIB = 4096;

/**
 * The SDK a native module builds against.
 *
 * `xcrun --show-sdk-path` resolves to the Command Line Tools SDK when the
 * Command Line Tools are installed alongside a full Xcode, and that SDK can be
 * newer than the selected Xcode's own. Its `.tbd` files then name targets the
 * bundled linker rejects, and every native rebuild in the pack fails with
 * "unknown architecture" on `arm64e.x1`. `xcrun -sdk macosx` asks for the
 * platform SDK of the selected developer directory, which is the one the
 * toolchain can actually link against.
 */
export async function macosSdkRoot() {
  try {
    const result = await execFileAsync("xcrun", ["-sdk", "macosx", "--show-sdk-path"]);
    const sdk = result.stdout?.trim();
    if (sdk) return sdk;
  } catch {
    /* fall through to the ambient value */
  }
  return process.env.SDKROOT;
}

export function candidateDistribution(environment = process.env) {
  return resolveDistribution(environment).id;
}

export function releaseBuildEnvironment(environment, sdkRoot = environment.SDKROOT) {
  environment = publicServiceEnvironment(environment);
  firebasePublicConfiguration(environment);
  const inherited = environment.NODE_OPTIONS?.trim() ?? "";
  const withoutHeapCap = inherited
    .replace(/(^|\s)--max[-_]old[-_]space[-_]size(?:=\S+|\s+\S+)/g, "$1")
    .trim()
    .replace(/\s+/g, " ");
  return {
    ...environment,
    SDKROOT: sdkRoot,
    NODE_OPTIONS: [withoutHeapCap, `--max-old-space-size=${String(RELEASE_BUILD_NODE_HEAP_MIB)}`]
      .filter(Boolean)
      .join(" "),
  };
}

export function parseReleaseBuildArgs(argv, environment = process.env) {
  resolveDistribution(environment);
  const result = {
    execute: false,
    localOnly: false,
    deferSmoke: false,
    allowFollowUpSource: false,
    channel: "stable",
    outputDir: null,
    pluginRoot: resolveFactoryPluginCheckout(repoRoot, environment),
    notaryProfile: environment.APPLE_KEYCHAIN_PROFILE?.trim() || null,
  };
  const seen = new Set();
  const names = {
    "--out": "outputDir",
    "--channel": "channel",
    "--plugin-source": "pluginRoot",
    "--notary-profile": "notaryProfile",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (seen.has(flag)) throw new Error(`Duplicate argument: ${flag}`);
    seen.add(flag);
    if (flag === "--local-only") {
      result.localOnly = true;
      continue;
    }
    if (flag === "--execute") {
      result.execute = true;
      continue;
    }
    if (flag === "--defer-smoke") {
      result.deferSmoke = true;
      continue;
    }
    if (flag === "--allow-follow-up-source") {
      result.allowFollowUpSource = true;
      continue;
    }
    const field = names[flag];
    if (!field) throw new Error(`Unknown argument: ${flag}`);
    const value = argv[++index];
    if (!value?.trim() || value.startsWith("--")) throw new Error(`Missing value: ${flag}`);
    result[field] = value;
  }
  if (!result.outputDir || !path.isAbsolute(result.outputDir)) {
    throw new Error("--out must be a new absolute directory");
  }
  if (!path.isAbsolute(result.pluginRoot)) throw new Error("--plugin-source must be absolute");
  if (!["stable", "beta"].includes(result.channel)) throw new Error("Invalid release channel");
  if (!result.notaryProfile && !result.localOnly) {
    throw new Error("Set APPLE_KEYCHAIN_PROFILE or pass --notary-profile (profile name only)");
  }
  return {
    ...result,
    outputDir: path.resolve(result.outputDir),
    pluginRoot: path.resolve(result.pluginRoot),
  };
}

export function createReleaseBuildSteps(input) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(input.version)) {
    throw new Error("Invalid package version");
  }
  if (input.platform !== "darwin" || input.arch !== "arm64") {
    throw new Error("Signed macOS preparation requires an arm64 macOS host");
  }
  const steps = [
    {
      id: "build",
      command: "npm",
      args: [
        "run",
        "build:desktop",
        "--",
        "--mac",
        "--arm64",
        "--publish",
        "never",
        `-c.directories.output=${input.outputDir}`,
      ],
    },
  ];
  if (input.localOnly) {
    steps[0].args.push(
      "-c.mac.identity=-",
      "-c.mac.timestamp=none",
      "-c.mac.notarize=false",
      "-c.dmg.sign=false",
    );
    steps.push({
      id: "verify-local-app",
      command: "codesign",
      args: [
        "--verify",
        "--deep",
        "--strict",
        path.join(input.outputDir, "mac-arm64", "open-Factory.app"),
      ],
    });
    steps.push({
      id: "verify-local-dmg",
      command: "hdiutil",
      args: ["verify", path.join(input.outputDir, `Software-Factory-${input.version}-arm64.dmg`)],
    });
    return steps;
  }
  for (const arch of FIREBASE_RELEASE_ARCHES) {
    const dmg = path.join(input.outputDir, `Software-Factory-${input.version}-${arch}.dmg`);
    steps.push(
      { id: `verify-dmg-${arch}`, command: "codesign", args: ["--verify", "--strict", dmg] },
      {
        id: `notarize-dmg-${arch}`,
        command: "xcrun",
        args: ["notarytool", "submit", dmg, "--keychain-profile", input.notaryProfile, "--wait"],
      },
      { id: `staple-dmg-${arch}`, command: "xcrun", args: ["stapler", "staple", dmg] },
    );
    if (input.deferSmoke) {
      steps.push({
        id: `validate-staple-dmg-${arch}`,
        command: "xcrun",
        args: ["stapler", "validate", dmg],
      });
    }
  }
  if (!input.deferSmoke) {
    const appDirectory = "mac-arm64";
    steps.push({
      id: "packaged-smoke-native-architecture",
      command: process.execPath,
      args: [
        path.join(repoRoot, "packages/desktop/e2e/packaged-app-smoke.js"),
        "--app",
        path.join(input.outputDir, appDirectory, "open-Factory.app"),
      ],
    });
    steps.push({
      id: "prepare-verified-artifacts",
      command: "npm",
      args: [
        "run",
        "update:prepare",
        "--workspace=@openkals/desktop",
        "--",
        "--release-dir",
        input.outputDir,
        "--channel",
        input.channel,
        "--out",
        path.join(input.outputDir, "firebase-plan"),
      ],
    });
  }
  return steps;
}

export async function inspectCandidateBuild({
  outputDir,
  version,
  channel,
  sources,
  completed,
  localOnly = false,
}) {
  const filename = `Software-Factory-${version}-arm64.dmg`;
  const dmgPath = path.join(outputDir, filename);
  const metadata = await lstat(dmgPath);
  if (!metadata.isFile()) throw new Error("Candidate DMG must be a regular file");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(dmgPath)) hash.update(chunk);
  return {
    kind: "candidate-only",
    notarizationPending: localOnly,
    signature: localOnly ? "ad-hoc-local-testing" : "developer-id",
    version,
    buildStamp: process.env.OPENKALS_BUILD_STAMP?.trim() || null,
    channel,
    sourceCommits: Object.fromEntries(sources.map((source) => [source.name, source.commit])),
    dmg: { filename, sizeBytes: metadata.size, sha256: hash.digest("hex") },
    completed,
    smokePending: true,
    publishable: false,
    published: false,
  };
}

// A frozen release ships from its own branch while main keeps moving (docs/release.md).
const RELEASE_BRANCH = /^release\/\d+(\.\d+)*$/;

export function assertReleaseSources(sources, options = {}) {
  for (const source of sources) {
    if (isParkedOverlayBranch(source.branch))
      throw new Error(`${source.name} is a parked overlay checkout`);
    const shipping = source.branch === "main" || RELEASE_BRANCH.test(source.branch ?? "");
    if (!shipping && !options.allowFollowUpSource)
      throw new Error(`${source.name} must be on main or a release/<version> branch`);
    if (source.dirty)
      throw new Error(
        `${source.name} has uncommitted changes; preserve and review them before building`,
      );
    if (!/^[a-f0-9]{40}$/.test(source.commit))
      throw new Error(`${source.name} has no resolved commit`);
    // A commit that only exists on this machine cannot be handed over or
    // reproduced. The build takes the pushed tree, so the tree must be pushed.
    if (!options.allowFollowUpSource && source.pushed === false)
      throw new Error(
        `${source.name} has commits that are not on ${source.upstream ?? "its remote"}; push them before building`,
      );
  }
}

export async function createExclusiveOutputDirectory(outputDir) {
  // The preflight access check is useful for a clear error, but it cannot claim
  // a path. The final mkdir must be exclusive so a concurrent build cannot
  // appear between that check and the first write.
  await mkdir(path.dirname(outputDir), { recursive: true });
  try {
    await mkdir(outputDir);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
      throw new Error(
        "Output exists or was claimed concurrently; use a new directory. Existing files were left unchanged.",
        { cause: error },
      );
    }
    throw error;
  }
}

export async function executeReleaseBuild(
  { steps, sources, allowFollowUpSource = false, deferSmoke = false },
  ports,
) {
  assertReleaseSources(sources, { allowFollowUpSource });
  // All read-only preconditions must pass before a directory, build, or Apple submission is created.
  await ports.assertOutputAbsent();
  await ports.begin(sources);
  const completed = [];
  for (const step of steps) {
    await ports.assertSourcesUnchanged(sources);
    await ports.run(step);
    completed.push(step.id);
    await ports.record({ completed: [...completed], sources });
  }
  await ports.assertSourcesUnchanged(sources);
  if (deferSmoke) {
    const candidate = await ports.inspectCandidate({ completed: [...completed], sources });
    await ports.assertSourcesUnchanged(sources);
    await ports.recordCandidate(candidate);
    return { completed, smokePending: true, published: false };
  }
  await ports.assertPublishablePlan();
  return { completed, published: false };
}

async function sourceState(name, cwd) {
  const git = async (...args) => {
    try {
      return (await execFileAsync("git", args, { cwd })).stdout.trim();
    } catch {
      return "";
    }
  };
  const branch = await git("branch", "--show-current");
  const commit = await git("rev-parse", "HEAD");
  const upstream = await git("rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}");
  const remoteCommit = upstream ? await git("rev-parse", upstream) : "";
  return {
    name,
    cwd,
    branch,
    commit,
    dirty: Boolean(await git("status", "--porcelain")),
    upstream: upstream || null,
    remoteCommit: remoteCommit || null,
    pushed: Boolean(upstream) && remoteCommit === commit,
  };
}

async function main() {
  const options = parseReleaseBuildArgs(process.argv.slice(2));
  const desktopPackage = JSON.parse(await readFile(path.join(desktopRoot, "package.json"), "utf8"));
  const rootPackage = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
  if (desktopPackage.version !== rootPackage.version)
    throw new Error("Host and desktop package versions differ");
  const input = {
    ...options,
    version: desktopPackage.version,
    platform: process.platform,
    arch: process.arch,
  };
  const readSources = () =>
    Promise.all([
      sourceState("KalFactory-core", repoRoot),
      sourceState("KalFactory-plugins", options.pluginRoot),
    ]);
  const sources = await readSources();
  const steps = createReleaseBuildSteps(input);
  if (!options.execute) {
    let blocker = null;
    try {
      assertReleaseSources(sources, { allowFollowUpSource: options.allowFollowUpSource });
    } catch (error) {
      blocker = error.message;
    }
    process.stdout.write(
      `${JSON.stringify({ dryRun: true, published: false, blocker, sources, steps }, null, 2)}\n`,
    );
    return;
  }
  const env = {
    ...process.env,
    OPENKALS_DISTRIBUTION: candidateDistribution(process.env),
    APPLE_KEYCHAIN_PROFILE: options.notaryProfile,
    ...(options.localOnly ? { CSC_IDENTITY_AUTO_DISCOVERY: "false" } : {}),
    OPENKALS_FACTORY_PLUGIN_SOURCE: options.pluginRoot,
    OPENKALS_DESKTOP_SMOKE: "0",
    OPENKALS_CANDIDATE_SMOKE: "1",
    OPENKALS_NOTARIZE: options.localOnly ? "0" : "1",
    OPENKALS_DESKTOP_SMOKE_ARTIFACT_DIR: path.join(options.outputDir, "smoke-evidence"),
    SDKROOT: await macosSdkRoot(),
  };
  const result = await executeReleaseBuild(
    {
      steps,
      sources,
      allowFollowUpSource: options.allowFollowUpSource,
      deferSmoke: options.deferSmoke,
    },
    {
      async assertOutputAbsent() {
        try {
          await access(options.outputDir);
        } catch (error) {
          if (error.code === "ENOENT") return;
          throw error;
        }
        throw new Error(
          "Output exists; use a new directory. Existing installers and evidence were left unchanged.",
        );
      },
      async begin() {
        await createExclusiveOutputDirectory(options.outputDir);
      },
      async assertSourcesUnchanged(expected) {
        const current = await readSources();
        assertReleaseSources(current, { allowFollowUpSource: options.allowFollowUpSource });
        if (JSON.stringify(current) !== JSON.stringify(expected))
          throw new Error("Source commits changed during preparation");
      },
      run(step) {
        return new Promise((resolve, reject) => {
          let settled = false;
          const settle = (handler, value) => {
            if (settled) return;
            settled = true;
            handler(value);
          };
          const child = spawn(step.command, step.args, {
            cwd: repoRoot,
            env: step.id === "build" ? releaseBuildEnvironment(env) : env,
            stdio: "inherit",
          });
          child.once("error", (error) => settle(reject, error));
          child.once("exit", (code, signal) =>
            code === 0
              ? settle(resolve)
              : settle(
                  reject,
                  new Error(
                    `${step.id} failed (${signal ?? code}); retained output: ${options.outputDir}`,
                  ),
                ),
          );
        });
      },
      async record(receipt) {
        // Each receipt is new; a failed later step cannot overwrite earlier evidence.
        await writeFile(
          path.join(options.outputDir, `prepare-step-${receipt.completed.length}.json`),
          `${JSON.stringify({ ...receipt, version: input.version, channel: input.channel, published: false }, null, 2)}\n`,
          { flag: "wx" },
        );
      },
      async assertPublishablePlan() {
        const plan = JSON.parse(
          await readFile(path.join(options.outputDir, "firebase-plan/publish-plan.json"), "utf8"),
        );
        if (plan.publishable !== true)
          throw new Error("Artifacts failed verification; publication remains blocked");
      },
      inspectCandidate({ completed, sources: candidateSources }) {
        return inspectCandidateBuild({
          outputDir: options.outputDir,
          version: input.version,
          channel: input.channel,
          localOnly: options.localOnly,
          sources: candidateSources,
          completed,
        });
      },
      async recordCandidate(candidate) {
        await writeFile(
          path.join(options.outputDir, "candidate-build-receipt.json"),
          `${JSON.stringify(candidate, null, 2)}\n`,
          { flag: "wx" },
        );
      },
    },
  );
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
