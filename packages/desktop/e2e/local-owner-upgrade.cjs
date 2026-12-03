const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

function createLocalOwnerFixture(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const project = path.join(directory, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "README.md"), "# Local owner regression\n");
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: project, stdio: "ignore" });
  fs.writeFileSync(
    path.join(directory, "openkals-plugin.json"),
    JSON.stringify({ id: "pre-dmg-local-ui" }),
  );
  fs.writeFileSync(
    path.join(directory, "index.ts"),
    'import {Control} from "./control.client"; export default function contribute(plugin){plugin.addSurface("control",Control);return ()=>{};}',
  );
  fs.writeFileSync(
    path.join(directory, "control.client.tsx"),
    `
import React,{useState} from 'react';
import {Text,View,Pressable} from 'react-native';
import {useopenKals} from '@openkals/plugin';
export function Control(){const api=useopenKals();const [result,setResult]=useState('Ready');
async function run(){try{setResult('Checking');const steering=await api.multiplayer.getSteering();if(!steering.canManage||!steering.access.canSteer||steering.access.status!=='owner')throw Error('Local desktop was not recognized as owner: '+JSON.stringify(steering.access));const workspace=await api.workspaces.open(${JSON.stringify(project)});setResult(JSON.stringify({canManage:steering.canManage,canSteer:steering.access.canSteer,status:steering.access.status,workspaceId:workspace.id}));}catch(error){setResult('ERROR: '+String(error));}}
return <View><Pressable accessibilityRole='button' onPress={run}><Text>Check local desktop control</Text></Pressable><Text testID='local-steering-result'>{result}</Text></View>;}
`,
  );
  return { directory, project };
}

async function checkLocalOwnerPage(page, serverId) {
  await page.goto(
    new URL(
      `/h/${encodeURIComponent(serverId)}/plugin/pre-dmg-local-ui/surface/control`,
      page.url(),
    ).href,
  );
  await page
    .getByRole("button", { name: "Check local desktop control", exact: true })
    .click({ timeout: 60_000 });
  await page.waitForFunction(
    () => {
      const text =
        document.querySelector('[data-testid="local-steering-result"]')?.textContent ?? "";
      return text.startsWith("ERROR:") || text.includes("workspaceId");
    },
    null,
    { timeout: 30_000 },
  );
  const text = await page.getByTestId("local-steering-result").textContent();
  assert(!text.startsWith("ERROR:"), text);
  const result = JSON.parse(text);
  assert.equal(result.status, "owner");
  assert.equal(result.canSteer, true);
  assert.equal(result.canManage, true);
  assert(result.workspaceId);
  return result;
}

module.exports = { createLocalOwnerFixture, checkLocalOwnerPage };
