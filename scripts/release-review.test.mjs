import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { load } from "js-yaml";

const repoRoot = new URL("../", import.meta.url);
const workflowPath = new URL(".github/workflows/release-review.yml", repoRoot);
const signedSource = "db26aeb2f362da42be6e464e463cdb5590345e7f";
const publisherSource = "dd6024f74185177ad770a1e2c1d338a0e2cbd958";
const autoUpdaterTestSource = "ebef5fc713e8be88e014c1b05bd257bb46353e09";
const sdkSource = "44e9407412a3441aa73d468a93c7d6353eef7765";
const machineResultSource = "454d11aff97a5a76a7ebf67ae67e2c0e3054624a";
const publisherPaths =
  "packages/desktop/scripts/firebase-release-publish.mjs packages/desktop/scripts/firebase-release-publish.test.mjs";
const autoUpdaterTestPath = "packages/desktop/src/features/auto-updater.test.ts";
const sdkPaths =
  "packages/client/src/index.ts packages/client/src/agent-history-api.test.ts public-docs/sdk/reference.md";
const machineResultPaths =
  "docs/timeline-sync.md packages/server/src/server/agent/agent-manager.test.ts packages/server/src/server/agent/agent-manager.ts packages/server/src/server/agent/agent-timeline-store-types.ts packages/server/src/server/agent/agent-timeline-store.ts packages/server/src/server/agent/assistant-message-projection.test.ts packages/server/src/server/agent/assistant-message-projection.ts packages/server/src/server/agent/durable-timeline-buffer.test.ts packages/server/src/server/agent/file-agent-timeline-store.test.ts packages/server/src/server/agent/file-agent-timeline-store.ts packages/server/src/server/agent/providers/codex-app-server-agent.ts";
const provenanceCommand = `git diff --exit-code ${signedSource} HEAD -- . ':!packages/desktop/e2e/packaged-app-smoke.js' ':!.github/workflows/release-review.yml' ':!scripts/release-review.test.mjs' ':!packages/desktop/scripts/firebase-release-publish.mjs' ':!packages/desktop/scripts/firebase-release-publish.test.mjs' ':!${autoUpdaterTestPath}' ':!packages/client/src/index.ts' ':!packages/client/src/agent-history-api.test.ts' ':!public-docs/sdk/reference.md' ':!docs/timeline-sync.md' ':!packages/server/src/server/agent/agent-manager.test.ts' ':!packages/server/src/server/agent/agent-manager.ts' ':!packages/server/src/server/agent/agent-timeline-store-types.ts' ':!packages/server/src/server/agent/agent-timeline-store.ts' ':!packages/server/src/server/agent/assistant-message-projection.test.ts' ':!packages/server/src/server/agent/assistant-message-projection.ts' ':!packages/server/src/server/agent/durable-timeline-buffer.test.ts' ':!packages/server/src/server/agent/file-agent-timeline-store.test.ts' ':!packages/server/src/server/agent/file-agent-timeline-store.ts' ':!packages/server/src/server/agent/providers/codex-app-server-agent.ts'`;
const publisherCommand = `git diff --exit-code ${publisherSource} HEAD -- ${publisherPaths}`;
const autoUpdaterTestCommand = `git diff --exit-code ${autoUpdaterTestSource} HEAD -- ${autoUpdaterTestPath}`;
const sdkCommand = `git diff --exit-code ${sdkSource} HEAD -- ${sdkPaths}`;
const machineResultCommand = `git diff --exit-code ${machineResultSource} HEAD -- ${machineResultPaths}`;
const testFiles = [
  "packages/client/src/agent-history-api.test.ts",
  "packages/desktop/scripts/bundled-factory-plugin-stage.test.mjs",
  "packages/desktop/scripts/firebase-release-build.test.mjs",
  "packages/desktop/scripts/firebase-release-plan.test.mjs",
  "packages/desktop/scripts/firebase-release-publish.test.mjs",
  "packages/desktop/scripts/mac-signing-config.test.mjs",
  "packages/desktop/src/account/credential-store.test.ts",
  "packages/desktop/src/account/firebase-account-service.test.ts",
  "packages/desktop/src/account/firebase-auth-sdk.test.ts",
  "packages/desktop/src/features/app-update-rollout.test.ts",
  "packages/desktop/src/features/app-update-service.test.ts",
  "packages/desktop/src/features/auto-updater.test.ts",
  "packages/desktop/src/features/billing-release-update-provider.test.ts",
  "packages/server/src/server/agent/agent-manager.test.ts",
  "packages/server/src/server/agent/assistant-message-projection.test.ts",
  "packages/server/src/server/agent/durable-timeline-buffer.test.ts",
  "packages/server/src/server/agent/file-agent-timeline-store.test.ts",
  "packages/server/src/server/agent/providers/codex-app-server-agent.test.ts",
];

