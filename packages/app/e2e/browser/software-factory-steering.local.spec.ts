import { createSign, generateKeyPairSync } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import type { DaemonClient } from "@openkals/client/internal/daemon-client";
import { connectDaemonClient } from "../support/helpers/daemon-client-loader";
import { buildSeededHost } from "../support/helpers/daemon-registry";

test.use({ actionTimeout: 15_000 });

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

async function startHost() {
  const child = fork(path.resolve(__dirname, "../fixtures/steering-host.mts"), [], {
    execArgv: ["--import", "tsx"],
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const ready = new Promise<{ port: number; openkalsHome: string }>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Steering host startup timed out: ${output}`)),
      30_000,
    );
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Steering host exited ${code}: ${output}`));
    });
    child.once("message", (message: { port: number; openkalsHome: string }) => {
      clearTimeout(timer);
      resolve(message);
    });
  });
  child.send({ publicKey: publicKey.export({ type: "spki", format: "pem" }) });
  const close = async () => {
    if (child.exitCode !== null) return;
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    return { ...(await ready), close };
  } catch (error) {
    await close();
    throw error;
  }
}

function token(uid: string) {
  const now = Math.floor(Date.now() / 1000);
  const body = [
    { alg: "RS256", kid: "steering-ui" },
    {
      sub: uid,
      email: `${uid}@example.test`,
      email_verified: true,
      aud: "steering-ui",
      iss: "https://securetoken.google.com/steering-ui",
      iat: now,
      auth_time: now,
      exp: now + 3600,
    },
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");
  return `${body}.${createSign("RSA-SHA256").update(body).sign(privateKey).toString("base64url")}`;
}

// A test-owned plugin presents ephemeral RSA-signed identities over the normal
// SDK/WS/verifier path. It does not replace app modules or claim Google OAuth.
async function createIdentitySurface(directory: string) {
  await writeFile(
    path.join(directory, "openkals-plugin.json"),
    JSON.stringify({ id: "steering-ui" }),
  );
  await writeFile(
    path.join(directory, "index.ts"),
    `
import type {PluginContext} from "@openkals/plugin";
import {SignIn} from "./signin.client";
export default function contribute(plugin:PluginContext){plugin.addSurface("signin",SignIn);return ()=>undefined;}`,
  );
  await writeFile(
    path.join(directory, "signin.client.tsx"),
    `
import React,{useState} from "react";
import {View,Text,TextInput,Pressable} from "react-native";
import {useopenKals} from "@openkals/plugin";
export function SignIn(){
 const api=useopenKals();const [value,setValue]=useState("");const [status,setStatus]=useState("Ready");
 const present=async()=>{try{if(!api.multiplayer?.supportsSteering())throw new Error("Update host/app");await api.multiplayer.presentIdentity(value);setStatus("Identity presented");}catch(e){setStatus(String(e));}};
 return <View><TextInput accessibilityLabel="Test identity token" secureTextEntry value={value} onChangeText={setValue}/><Pressable accessibilityRole="button" onPress={present}><Text>Present identity</Text></Pressable><Text>{status}</Text></View>;
}`,
  );
}

async function signedPage(
  browser: Browser,
  input: {
    port: number;
    serverId: string;
    uid: string;
    theme: string;
  },
) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.route(/:6767\b/, (route) => route.abort());
  await context.routeWebSocket(/:6767\b/, (socket) => socket.close());
  const host = buildSeededHost({
    serverId: input.serverId,
    endpoint: `127.0.0.1:${input.port}`,
    label: "Steering test host",
    nowIso: new Date().toISOString(),
  });
  await context.addInitScript(
    ({ host: seeded, theme }) => {
      if (window.top !== window) return;
      localStorage.setItem("@openkals:e2e", "1");
      localStorage.setItem("@openkals:daemon-registry", JSON.stringify([seeded]));
      localStorage.setItem("@openkals:app-settings", JSON.stringify({ theme }));
      localStorage.setItem(
        "panel-state",
        JSON.stringify({
          state: { desktop: { agentListOpen: true, focusModeEnabled: false } },
          version: 16,
        }),
      );
    },
    { host, theme: input.theme },
  );
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(
    `http://localhost:${process.env.E2E_METRO_PORT}/h/${encodeURIComponent(input.serverId)}/plugin/steering-ui/surface/signin`,
  );
  try {
    await page.getByLabel("Test identity token").fill(token(input.uid));
    await page.getByRole("button", { name: "Present identity", exact: true }).click();
    await expect(page.getByText("Identity presented", { exact: true })).toBeVisible();
  } catch (error) {
    await page.screenshot({
      path: test.info().outputPath(`signin-${input.uid}-${input.theme}.png`),
      fullPage: true,
    });
    await writeFile(
      test.info().outputPath(`signin-${input.uid}-${input.theme}.txt`),
      await page.locator("body").innerText(),
    );
    await context.close();
    throw error;
  }
  return { page, context, errors };
}

async function factorySettings(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByTestId("settings-host-section-factory").click();
  await expect(page.getByTestId("steering-settings")).toBeVisible();
}

