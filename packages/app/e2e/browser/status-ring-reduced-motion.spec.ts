import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import {
  expectCollapsedProjectStatus,
  openAndCollapseStatusProject,
  seedStatusProject,
  startWorkingWorkspace,
  type StatusProject,
} from "../helpers/project-status-badge";
import { gotoAppShell } from "../support/helpers/app";
import {
  openMobileAgentSidebar,
  expectMobileAgentSidebarVisible,
} from "../support/helpers/sidebar";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

const SOURCE_FILES = [
  "packages/app/e2e/browser/status-ring-reduced-motion.spec.ts",
  "packages/app/e2e/helpers/project-status-badge.ts",
  "packages/app/src/components/status-ring/clock.web.ts",
  "packages/app/src/components/status-ring/frame.tsx",
] as const;

async function sourceBinding() {
  const root = path.resolve(process.cwd(), "../..");
  return {
    hostRevision: execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
    sourceSha256: Object.fromEntries(
      await Promise.all(
        SOURCE_FILES.map(async (file) => [
          file,
          createHash("sha256")
            .update(await readFile(path.join(root, file)))
            .digest("hex"),
        ]),
      ),
    ),
  };
}

function inspectWorkingRing(badge: Locator) {
  return badge.evaluate((element) => {
    const frame = element.firstElementChild;
    const track = frame?.children.item(0);
    const rotator = frame?.children.item(1);
    const arc = rotator?.firstElementChild;
    const dot = frame?.children.item(2);
    if (
      !(frame instanceof HTMLElement) ||
      !(track instanceof HTMLElement) ||
      !(rotator instanceof HTMLElement) ||
      !(arc instanceof HTMLElement) ||
      !(dot instanceof HTMLElement)
    ) {
      throw new Error("Working status ring is missing its track, arc, or dot");
    }
    const infiniteRotators = element
      .getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getTiming().iterations === Infinity)
      .map((animation) => {
        const effect = animation.effect;
        if (!(effect instanceof KeyframeEffect)) {
          throw new Error("Infinite status animation is not a keyframe effect");
        }
        return {
          startTime: animation.startTime,
          transforms: effect.getKeyframes().map((keyframe) => keyframe.transform ?? null),
          targetIsRotator: effect.target === rotator,
          durationMs: Number(effect.getTiming().duration),
          easing: effect.getTiming().easing,
        };
      });
    return {
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      ariaLabel: element.getAttribute("aria-label"),
      infiniteRotators,
      ring: {
        frameChildren: frame.children.length,
        trackWidth: track.getBoundingClientRect().width,
        arcWidth: arc.getBoundingClientRect().width,
        dotWidth: dot.getBoundingClientRect().width,
        trackColor: getComputedStyle(track).borderTopColor,
        arcColor: getComputedStyle(arc).borderTopColor,
        dotColor: getComputedStyle(dot).backgroundColor,
        rotatorTransform: getComputedStyle(rotator).transform,
      },
    };
  });
}

function collapsedProjectRow(page: Page, project: StatusProject) {
  return page
    .getByRole("group", { name: project.seed.projectDisplayName, exact: true })
    .getByRole("button")
    .filter({ hasText: project.seed.projectDisplayName })
    .first();
}

function collapsedWorkingBadge(page: Page, project: StatusProject) {
  return collapsedProjectRow(page, project).getByRole("status", { name: "Working" });
}

async function collapseProjectAndClearHover(page: Page, project: StatusProject) {
  const row = collapsedProjectRow(page, project);
  await expect(row).toBeVisible();
  const child = page
    .getByRole("group", { name: project.seed.projectDisplayName, exact: true })
    .getByRole("button", { name: /^Working workspace(?:,|$)/ });
  if (await child.isVisible()) {
    await row.click({ timeout: 10_000 });
  }
  await page.mouse.move(1000, 700);
  await expect(child).toHaveCount(0);
  await expect.poll(() => row.evaluate((element) => element.matches(":hover"))).toBe(false);
}

async function dismissNewMenuIfOpen(page: Page) {
  const backdrop = page.getByRole("button", { name: "Menu backdrop" });
  if (await backdrop.isVisible()) {
    await backdrop.click();
  }
  await expect(backdrop).toHaveCount(0);
}