function workflow() {
  return load(readFileSync(workflowPath, "utf8"));
}

function commands(subject) {
  return subject.jobs.review.steps.flatMap((step) =>
    (step.run ?? "")
      .replaceAll(/\\\r?\n\s*/g, " ")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
}

test("release review runs only on its explicit check-only branch", () => {
  const subject = workflow();
  assert.deepEqual(subject.on, { push: { branches: ["codex/release-0.79-ci"] } });
  assert.deepEqual(subject.permissions, { contents: "read" });
  assert.equal(subject.concurrency["cancel-in-progress"], true);
  assert.equal(typeof subject.concurrency.group, "string");
  assert.deepEqual(subject.defaults, { run: { shell: "bash" } });
  assert.deepEqual(Object.keys(subject.jobs), ["review"]);
  assert.equal(subject.jobs.review["runs-on"], "ubuntu-24.04");
  assert.equal(subject.jobs.review["timeout-minutes"], 30);
  assert.deepEqual(subject.env, {
    NODE_OPTIONS: "--max-old-space-size=2048",
    ONNXRUNTIME_NODE_INSTALL: "skip",
    ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
  });
  for (const key of Object.keys(subject.jobs.review)) {
    assert.ok(["name", "runs-on", "timeout-minutes", "steps"].includes(key), key);
  }
});

test("release review exposes no provider or cloud credentials to checked-out code", () => {
  const subject = workflow();
  const actions = subject.jobs.review.steps.filter((step) => step.uses);
  assert.deepEqual(
    actions.map((step) => [step.uses, step.with]),
    [
      [
        "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
        { "fetch-depth": 0, "persist-credentials": false },
      ],
      [
        "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
        { "node-version": "22", cache: "npm" },
      ],
    ],
  );
  for (const step of subject.jobs.review.steps) {
    for (const key of Object.keys(step)) {
      assert.ok(["name", "uses", "with", "run"].includes(key), key);
    }
    assert.notEqual(Boolean(step.uses), Boolean(step.run));
  }
  assert.doesNotMatch(JSON.stringify(subject), /\$\{\{\s*(?:secrets|vars)\./);
});

test("release review retains signed-source provenance and only executes approved checks", () => {
  const planned = commands(workflow());
  const ancestry = `git merge-base --is-ancestor ${signedSource} HEAD`;
  const regularCommands = [
    ancestry,
    provenanceCommand,
    publisherCommand,
    autoUpdaterTestCommand,
    sdkCommand,
    machineResultCommand,
    "git rev-parse HEAD",
    "npm ci --no-audit --no-fund",
    "node --test scripts/release-review.test.mjs",
    "npm run format:check",
    "npm run lint",
    "npm run build:client",
    "npm run build:highlight",
    "npm run build:plugin",
    "npm run build:relay",
    "npm run build --workspace=@openkals/server",
    "npm run build --workspace=@openkals/cli",
    "npm run typecheck",
    "git diff --exit-code",
  ];
  const vitestCommands = planned.filter((command) => command.startsWith("npx "));
  assert.equal(vitestCommands.length, 1);
  assert.deepEqual(
    planned.filter((command) => !command.startsWith("npx ")),
    regularCommands,
  );
  assert.ok(planned.indexOf(vitestCommands[0]) > planned.indexOf("npm run typecheck"));
  assert.equal(planned.at(-1), "git diff --exit-code");

  const args = vitestCommands[0].split(/\s+/);
  assert.deepEqual(args.splice(0, 4), ["npx", "--no-install", "vitest", "run"]);
  assert.deepEqual(args.filter((arg) => arg.startsWith("--")).sort(), [
    "--bail=1",
    "--maxWorkers=1",
    "--no-file-parallelism",
  ]);
  assert.deepEqual(args.filter((arg) => !arg.startsWith("--")).sort(), testFiles);
  for (const testPath of testFiles) assert.ok(existsSync(new URL(testPath, repoRoot)), testPath);
});

test("the workflow's Git guard accepts tooling changes and rejects changed product bytes", () => {
  const root = mkdtempSync(path.join(tmpdir(), "openfactory-review-guard-"));
  const options = {
    cwd: root,
    encoding: "utf8",
    timeout: 5_000,
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_COUNT: "0",
    },
  };
  const git = (...args) => {
    const result = spawnSync("git", args, options);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const guardLines = commands(workflow()).slice(0, 6);
  // Assert the exact shell commands before executing them against the fixture.
  assert.equal(guardLines[0], `git merge-base --is-ancestor ${signedSource} HEAD`);
  assert.equal(guardLines[1], provenanceCommand);
  assert.equal(guardLines[2], publisherCommand);
  assert.equal(guardLines[3], autoUpdaterTestCommand);
  assert.equal(guardLines[4], sdkCommand);
  assert.equal(guardLines[5], machineResultCommand);
  const runGuard = (
    base,
    publisher = base,
    autoUpdaterTest = base,
    sdk = base,
    machineResult = base,
  ) =>
    spawnSync(
      "bash",
      [
        "-e",
        "-o",
        "pipefail",
        "-c",
        guardLines
          .join("\n")
          .replaceAll(signedSource, base)
          .replaceAll(publisherSource, publisher)
          .replaceAll(autoUpdaterTestSource, autoUpdaterTest)
          .replaceAll(sdkSource, sdk)
          .replaceAll(machineResultSource, machineResult),
      ],
      options,
    );

  try {
    git("init", "--quiet");
    git("config", "user.name", "Release QA");
    git("config", "user.email", "release-qa@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.hooksPath", "/dev/null");
    writeFileSync(path.join(root, "product.txt"), "signed product bytes\n");
    git("add", "product.txt");
    git("commit", "--quiet", "-m", "fixture signed source");
    const base = git("rev-parse", "HEAD");
    assert.equal(runGuard(base).status, 0);

    mkdirSync(path.join(root, ".github/workflows"), { recursive: true });
    writeFileSync(path.join(root, ".github/workflows/release-review.yml"), "review tooling\n");
    git("add", ".github/workflows/release-review.yml");
    git("commit", "--quiet", "-m", "fixture review tooling");
    assert.equal(runGuard(base).status, 0);

    const publisherPath = path.join(root, "packages/desktop/scripts/firebase-release-publish.mjs");
    mkdirSync(path.dirname(publisherPath), { recursive: true });
    writeFileSync(publisherPath, "approved publisher tooling\n");
    git("add", "packages/desktop/scripts/firebase-release-publish.mjs");
    git("commit", "--quiet", "-m", "fixture publisher tooling");
    const approvedPublisher = git("rev-parse", "HEAD");
    assert.equal(runGuard(base, approvedPublisher).status, 0);
    assert.equal(runGuard(base).status, 1);
    writeFileSync(publisherPath, "unreviewed publisher change\n");
    git("add", "packages/desktop/scripts/firebase-release-publish.mjs");
    git("commit", "--quiet", "-m", "fixture changed publisher");
    assert.equal(runGuard(base, approvedPublisher).status, 1);
    const updatedPublisher = git("rev-parse", "HEAD");
    assert.equal(runGuard(base, updatedPublisher).status, 0);

    const fixtureAutoUpdaterTestPath = path.join(
      root,
      "packages/desktop/src/features/auto-updater.test.ts",
    );
    mkdirSync(path.dirname(fixtureAutoUpdaterTestPath), { recursive: true });
    writeFileSync(fixtureAutoUpdaterTestPath, "approved reviewed test\n");
    git("add", "packages/desktop/src/features/auto-updater.test.ts");
    git("commit", "--quiet", "-m", "fixture approved updater test");
    const approvedAutoUpdaterTest = git("rev-parse", "HEAD");
    assert.equal(runGuard(base, updatedPublisher, approvedAutoUpdaterTest).status, 0);
    assert.equal(runGuard(base, updatedPublisher).status, 1);
    writeFileSync(fixtureAutoUpdaterTestPath, "unreviewed updater test\n");
    git("add", "packages/desktop/src/features/auto-updater.test.ts");
    git("commit", "--quiet", "-m", "fixture unapproved updater test");
    assert.equal(runGuard(base, updatedPublisher, approvedAutoUpdaterTest).status, 1);
    const updatedAutoUpdaterTest = git("rev-parse", "HEAD");
    assert.equal(runGuard(base, updatedPublisher, updatedAutoUpdaterTest).status, 0);

    const sdkFiles = [
      ["packages/client/src/index.ts", "approved SDK source\n"],
      ["packages/client/src/agent-history-api.test.ts", "approved SDK test\n"],
      ["public-docs/sdk/reference.md", "approved SDK reference\n"],
    ];
    for (const [relativePath, contents] of sdkFiles) {
      const absolutePath = path.join(root, relativePath);
      mkdirSync(path.dirname(absolutePath), { recursive: true });
      writeFileSync(absolutePath, contents);
    }
    git("add", ...sdkFiles.map(([relativePath]) => relativePath));
    git("commit", "--quiet", "-m", "fixture approved SDK source");
    const approvedSdk = git("rev-parse", "HEAD");
    assert.equal(runGuard(base, updatedPublisher, updatedAutoUpdaterTest, approvedSdk).status, 0);
    assert.equal(runGuard(base, updatedPublisher, updatedAutoUpdaterTest).status, 1);
    writeFileSync(path.join(root, sdkFiles[0][0]), "unreviewed SDK source\n");
    git("add", sdkFiles[0][0]);
    git("commit", "--quiet", "-m", "fixture changed SDK source");
    assert.equal(runGuard(base, updatedPublisher, updatedAutoUpdaterTest, approvedSdk).status, 1);
    const updatedSdk = git("rev-parse", "HEAD");
    assert.equal(runGuard(base, updatedPublisher, updatedAutoUpdaterTest, updatedSdk).status, 0);

    const machineFiles = [
      ["docs/timeline-sync.md", "approved timeline documentation\n"],
      ["packages/server/src/server/agent/agent-manager.test.ts", "approved manager test\n"],
      ["packages/server/src/server/agent/agent-manager.ts", "approved manager source\n"],
      ["packages/server/src/server/agent/agent-timeline-store-types.ts", "approved store types\n"],
      ["packages/server/src/server/agent/agent-timeline-store.ts", "approved store source\n"],
      [
        "packages/server/src/server/agent/assistant-message-projection.test.ts",
        "approved projection test\n",
      ],
      [
        "packages/server/src/server/agent/assistant-message-projection.ts",
        "approved projection source\n",
      ],
      [
        "packages/server/src/server/agent/durable-timeline-buffer.test.ts",
        "approved buffer test\n",
      ],
      [
        "packages/server/src/server/agent/file-agent-timeline-store.test.ts",
        "approved file test\n",
      ],
      ["packages/server/src/server/agent/file-agent-timeline-store.ts", "approved file source\n"],
      [
        "packages/server/src/server/agent/providers/codex-app-server-agent.ts",
        "approved Codex provider source\n",
      ],
    ];
    for (const [relativePath, contents] of machineFiles) {
      const absolutePath = path.join(root, relativePath);
      mkdirSync(path.dirname(absolutePath), { recursive: true });
      writeFileSync(absolutePath, contents);
    }
    git("add", ...machineFiles.map(([relativePath]) => relativePath));
    git("commit", "--quiet", "-m", "fixture approved machine result source");
    const approvedMachineResult = git("rev-parse", "HEAD");
    assert.equal(
      runGuard(base, updatedPublisher, updatedAutoUpdaterTest, updatedSdk, approvedMachineResult)
        .status,
      0,
    );
    assert.equal(runGuard(base, updatedPublisher, updatedAutoUpdaterTest, updatedSdk).status, 1);
    writeFileSync(path.join(root, machineFiles[1][0]), "unreviewed manager test\n");
    git("add", machineFiles[1][0]);
    git("commit", "--quiet", "-m", "fixture changed machine result source");
    assert.equal(
      runGuard(base, updatedPublisher, updatedAutoUpdaterTest, updatedSdk, approvedMachineResult)
        .status,
      1,
    );
    const updatedMachineResult = git("rev-parse", "HEAD");
    assert.equal(
      runGuard(base, updatedPublisher, updatedAutoUpdaterTest, updatedSdk, updatedMachineResult)
        .status,
      0,
    );

    writeFileSync(path.join(root, "product.txt"), "unreviewed product bytes\n");
    git("add", "product.txt");
    git("commit", "--quiet", "-m", "fixture product change");
    assert.equal(
      runGuard(base, updatedPublisher, updatedAutoUpdaterTest, updatedSdk, updatedMachineResult)
        .status,
      1,
    );
    assert.equal(runGuard("0".repeat(40)).status, 128);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
