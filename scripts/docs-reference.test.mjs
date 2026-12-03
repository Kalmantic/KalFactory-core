import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const repoRoot = new URL("../", import.meta.url);

/**
 * The design docs point at the code they describe. A reference that no longer
 * resolves is a design that has drifted from the product.
 */
const DESIGN_DOCS = readdirSync(path.join(repoRoot.pathname, "docs"), { recursive: true })
  .filter((name) => typeof name === "string" && name.endsWith(".md"))
  // A plan document names the files it intends to create, so it is not a
  // contract about the code that exists today.
  .filter((name) => !name.startsWith("refactors" + path.sep))
  .map((name) => path.join("docs", name));

/**
 * A reference is a `path` or a `path:line` inside backticks.
 */
const LINE_REFERENCE =
  /`([A-Za-z0-9_./-]+\.(?:ts|tsx|mts|js|mjs|json|md|ya?ml)):(\d+)(?:-(\d+))?`/g;

/**
 * A pointer with no line number. Only repo-rooted paths are checked.
 */
const BARE_REFERENCE =
  /`((?:packages|docs|scripts|design|plugins|Software-Factory-Plugins)\/[A-Za-z0-9_./-]+)`/g;

/**
 * Pages a Factory station writes inside the user's project. They are not
 * repository documents, so the checker does not resolve them here.
 */
const PROJECT_ARTIFACTS = new Set([
  "docs/brief.md",
  "docs/handoff.md",
  "docs/plan.md",
  "docs/requirements.md",
  "docs/test-cases.md",
  "docs/verification.md",
]);

/**
 * Paths that name something outside this checkout: a sibling repository, a
 * generated native project, a build output or a glob.
 */
const EXTERNAL_PATHS = new Set([
  "plugins/profiler",
  "packages/app/ios",
  "packages/app/ios/",
  "packages/server/dist/server/web-ui",
  "packages/server/.env.test",
]);

/**
 * Illustrative paths. A doc writes them to name a shape, not a file that has
 * to exist.
 */
const EXAMPLE_PATHS = new Set([
  "packages/app/src/git/forges/acme.ts",
  "packages/app/src/git/forges/acme.view.tsx",
  "packages/server/src/services/acme-service.ts",
  "packages/app/src/components/icons/my-provider-icon.tsx",
]);

/**
 * An identifier in backticks, used as the claim a reference makes.
 */
const IDENTIFIER = /`([A-Za-z_][A-Za-z0-9_]*)`/g;

const REPO_PREFIXES = ["packages/", "docs/", "scripts/", "design/", "plugins/"];

function resolveReference(reference) {
  if (reference.startsWith("Software-Factory-Plugins/")) {
    const sibling = path.resolve(repoRoot.pathname, "..", "Software-Factory-Plugins");
    return existsSync(sibling)
      ? path.join(sibling, reference.slice("Software-Factory-Plugins/".length))
      : null;
  }
  if (!REPO_PREFIXES.some((prefix) => reference.startsWith(prefix))) {
    return null;
  }
  return path.join(repoRoot.pathname, reference);
}

/**
 * The claim a reference makes is the identifier named in the prose right before
 * it. `reviewedProviderSelection` (`src/intake/service.server.ts:3029`) claims
 * that line 3029 names that function.
 */
function claimedIdentifier(textBefore) {
  const cut = Math.max(
    textBefore.lastIndexOf(". "),
    textBefore.lastIndexOf("\n"),
    textBefore.lastIndexOf("|"),
    textBefore.lastIndexOf(";"),
  );
  const segment = textBefore.slice(cut + 1);
  const identifiers = [...segment.matchAll(IDENTIFIER)]
    .map((match) => match[1])
    .filter((value) => !/[./]/.test(value) && value.length > 2);
  return identifiers.length ? identifiers[identifiers.length - 1] : null;
}