function expectGreenStaticRing(sample: Awaited<ReturnType<typeof inspectWorkingRing>>) {
  expect(sample.ariaLabel).toBe("Working");
  expect(sample.ring.frameChildren).toBe(3);
  expect(sample.ring.trackWidth).toBeGreaterThan(0);
  expect(sample.ring.arcWidth).toBeGreaterThan(0);
  expect(sample.ring.dotWidth).toBeGreaterThan(0);
  expect(sample.ring.trackColor).toBe(sample.ring.arcColor);
  expect(sample.ring.arcColor).toBe(sample.ring.dotColor);
  const channels = sample.ring.dotColor.match(/\d+/g)?.slice(0, 3).map(Number);
  if (!channels || channels.length !== 3) {
    throw new Error(`Unexpected Working ring color: ${sample.ring.dotColor}`);
  }
  const [red, green, blue] = channels;
  expect(green).toBeGreaterThan(red);
  expect(green).toBeGreaterThan(blue);
}

function expectRingMotion(
  sample: Awaited<ReturnType<typeof inspectWorkingRing>>,
  reducedMotion: boolean,
  expectedRotators: number,
) {
  expect(sample.reducedMotion).toBe(reducedMotion);
  expectGreenStaticRing(sample);
  expect(sample.infiniteRotators).toHaveLength(expectedRotators);
  if (reducedMotion) {
    expect(sample.ring.rotatorTransform).toBe("none");
    return;
  }
  expect(sample.infiniteRotators[0]).toMatchObject({
    startTime: 0,
    targetIsRotator: true,
    transforms: ["rotate(0deg)", "rotate(360deg)"],
    durationMs: 900,
    easing: "linear",
  });
}

async function captureRingAnimation(badge: Locator, key: string) {
  return badge.evaluate((element, animationKey) => {
    const animation = element
      .getAnimations({ subtree: true })
      .find((item) => item.effect?.getTiming().iterations === Infinity);
    if (!animation) throw new Error("Expected a live infinite Working ring animation");
    const holder = window as typeof window & { __tc122Animations?: Record<string, Animation> };
    holder.__tc122Animations ??= {};
    holder.__tc122Animations[animationKey] = animation;
    const effect = animation.effect;
    return {
      playState: animation.playState,
      targetConnected:
        effect instanceof KeyframeEffect ? (effect.target?.isConnected ?? false) : null,
    };
  }, key);
}

