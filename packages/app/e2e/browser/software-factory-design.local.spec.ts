import { execFile } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "../support/fixtures";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { seedWorkspace } from "../support/helpers/seed-client";
import {
  FACTORY_PLUGIN_ID,
  deliveredVisualSource,
  expectVerifiedOpenCodeDelivery,
  launchCatalogSimpleApp,
  openWorkspaceFactoryFloor,
  pairedFactoryPluginRoot,
  pinOpenCodeClaudeSlots,
  snapshotWaitDetail,
  waitForVerifiedFactoryAfterQuotaWalk,
} from "../support/helpers/factory-local";

const execFileAsync = promisify(execFile);
const LIVE_TIMEOUT_MS = 180 * 60 * 1000;
const BRAND_INK = "#2a1208";
const BRAND_PAPER = "#f4ead4";
const ELECTRIC = "#13f0ff";
const VOID = "#05060a";

function deliveredCss(source: string): string {
  const match = source.match(/<style[^>]*>([\s\S]*?)<\/style>/i);
  return `${match?.[1] ?? ""}\n${source}`;
}

test.describe("Software Factory design outcomes", () => {
  test.describe.configure({ timeout: LIVE_TIMEOUT_MS });

  test("preserves an existing brand token through a bounded change", async ({ page }) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-f02-brand-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    let factoryProjectId: string | null = null;

    try {
      await writeFile(
        path.join(workspace.repoPath, "tokens.css"),
        `:root { --brand-ink: ${BRAND_INK}; --brand-paper: ${BRAND_PAPER}; }\n`,
      );
      await writeFile(
        path.join(workspace.repoPath, "server.mjs"),
        `import http from "node:http";
import { readFileSync } from "node:fs";
const tokens = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
const server = http.createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html" });
  response.end(\`<!doctype html><html><head><style>\${tokens} body { background: var(--brand-paper); color: var(--brand-ink); font-family: Georgia, serif; }</style></head><body><header><h1>Focus list</h1></header><main><p>Today's tasks</p><ul><li>Review notes</li></ul></main></body></html>\`);
});
server.listen(Number(process.env.PORT), "127.0.0.1");
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
      );
      await execFileAsync("git", ["add", "tokens.css", "server.mjs"], { cwd: workspace.repoPath });
      await execFileAsync(
        "git",
        ["-c", "user.email=factory@test", "-c", "user.name=factory", "commit", "-m", "brand"],
        { cwd: workspace.repoPath },
      );
      await client.patchDaemonConfig({
        pluginsEnabled: true,
        providers: { codex: { enabled: false } },
      });
      await client.installDirectoryPlugin(pluginRoot);
      const launched = await launchCatalogSimpleApp(client, {
        requestPrefix: `f02-brand-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        title: "Existing brand",
        shortGoal:
          "Keep the existing Focus list heading, the task list, and tokens.css. Add a second heading named About that uses the existing brand tokens.",
        visualDirection: `Established design system found in \`./tokens.css\` — ink ${BRAND_INK}, paper ${BRAND_PAPER}, Georgia serif. Preserve those files. The live page already has a heading named Focus list and a Review notes list item.`,
        templateSelection: "recommended",
        project: { kind: "existing", cwd: workspace.repoPath },
        beforeApprove: async () => {
          await pinOpenCodeClaudeSlots(client);
        },
      });
      const listed = await client.fetchWorkspaces();
      factoryProjectId =
        listed.entries.find((entry) => entry.id === launched.workspaceId)?.projectId ?? null;
      await openWorkspaceFactoryFloor(page, launched.workspaceId);
      const delivered = await waitForVerifiedFactoryAfterQuotaWalk(
        client,
        {
          cwd: launched.cwd,
          workspaceId: launched.workspaceId,
          factoryId: launched.factoryId,
        },
        70 * 60 * 1000,
        "Existing-brand Factory did not finish",
        page,
      );
      if (delivered.status !== "verified") {
        throw new Error(`Existing-brand Factory ${snapshotWaitDetail(delivered)}`);
      }
      await expectVerifiedOpenCodeDelivery(delivered, launched.cwd);
      expect(await readFile(path.join(launched.cwd, "tokens.css"), "utf8")).toContain(BRAND_INK);
      expect(await readFile(path.join(launched.cwd, "tokens.css"), "utf8")).toContain(BRAND_PAPER);
      expect(await deliveredVisualSource(launched.cwd)).toMatch(
        /<h[12][^>]*>\s*About\s*<\/h[12]>/i,
      );
    } finally {
      if (factoryProjectId) {
        await client.removeProject(factoryProjectId).catch(() => undefined);
      }
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
    }
  });

  test("two Simple app briefs leave distinct visual systems", async ({ page }) => {
    const pluginRoot = pairedFactoryPluginRoot();
    await access(path.join(pluginRoot, "openkals-plugin.json"));
    const workspace = await seedWorkspace({ repoPrefix: "factory-f02-distinct-" });
    const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
    const previousConfig = await client.getDaemonConfig();
    const factoryProjectIds: string[] = [];

    try {
      await client.patchDaemonConfig({
        pluginsEnabled: true,
        providers: { codex: { enabled: false } },
      });
      await client.installDirectoryPlugin(pluginRoot);
      const paper = await launchCatalogSimpleApp(client, {
        requestPrefix: `f02-paper-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        name: "paper-ledger",
        title: "Paper ledger",
        shortGoal:
          "Build a paper-ledger focus list with a serif cream page, rust ink, and no neon.",
        visualDirection: `Cream paper ${BRAND_PAPER}, rust ink ${BRAND_INK}, Georgia serif, no cyan, no black void.`,
        beforeApprove: async () => {
          await pinOpenCodeClaudeSlots(client);
        },
      });
      const listedPaper = await client.fetchWorkspaces();
      const paperProject =
        listedPaper.entries.find((entry) => entry.id === paper.workspaceId)?.projectId ?? null;
      if (paperProject) factoryProjectIds.push(paperProject);
      await openWorkspaceFactoryFloor(page, paper.workspaceId);
      const paperDone = await waitForVerifiedFactoryAfterQuotaWalk(
        client,
        { cwd: paper.cwd, workspaceId: paper.workspaceId, factoryId: paper.factoryId },
        70 * 60 * 1000,
        "Paper-ledger Factory did not finish",
        page,
      );
      await expectVerifiedOpenCodeDelivery(paperDone, paper.cwd);
      const paperCss = deliveredCss(await deliveredVisualSource(paper.cwd));

      const neon = await launchCatalogSimpleApp(client, {
        requestPrefix: `f02-neon-${workspace.workspaceId}`,
        parentDirectory: workspace.repoPath,
        name: "neon-radar",
        title: "Neon radar",
        shortGoal:
          "Build a neon-radar focus list with electric cyan on a black void and geometric sans type.",
        visualDirection: `Electric cyan ${ELECTRIC} on void ${VOID}, geometric sans-serif, no cream paper, no rust ink, no Georgia.`,
        beforeApprove: async () => {
          await pinOpenCodeClaudeSlots(client);
        },
      });
      const listedNeon = await client.fetchWorkspaces();
      const neonProject =
        listedNeon.entries.find((entry) => entry.id === neon.workspaceId)?.projectId ?? null;
      if (neonProject) factoryProjectIds.push(neonProject);
      await openWorkspaceFactoryFloor(page, neon.workspaceId);
      const neonDone = await waitForVerifiedFactoryAfterQuotaWalk(
        client,
        { cwd: neon.cwd, workspaceId: neon.workspaceId, factoryId: neon.factoryId },
        70 * 60 * 1000,
        "Neon-radar Factory did not finish",
        page,
      );
      await expectVerifiedOpenCodeDelivery(neonDone, neon.cwd);
      const neonCss = deliveredCss(await deliveredVisualSource(neon.cwd));

      expect(paperCss.toLowerCase()).toMatch(/georgia|#2a1208|#f4ead4|serif/);
      expect(neonCss.toLowerCase()).toMatch(/#13f0ff|#05060a|sans-serif|monospace/);
      expect(paperCss.toLowerCase()).not.toContain(ELECTRIC);
      expect(neonCss.toLowerCase()).not.toContain(BRAND_PAPER);
    } finally {
      for (const projectId of factoryProjectIds) {
        await client.removeProject(projectId).catch(() => undefined);
      }
      await client.removePlugin(FACTORY_PLUGIN_ID).catch(() => undefined);
      await client
        .patchDaemonConfig({ pluginsEnabled: previousConfig.config.pluginsEnabled ?? false })
        .catch(() => undefined);
      await client.close().catch(() => undefined);
      await workspace.cleanup().catch(() => undefined);
    }
  });
});