test("owner approval, live viewer revocation and failed-save drafts work across desktop/compact themes", async ({
  browser,
}, info) => {
  test.setTimeout(240_000);
  const directory = await mkdtemp(path.join(tmpdir(), "steering-ui-"));
  await createIdentitySurface(directory);
  const daemon = await startHost();
  const owner = await connectDaemonClient<DaemonClient>({
    port: daemon.port,
    clientIdPrefix: "steering-owner",
  });
  try {
    expect(daemon.port).not.toBe(6767);
    await owner.presentIdentity(token("alice"));
    await owner.installDirectoryPlugin(directory);
    await owner.installDirectoryPlugin(
      process.env.OPENKALS_COWORKER_PLUGIN_SOURCE ??
        path.resolve(__dirname, "../../../../../Software-Factory-Plugins"),
    );
    const serverId = owner.getLastServerInfoMessage()!.serverId;
    for (const theme of ["light", "dark"]) {
      const policy = await owner.getSteering();
      await owner.setSteering({
        expectedRevision: policy.revision,
        policy: { allow: [], others: "ask" },
      });
      const alice = await signedPage(browser, { port: daemon.port, serverId, uid: "alice", theme });
      const bob = await signedPage(browser, { port: daemon.port, serverId, uid: "bob", theme });
      try {
        await expect(alice.page.getByTestId(`steering-notice-${serverId}`)).toContainText(
          "bob@example.test wants to steer",
        );
        await expect(bob.page.getByTestId(`steering-viewer-${serverId}`)).toContainText(
          "The owner needs to approve",
        );
        await factorySettings(alice.page);
        // A working settings RPC alone does not prove the plugin client loaded.
        await expect(alice.page.getByTestId("settings-ai-coworkers")).toBeVisible();
        const settings = alice.page.getByTestId("steering-settings");
        await expect(settings.getByText("Owner · always allowed", { exact: true })).toBeVisible();
        await expect(
          settings.getByRole("button", { name: "Remove alice@example.test" }),
        ).toHaveCount(0);
        await settings.getByRole("button", { name: "Allow", exact: true }).click();
        await expect(bob.page.getByTestId(`steering-viewer-${serverId}`)).toHaveCount(0);
        await expect(settings.getByText("bob@example.test", { exact: true })).toBeVisible();
        for (const width of [1280, 390]) {
          await alice.page.setViewportSize({ width, height: 900 });
          await expect(settings).toBeVisible();
          await expect
            .poll(() => settings.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
            .toBe(true);
          await alice.page.screenshot({
            path: info.outputPath(`owner-${width}-${theme}.png`),
            fullPage: true,
          });
        }
        // A real atomic-write failure, rather than a fabricated RPC response.
        const peopleFile = path.join(daemon.openkalsHome, "people.json");
        const backup = `${peopleFile}.ui-test-backup`;
        await rename(peopleFile, backup);
        await mkdir(peopleFile);
        try {
          await settings.getByLabel("Email address", { exact: true }).fill("carol@example.test");
          await settings.getByRole("button", { name: "Add", exact: true }).click();
          await expect(settings.getByRole("alert")).toContainText(
            "Unable to change steering access",
          );
          await expect(settings.getByLabel("Email address", { exact: true })).toHaveValue(
            "carol@example.test",
          );
          expect((await owner.getSteering()).policy.allow).toEqual(["bob@example.test"]);
          await alice.page.screenshot({
            path: info.outputPath(`failed-save-${theme}.png`),
            fullPage: true,
          });
        } finally {
          await rm(peopleFile, { recursive: true });
          await rename(backup, peopleFile);
        }
        await settings.getByRole("button", { name: "Add", exact: true }).click();
        await expect(settings.getByText("carol@example.test", { exact: true })).toBeVisible();
        await expect(settings.getByLabel("Email address", { exact: true })).toHaveValue("");
        await settings
          .getByRole("button", { name: "Remove bob@example.test", exact: true })
          .click();
        await settings.getByRole("button", { name: "Block", exact: true }).first().click();
        await expect(bob.page.getByTestId(`steering-viewer-${serverId}`)).toContainText(
          "Read-only viewer",
        );
        await factorySettings(bob.page);
        await expect(bob.page.getByTestId("steering-access-state")).toHaveText("Read-only viewer");
        await expect(bob.page.getByLabel("Email address", { exact: true })).toHaveCount(0);
        for (const width of [1280, 390]) {
          await bob.page.setViewportSize({ width, height: 900 });
          await expect(bob.page.getByTestId("steering-access-state")).toBeVisible();
          await bob.page.screenshot({
            path: info.outputPath(`viewer-${width}-${theme}.png`),
            fullPage: true,
          });
        }
        await alice.page.setViewportSize({ width: 1280, height: 900 });
        await alice.page.getByTestId("settings-host-section-people").click();
        const bobSession = (await owner.listPeople()).people.find(
          (person) => person.identity?.uid === "bob",
        )!.sessionId;
        await alice.page.getByTestId(`people-actions-${bobSession}`).click();
        await alice.page.getByRole("menuitem", { name: "Allow steering", exact: true }).click();
        await expect(bob.page.getByTestId("steering-access-state")).toHaveText("You can steer");
        await alice.page.getByTestId(`people-actions-${bobSession}`).click();
        await alice.page.getByRole("menuitem", { name: "Block steering", exact: true }).click();
        await expect(bob.page.getByTestId("steering-access-state")).toHaveText("Read-only viewer");
        // Reset this account's saved denial before the next isolated theme cell.
        await owner.decideSteering({ sessionId: bobSession, decision: "allow" });
        const reset = await owner.getSteering();
        await owner.setSteering({
          expectedRevision: reset.revision,
          policy: { allow: [], others: "ask" },
        });
        expect((await owner.fetchAgents()).entries).toEqual([]);
        expect(alice.errors).toEqual([]);
        expect(bob.errors).toEqual([]);
      } finally {
        await alice.context.close();
        await bob.context.close();
      }
    }
  } finally {
    await owner.close();
    await daemon.close();
    await rm(directory, { recursive: true, force: true });
  }
});