async function inspectCapturedRingAnimation(page: Page, key: string) {
  return page.evaluate((animationKey) => {
    const holder = window as typeof window & { __tc122Animations?: Record<string, Animation> };
    const animation = holder.__tc122Animations?.[animationKey];
    if (!animation) throw new Error(`Missing captured Working ring animation: ${animationKey}`);
    const effect = animation.effect;
    return {
      playState: animation.playState,
      targetConnected:
        effect instanceof KeyframeEffect ? (effect.target?.isConnected ?? false) : null,
    };
  }, key);
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  const bytes = await page.screenshot({ path: testInfo.outputPath(name) });
  await testInfo.attach(name, { body: bytes, contentType: "image/png" });
  return { name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

test("Working status ring stops decorative rotation under reduced motion and resumes from shared phase", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const audit = {
    schemaVersion: 1,
    surface: "web Working status ring reduced-motion lifecycle",
    ...(await sourceBinding()),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    metroPort: Number(process.env.E2E_METRO_PORT),
    workingAgent: null as null | { id: string; status: string },
    phases: [] as Array<{
      name: string;
      sample: Awaited<ReturnType<typeof inspectWorkingRing>>;
      screenshot: Awaited<ReturnType<typeof capture>>;
    }>,
    completed: false,
    failure: null as string | null,
    cleanupAttemptCompleted: false,
    cleanupError: null as string | null,
  };
  expect(audit.daemonPort).toBeGreaterThan(0);
  expect(audit.daemonPort).not.toBe(6767);
  const project = await seedStatusProject();
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await openAndCollapseStatusProject(page, project);
    const workingAgent = await startWorkingWorkspace(project);
    await project.seed.client.waitForAgentUpsert(
      workingAgent.id,
      (agent) => agent.status === "running",
      30_000,
    );
    audit.workingAgent = { id: workingAgent.id, status: "running" };
    await expectCollapsedProjectStatus(page, project, "Working");
    const projectRow = page
      .getByRole("group", { name: project.seed.projectDisplayName, exact: true })
      .getByRole("button")
      .filter({ hasText: project.seed.projectDisplayName })
      .first();
    const badge = projectRow.getByRole("status", { name: "Working" });
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute("aria-label", "Working");

    for (const [name, reducedMotion, expectedRotators] of [
      ["initial-reduce", "reduce", 0],
      ["normal", "no-preference", 1],
      ["return-reduce", "reduce", 0],
      ["resume-normal", "no-preference", 1],
    ] as const) {
      await page.emulateMedia({ colorScheme: "light", reducedMotion });
      await expect(badge).toBeVisible();
      await expect
        .poll(async () => (await inspectWorkingRing(badge)).infiniteRotators.length)
        .toBe(expectedRotators);
      const sample = await inspectWorkingRing(badge);
      const screenshot = await capture(page, testInfo, `status-ring-${name}.png`);
      audit.phases.push({ name, sample, screenshot });
      expect(sample.reducedMotion).toBe(reducedMotion === "reduce");
      expect(sample.ariaLabel).toBe("Working");
      expect(sample.ring.frameChildren).toBe(3);
      expect(sample.ring.trackWidth).toBeGreaterThan(0);
      expect(sample.ring.arcWidth).toBeGreaterThan(0);
      expect(sample.ring.dotWidth).toBeGreaterThan(0);
      expect(sample.ring.trackColor).toBe(sample.ring.arcColor);
      expect(sample.ring.arcColor).toBe(sample.ring.dotColor);
      if (reducedMotion === "reduce") {
        expect(sample.ring.rotatorTransform).toBe("none");
      } else {
        expect(sample.infiniteRotators[0]).toMatchObject({
          startTime: 0,
          targetIsRotator: true,
          transforms: ["rotate(0deg)", "rotate(360deg)"],
        });
      }
    }
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    if (audit.phases.length === 0) {
      try {
        const screenshot = await capture(page, testInfo, "status-ring-diagnostic.png");
        audit.phases.push({
          name: "diagnostic",
          sample: await inspectWorkingRing(page.getByRole("status", { name: "Working" }).first()),
          screenshot,
        });
      } catch {
        // Preserve the primary failure when a partially rendered page cannot be sampled.
      }
    }
    throw error;
  } finally {
    try {
      await project.seed.cleanup();
      audit.cleanupAttemptCompleted = true;
    } catch (error) {
      audit.cleanupError = String(error);
    }
    const artifact = testInfo.outputPath("status-ring-reduced-motion-audit.json");
    await writeFile(artifact, `${JSON.stringify(audit, null, 2)}\n`);
    await testInfo.attach("status-ring-reduced-motion-audit.json", {
      path: artifact,
      contentType: "application/json",
    });
  }
});