function mentionsIdentifier(cited, identifier) {
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`).test(cited);
}

/**
 * The claims the design rests on. Each one names the code that has to keep
 * saying what the doc says it says.
 */
const LANDMARKS = [
  {
    reference: "packages/app/src/types/host-connection.ts:46",
    contains: "HostProfile",
  },
  {
    reference: "packages/protocol/src/messages.ts:138",
    contains: "TerminalProfile",
  },
  {
    reference: "packages/protocol/src/agent-types.ts:76",
    contains: "AgentModelDefinition",
  },
  {
    reference: "packages/protocol/src/agent-types.ts:107",
    contains: "ProviderSnapshotEntry",
  },
  {
    reference: "packages/protocol/src/agent-types.ts:487",
    contains: "AgentSessionConfig",
  },
  {
    reference: "packages/protocol/src/messages.ts:3573",
    contains: "ServerInfoStatusPayloadSchema",
  },
  {
    reference: "packages/protocol/src/messages.ts:850",
    contains: "AgentSnapshotPayload",
  },
  {
    reference: "packages/protocol/src/messages.ts:167",
    contains: "AgentProfile",
  },
  {
    reference: "packages/protocol/src/messages.ts:6750",
    contains: "WorkspaceScriptPayload",
  },
  {
    reference: "packages/protocol/src/messages.ts:3905",
    contains: "WorkspaceScriptHealthSchema",
  },
  {
    reference: "packages/protocol/src/messages.ts:6743",
    contains: "WorkspaceDescriptorPayload",
  },
  {
    reference: "packages/protocol/src/messages.ts:3921",
    contains: "WorkspaceGitRuntimePayloadSchema",
  },
  {
    reference: "packages/protocol/src/messages.ts:6909",
    contains: "AgentAttachment",
  },
  {
    reference: "packages/protocol/src/messages.ts:2737",
    contains: "source",
  },
  {
    reference: "packages/app/src/utils/projects.ts:15",
    contains: "ProjectHostEntry",
  },
  {
    reference: "packages/app/src/screens/project-settings-screen.tsx:570",
    contains: "stale_project_config",
  },
  {
    reference: "packages/server/src/server/workspace-registry-model.ts:10",
    contains: "PersistedWorkspaceKind",
  },
  {
    reference: "packages/app/src/git/pull-request-panel/checks-section.tsx:258",
    contains: "fontWeight",
  },
  {
    reference: "packages/app/src/app/_layout.tsx:1053",
    contains: "borderBottomWidth",
  },
  {
    reference: "packages/app/src/components/ui/status-badge.tsx:42",
    contains: "pillText",
  },
  {
    reference: "packages/app/src/screens/settings/host-page.tsx:697",
    contains: "confirmDialog",
  },
  {
    reference: "packages/app/src/components/agent-list.tsx:759",
    contains: "sectionHeading",
  },
  {
    reference: "packages/app/src/components/agent-list.tsx:819",
    contains: "rowSelected",
  },
  {
    reference: "packages/app/src/plugins/run-mode/run-mode.ts:11",
    contains: "RUN_MODES",
  },
  {
    reference: "packages/app/src/plugins/run-mode/run-mode-control.tsx:16",
    contains: "RunModeControl",
  },
  {
    reference: "packages/app/src/components/ui/segmented-control.tsx:47",
    contains: "SegmentedControl",
  },
];

function readLines(file) {
  return readFileSync(file, "utf8").split("\n");
}

for (const doc of DESIGN_DOCS) {
  test(`${doc} only cites code that exists`, () => {
    const file = path.join(repoRoot.pathname, doc);
    assert.ok(existsSync(file), `${doc} is missing`);
    const source = readFileSync(file, "utf8");
    const problems = [];

    for (const match of source.matchAll(LINE_REFERENCE)) {
      const raw = match[0];
      const reference = match[1];
      const start = Number(match[2]);
      const end = Number(match[3] ?? match[2]);
      const resolved = resolveReference(reference);
      if (!resolved) {
        problems.push(`${doc} cites ${raw} — unresolved path`);
        continue;
      }
      if (!existsSync(resolved)) {
        problems.push(`${doc} cites ${raw} — no such file`);
        continue;
      }
      const lines = readLines(resolved);
      if (start < 1 || end > lines.length) {
        problems.push(`${doc} cites ${raw} — line out of range`);
        continue;
      }
      const cited = lines.slice(start - 1, end).join("\n");
      if (!cited.trim()) {
        problems.push(`${doc} cites ${raw} — points at a blank line`);
        continue;
      }
      const claimed = claimedIdentifier(source.slice(0, match.index));
      if (claimed && !mentionsIdentifier(cited, claimed)) {
        problems.push(`${doc} cites ${raw} for "${claimed}" — that line does not name it`);
      }
    }

    assert.deepEqual(problems, []);
  });

  test(`${doc} only points at paths that exist`, () => {
    const file = path.join(repoRoot.pathname, doc);
    const source = readFileSync(file, "utf8");
    const problems = [];

    for (const match of source.matchAll(BARE_REFERENCE)) {
      const reference = match[1];
      if (
        PROJECT_ARTIFACTS.has(reference) ||
        EXTERNAL_PATHS.has(reference) ||
        EXAMPLE_PATHS.has(reference) ||
        reference.includes("...")
      ) {
        continue;
      }
      const resolved = resolveReference(reference);
      if (!resolved) {
        problems.push(`${doc} points at ${reference} — unresolved path`);
        continue;
      }
      if (!existsSync(resolved)) {
        problems.push(`${doc} points at ${reference} — no such file`);
      }
    }

    assert.deepEqual(problems, []);
  });
}

test("every landmark still names the code the design rests on", () => {
  const problems = [];

  for (const landmark of LANDMARKS) {
    const [reference, line] = landmark.reference.split(":");
    const resolved = resolveReference(reference);
    if (!resolved || !existsSync(resolved)) {
      problems.push(`${landmark.reference} — no such file`);
      continue;
    }
    const lines = readLines(resolved);
    const index = Number(line) - 1;
    if (index < 0 || index >= lines.length) {
      problems.push(`${landmark.reference} — line out of range`);
      continue;
    }
    if (!lines[index].includes(landmark.contains)) {
      problems.push(
        `${landmark.reference} no longer names "${landmark.contains}" — it reads "${lines[index].trim()}"`,
      );
    }
  }

  assert.deepEqual(problems, []);
});
