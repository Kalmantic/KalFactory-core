import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { inventoryDigest } from "../../rea-runtime/protocol.mjs";
import { fixture, hash } from "../../rea-runtime/test-fixture.mjs";
import {
  describeRuntime,
  resolvePackagedReaRuntime,
  type RuntimeExpectations,
  type SignatureAttestation,
} from "./rea-runtime.js";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function ownedFixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "rea-runtime-test-")));
  roots.push(root);
  const resourcesPath = path.join(root, "App.app/Contents/Resources"),
    contents = path.dirname(resourcesPath),
    rea = path.join(resourcesPath, "rea");
  const { manifest, files } = fixture();
  async function put(file: string, bytes: string) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
  for (const [name, bytes] of Object.entries(files)) await put(path.join(rea, name), bytes);
  const helper = path.join(contents, manifest.helper.relativePath),
    framework = path.join(contents, manifest.framework.relativePath);
  await put(helper, "helper");
  await put(framework, "framework");
  await put(path.join(rea, "runtime-manifest.json"), JSON.stringify(manifest));
  const expected = {
    productName: "App",
    teamId: "TEAM123",
    upstream: manifest.upstream,
    patches: manifest.patches,
    runnerSourceInventorySha256: manifest.runner.sourceInventorySha256,
    native: manifest.native.map(({ role, sourceTreeSha256, buildMetadataSha256 }) => ({
      role,
      sourceTreeSha256,
      buildMetadataSha256,
    })),
  } as RuntimeExpectations;
  const input = { resourcesPath, nodeExecPath: helper, platform: "darwin", arch: "arm64" };
  const attestation: SignatureAttestation = {
    verifySignatures: async (request) => ({
      verified: true,
      manifestSha256: request.manifestSha256,
      teamId: request.expectedTeamId,
    }),
  };
  return { root, rea, manifest, expected, input, attestation, helper, put };
}
it("validates complete owned resource tree but cannot claim configured without explicit attestation", async () => {
  const f = await ownedFixture();
  expect(await resolvePackagedReaRuntime(f.input, f.expected)).toEqual({
    state: "unavailable",
    reason: "signature_unverified",
  });
  const resolved = await resolvePackagedReaRuntime(f.input, f.expected, f.attestation);
  expect(resolved.state).toBe("configured");
  if (resolved.state !== "configured") throw new Error("fixture-refused");
  expect(describeRuntime(resolved.runtime)).toEqual({
    version: "6.5.0",
    platform: "darwin-arm64",
    resourceDigest: hash(await readFile(path.join(f.rea, "runtime-manifest.json"))),
    adapterVersion: "owned-static-v1",
  });
  expect(Object.keys(resolved.runtime)).toEqual([]);
  expect(() => describeRuntime({} as typeof resolved.runtime)).toThrow();
});
it("rejects GUI fallback, wrong trusted identity and unsupported platform before attestation", async () => {
  const f = await ownedFixture();
  let calls = 0;
  const attestation: SignatureAttestation = {
    verifySignatures: async () => {
      calls++;
      throw new Error("must-not-run");
    },
  };
  expect(
    (await resolvePackagedReaRuntime({ ...f.input, platform: "linux" }, f.expected, attestation))
      .state,
  ).toBe("unavailable");
  expect(
    await resolvePackagedReaRuntime(
      { ...f.input, nodeExecPath: path.join(f.root, "App.app/Contents/MacOS/App") },
      f.expected,
      attestation,
    ),
  ).toEqual({ state: "unavailable", reason: "helper_invalid" });
  expect(
    (
      await resolvePackagedReaRuntime(
        f.input,
        { ...f.expected, runnerSourceInventorySha256: "0".repeat(64) },
        attestation,
      )
    ).state,
  ).toBe("unavailable");
  expect(calls).toBe(0);
});
it("rejects changed, extra, missing and symlinked owned resources", async () => {
  const f = await ownedFixture(),
    entry = path.join(f.rea, "runner-v1/entry.mjs");
  await writeFile(entry, "drift");
  expect((await resolvePackagedReaRuntime(f.input, f.expected, f.attestation)).state).toBe(
    "unavailable",
  );
  await writeFile(entry, "entry");
  await f.put(path.join(f.rea, "extra"), "extra");
  expect((await resolvePackagedReaRuntime(f.input, f.expected, f.attestation)).state).toBe(
    "unavailable",
  );
  await rm(path.join(f.rea, "extra"));
  await rm(entry);
  expect((await resolvePackagedReaRuntime(f.input, f.expected, f.attestation)).state).toBe(
    "unavailable",
  );
  await symlink(f.helper, entry);
  expect((await resolvePackagedReaRuntime(f.input, f.expected, f.attestation)).state).toBe(
    "unavailable",
  );
});
it("rejects false, throwing, wrong-digest and post-attestation manifest drift", async () => {
  const f = await ownedFixture();
  for (const attestation of [
    { verifySignatures: async () => ({ verified: false as const, reason: "invalid" as const }) },
    {
      verifySignatures: async () => {
        throw new Error("injected");
      },
    },
    {
      verifySignatures: async () => ({
        verified: true as const,
        manifestSha256: "0".repeat(64),
        teamId: f.expected.teamId,
      }),
    },
    {
      verifySignatures: async (
        request: Parameters<SignatureAttestation["verifySignatures"]>[0],
      ) => {
        await writeFile(path.join(f.rea, "runtime-manifest.json"), "{}");
        return {
          verified: true as const,
          manifestSha256: request.manifestSha256,
          teamId: request.expectedTeamId,
        };
      },
    },
  ])
    expect((await resolvePackagedReaRuntime(f.input, f.expected, attestation)).state).toBe(
      "unavailable",
    );
});

it("rejects self-consistent signed flat inventory with false trusted base, overlay or runner subtree claims", async () => {
  for (const resource of ["base/index.js", "overlay-v1/runtime/index.js", "runner-v1/entry.mjs"]) {
    const f = await ownedFixture();
    await writeFile(path.join(f.rea, resource), "changed-but-self-consistent");
    const row = f.manifest.inventory.find((item) => item.path === resource);
    if (!row) throw new Error("fixture-row-missing");
    row.bytes = Buffer.byteLength("changed-but-self-consistent");
    row.sha256 = hash("changed-but-self-consistent");
    f.manifest.inventorySha256 = inventoryDigest(f.manifest.inventory);
    await writeFile(path.join(f.rea, "runtime-manifest.json"), JSON.stringify(f.manifest));
    expect(await resolvePackagedReaRuntime(f.input, f.expected, f.attestation)).toEqual({
      state: "unavailable",
      reason: "resource_mismatch",
    });
  }
});
