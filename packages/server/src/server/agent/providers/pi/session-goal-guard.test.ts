import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pino from "pino";
import { expect, test } from "vitest";
import { PiRpcAgentClient } from "./agent.js";
import { FakePi } from "./test-utils/fake-pi.js";

test("unmanaged Pi resume and import refuse orphan Factory goal sessions before launch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-orphan-goal-"));
  const sessionFile = join(dir, "session.jsonl");
  const header = JSON.stringify({ type: "session", version: 3, id: "session-1", cwd: dir });
  const pi = new FakePi();
  const client = new PiRpcAgentClient({ logger: pino({ level: "silent" }), runtime: pi });
  try {
    writeFileSync(
      sessionFile,
      `${header}\n${JSON.stringify({ type: "custom", customType: "openkals-factory-goal.v1", data: {} })}\n`,
    );
    await expect(
      client.resumeSession({
        provider: "pi",
        sessionId: "session-1",
        nativeHandle: sessionFile,
        metadata: { cwd: dir },
      }),
    ).rejects.toThrow(/Factory-managed Pi sessions require/);
    const config = { provider: "pi", cwd: dir } as const;
    await expect(
      client.importSession(
        { providerHandleId: sessionFile, cwd: dir },
        { config, storedConfig: config },
      ),
    ).rejects.toThrow(/Factory-managed Pi sessions require/);
    expect(pi.recordedLaunches).toHaveLength(0);

    writeFileSync(
      sessionFile,
      `${header}\n${JSON.stringify({ type: "message", message: { role: "user", content: "hello" } })}\n`,
    );
    const session = await client.resumeSession({
      provider: "pi",
      sessionId: "session-1",
      nativeHandle: sessionFile,
      metadata: { cwd: dir },
    });
    expect(pi.recordedLaunches).toHaveLength(1);
    await session.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each(["invalid", "oversized", "unreadable"])(
  "Pi resume fails closed on %s session data",
  async (kind) => {
    const dir = mkdtempSync(join(tmpdir(), "pi-invalid-session-"));
    const sessionFile = join(dir, "session.jsonl");
    const pi = new FakePi();
    const client = new PiRpcAgentClient({ logger: pino({ level: "silent" }), runtime: pi });
    try {
      if (kind === "invalid") writeFileSync(sessionFile, '{"type":"session"}\n{broken');
      if (kind === "oversized")
        writeFileSync(sessionFile, '{"type":"session"}\n' + "x".repeat(8 * 1024 * 1024 + 1));
      await expect(
        client.resumeSession({
          provider: "pi",
          sessionId: "session-1",
          nativeHandle: sessionFile,
          metadata: { cwd: dir },
        }),
      ).rejects.toThrow(/Cannot verify Pi session file/);
      expect(pi.recordedLaunches).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("ordinary Pi resume accepts large image and tool strings without buffering a whole line", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-large-session-"));
  const sessionFile = join(dir, "session.jsonl");
  const fd = openSync(sessionFile, "w");
  try {
    writeSync(
      fd,
      '{"type":"session","id":"session-1"}\n{"type":"message","message":{"role":"user","image":"',
    );
    const chunk = "a".repeat(64 * 1024);
    for (let i = 0; i < 256; i++) writeSync(fd, chunk);
    writeSync(fd, '","toolOutput":"');
    for (let i = 0; i < 32; i++) writeSync(fd, chunk);
    writeSync(fd, '"}}\n');
  } finally {
    closeSync(fd);
  }
  const pi = new FakePi();
  const client = new PiRpcAgentClient({ logger: pino({ level: "silent" }), runtime: pi });
  try {
    const session = await client.resumeSession({
      provider: "pi",
      sessionId: "session-1",
      nativeHandle: sessionFile,
      metadata: { cwd: dir },
    });
    expect(pi.recordedLaunches).toHaveLength(1);
    await session.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the history guard scans a 96 MiB string under a 64 MiB JavaScript heap", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-bounded-heap-"));
  const file = join(dir, "session.jsonl");
  const fd = openSync(file, "w");
  try {
    writeSync(fd, '{"type":"session"}\n{"type":"message","image":"');
    const chunk = Buffer.alloc(1024 * 1024, 97);
    for (let i = 0; i < 96; i++) writeSync(fd, chunk);
    writeSync(fd, '"}\n');
  } finally {
    closeSync(fd);
  }
  try {
    const modulePath = fileURLToPath(new URL("./session-goal-guard.ts", import.meta.url));
    const script =
      "const guard = await import(process.argv[1]); await guard.assertUnmanagedPiSessionFile(process.argv[2]);";
    const result = spawnSync(
      process.execPath,
      [
        "--max-old-space-size=64",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        script,
        modulePath,
        file,
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
      },
    );
    expect(result.status, result.stderr).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 45_000);

test("escaped Factory markers crossing input chunks are rejected without starting Pi", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-split-goal-"));
  const sessionFile = join(dir, "session.jsonl");
  const header = '{"type":"session"}\n';
  const prefix = '{"type":"custom","padding":"';
  const padding = "x".repeat(64 * 1024 - header.length - prefix.length - 11);
  writeFileSync(
    sessionFile,
    `${header}${prefix}${padding}","custom\\u0054ype":"openkals-factory-goal\\u002ev1"}\n`,
  );
  const pi = new FakePi();
  const client = new PiRpcAgentClient({ logger: pino({ level: "silent" }), runtime: pi });
  try {
    await expect(
      client.resumeSession({
        provider: "pi",
        sessionId: "session-1",
        nativeHandle: sessionFile,
        metadata: { cwd: dir },
      }),
    ).rejects.toThrow(/Factory-managed Pi sessions require/);
    expect(pi.recordedLaunches).toHaveLength(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each(["bad-escape", "invalid-utf8", "incomplete-large-string"])(
  "large or corrupt Pi history fails closed: %s",
  async (kind) => {
    const dir = mkdtempSync(join(tmpdir(), "pi-corrupt-session-"));
    const sessionFile = join(dir, "session.jsonl");
    const prefix = '{"type":"session"}\n{"type":"message","data":"';
    if (kind === "bad-escape")
      writeFileSync(sessionFile, `${prefix}${"x".repeat(9 * 1024 * 1024)}\\x"}\n`);
    if (kind === "incomplete-large-string")
      writeFileSync(sessionFile, `${prefix}${"x".repeat(9 * 1024 * 1024)}`);
    if (kind === "invalid-utf8")
      writeFileSync(
        sessionFile,
        Buffer.concat([Buffer.from(prefix), Buffer.from([0xc3, 0x28]), Buffer.from('"}\n')]),
      );
    const pi = new FakePi();
    const client = new PiRpcAgentClient({ logger: pino({ level: "silent" }), runtime: pi });
    try {
      await expect(
        client.resumeSession({
          provider: "pi",
          sessionId: "session-1",
          nativeHandle: sessionFile,
          metadata: { cwd: dir },
        }),
      ).rejects.toThrow(/Cannot verify Pi session file/);
      expect(pi.recordedLaunches).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