test("two collapsed Working rings share motion phase and clean up on archive", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const projects: StatusProject[] = [];
  const audit = {
    schemaVersion: 1,
    surface: "two public mock projects: collapsed Working ring motion, archive, and remount",
    ...(await sourceBinding()),
    daemonPort: Number(process.env.E2E_DAEMON_PORT),
    daemonHome: process.env.E2E_OPENKALS_HOME ?? null,
    metroPort: Number(process.env.E2E_METRO_PORT),
    projects: [] as Array<{ projectId: string; displayName: string; agentId: string }>,
    phases: [] as Array<{
      name: string;
      theme: "light" | "dark";
      width: number;
      reducedMotion: boolean;
      samples: Array<Awaited<ReturnType<typeof inspectWorkingRing>>>;
      screenshot: Awaited<ReturnType<typeof capture>>;
    }>,
    archives: [] as Array<{
      agentId: string;
      archivedAt: string;
      capturedBefore: Awaited<ReturnType<typeof captureRingAnimation>>;
      capturedAfter: Awaited<ReturnType<typeof inspectCapturedRingAnimation>>;
      survivingRing: Awaited<ReturnType<typeof inspectWorkingRing>> | null;
      screenshot: Awaited<ReturnType<typeof capture>>;
    }>,
    remount: null as null | {
      sample: Awaited<ReturnType<typeof inspectWorkingRing>>;
      screenshot: Awaited<ReturnType<typeof capture>>;
    },
    completed: false,
    failure: null as string | null,
    cleanupAttemptCompleted: false,
    cleanupErrors: [] as string[],
    daemonLogCopyError: null as string | null,
  };

  try {
    expect(audit.daemonPort).toBeGreaterThan(0);
    expect(audit.daemonPort).not.toBe(6767);
    const first = await seedStatusProject();
    projects.push(first);
    const second = await seedStatusProject();
    projects.push(second);
    expect(first.seed.projectId).not.toBe(second.seed.projectId);
    expect(first.seed.projectDisplayName).not.toBe(second.seed.projectDisplayName);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await gotoAppShell(page);
    await waitForSidebarHydration(page);
    await collapsedProjectRow(page, first).click();
    await collapsedProjectRow(page, second).click();
    await page.mouse.move(1200, 850);
    await expect(page.getByRole("button", { name: /^Working workspace(?:,|$)/ })).toHaveCount(0);

    const firstAgent = await startWorkingWorkspace(first);
    const secondAgent = await startWorkingWorkspace(second);
    await first.seed.client.waitForAgentUpsert(
      firstAgent.id,
      (agent) => agent.status === "running",
      30_000,
    );
    await second.seed.client.waitForAgentUpsert(
      secondAgent.id,
      (agent) => agent.status === "running",
      30_000,
    );
    audit.projects.push(
      {
        projectId: first.seed.projectId,
        displayName: first.seed.projectDisplayName,
        agentId: firstAgent.id,
      },
      {
        projectId: second.seed.projectId,
        displayName: second.seed.projectDisplayName,
        agentId: secondAgent.id,
      },
    );
    await expectCollapsedProjectStatus(page, first, "Working");
    await expectCollapsedProjectStatus(page, second, "Working");
    const badges = [collapsedWorkingBadge(page, first), collapsedWorkingBadge(page, second)];
    await expect(page.getByRole("status", { name: "Working" })).toHaveCount(2);

    let referenceAnimation:
      | Awaited<ReturnType<typeof inspectWorkingRing>>["infiniteRotators"][number]
      | null = null;
    for (const [cellIndex, cell] of (
      [
        { theme: "dark", width: 1280 },
        { theme: "light", width: 390 },
        { theme: "dark", width: 390 },
      ] as const
    ).entries()) {
      await page.setViewportSize({ width: cell.width, height: cell.width === 390 ? 844 : 800 });
      if (cellIndex === 1) {
        await openMobileAgentSidebar(page);
        await expectMobileAgentSidebarVisible(page);
      }
      for (const [name, reducedMotion, expectedRotators] of [
        ["reduce", "reduce", 0],
        ["normal", "no-preference", 1],
        ["return-reduce", "reduce", 0],
        ["resume-normal", "no-preference", 1],
      ] as const) {
        await page.emulateMedia({ colorScheme: cell.theme, reducedMotion });
        for (const badge of badges) {
          await expect(badge).toBeVisible();
          await expect(badge).toHaveAttribute("aria-label", "Working");
          await expect(badge).toBeInViewport({ ratio: 1 });
          await expect
            .poll(async () => (await inspectWorkingRing(badge)).infiniteRotators.length)
            .toBe(expectedRotators);
        }
        const samples = await Promise.all(badges.map(inspectWorkingRing));
        const phaseName = `${cell.theme}-${cell.width}-${name}`;
        const screenshot = await capture(page, testInfo, `status-ring-pair-${phaseName}.png`);
        audit.phases.push({
          name: phaseName,
          theme: cell.theme,
          width: cell.width,
          reducedMotion: reducedMotion === "reduce",
          samples,
          screenshot,
        });
        for (const sample of samples) {
          expectRingMotion(sample, reducedMotion === "reduce", expectedRotators);
        }
        if (reducedMotion === "no-preference") {
          expect(samples[0]?.infiniteRotators[0]).toEqual(samples[1]?.infiniteRotators[0]);
          referenceAnimation = samples[0]?.infiniteRotators[0] ?? null;
        }
      }
    }

    const firstCaptured = await captureRingAnimation(badges[0], firstAgent.id);
    const secondCaptured = await captureRingAnimation(badges[1], secondAgent.id);
    expect(firstCaptured).toEqual({ playState: "running", targetConnected: true });
    expect(secondCaptured).toEqual({ playState: "running", targetConnected: true });
    const firstArchive = await first.seed.client.archiveAgent(firstAgent.id);
    expect(firstArchive.archivedAt.length).toBeGreaterThan(0);
    await expect(badges[0]).toHaveCount(0, { timeout: 30_000 });
    await expect(badges[1]).toBeVisible();
    await expect
      .poll(async () => (await inspectCapturedRingAnimation(page, firstAgent.id)).playState)
      .toBe("idle");
    const firstAfter = await inspectCapturedRingAnimation(page, firstAgent.id);
    expect(firstAfter).toEqual({ playState: "idle", targetConnected: false });
    const survivingRing = await inspectWorkingRing(badges[1]);
    expect(survivingRing.infiniteRotators).toHaveLength(1);
    expect(survivingRing.infiniteRotators[0]).toEqual(referenceAnimation);
    audit.archives.push({
      agentId: firstAgent.id,
      archivedAt: firstArchive.archivedAt,
      capturedBefore: firstCaptured,
      capturedAfter: firstAfter,
      survivingRing,
      screenshot: await capture(page, testInfo, "status-ring-first-archived.png"),
    });

    const secondArchive = await second.seed.client.archiveAgent(secondAgent.id);
    expect(secondArchive.archivedAt.length).toBeGreaterThan(0);
    await expect(badges[1]).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByRole("status", { name: "Working" })).toHaveCount(0);
    await expect
      .poll(async () => (await inspectCapturedRingAnimation(page, secondAgent.id)).playState)
      .toBe("idle");
    const secondAfter = await inspectCapturedRingAnimation(page, secondAgent.id);
    expect(secondAfter).toEqual({ playState: "idle", targetConnected: false });
    audit.archives.push({
      agentId: secondAgent.id,
      archivedAt: secondArchive.archivedAt,
      capturedBefore: secondCaptured,
      capturedAfter: secondAfter,
      survivingRing: null,
      screenshot: await capture(page, testInfo, "status-ring-both-archived.png"),
    });

    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
    await page.mouse.move(370, 700);
    await page.setViewportSize({ width: 1280, height: 800 });
    await dismissNewMenuIfOpen(page);
    const fresh = await seedStatusProject();
    projects.push(fresh);
    const freshAgent = await startWorkingWorkspace(fresh);
    await fresh.seed.client.waitForAgentUpsert(
      freshAgent.id,
      (agent) => agent.status === "running",
      30_000,
    );
    await collapseProjectAndClearHover(page, fresh);
    audit.projects.push({
      projectId: fresh.seed.projectId,
      displayName: fresh.seed.projectDisplayName,
      agentId: freshAgent.id,
    });
    await expectCollapsedProjectStatus(page, fresh, "Working");
    const freshBadge = collapsedWorkingBadge(page, fresh);
    await expect
      .poll(async () => (await inspectWorkingRing(freshBadge)).infiniteRotators.length)
      .toBe(1);
    const freshSample = await inspectWorkingRing(freshBadge);
    expectGreenStaticRing(freshSample);
    expect(freshSample.infiniteRotators[0]).toEqual(referenceAnimation);
    audit.remount = {
      sample: freshSample,
      screenshot: await capture(page, testInfo, "status-ring-fresh-remount.png"),
    };
    expect(audit.phases).toHaveLength(12);
    expect(audit.archives).toHaveLength(2);
    audit.completed = true;
  } catch (error) {
    audit.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    try {
      await capture(page, testInfo, "status-ring-pair-diagnostic.png");
    } catch {
      // Keep the original failure when a partial page cannot be captured.
    }
    throw error;
  } finally {
    for (const project of projects.toReversed()) {
      await project.seed.cleanup().catch((error) => {
        audit.cleanupErrors.push(String(error));
      });
    }
    audit.cleanupAttemptCompleted = true;
    if (audit.daemonHome) {
      try {
        await copyFile(
          path.join(audit.daemonHome, "daemon.log"),
          testInfo.outputPath("isolated-daemon.log"),
        );
      } catch (error) {
        audit.daemonLogCopyError = String(error);
      }
    }
    const artifact = testInfo.outputPath("status-ring-pair-audit.json");
    await writeFile(artifact, `${JSON.stringify(audit, null, 2)}\n`);
    await testInfo.attach("status-ring-pair-audit.json", {
      path: artifact,
      contentType: "application/json",
    });
  }
});
