import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import os from "node:os";

// The machine under the runs: disk and memory. A Factory that runs out of either fails in ways
// no rule about stations can heal, so Medic watches them and asks before it frees anything.

export interface MachineFacts {
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  /** Percent of memory the system says is free, 0-100. */
  memoryFreePercent: number | null;
}

/** Free space is low when under 5 GB or 5 % of the volume. */
export function diskIsLow(facts: MachineFacts): boolean {
  if (facts.diskFreeBytes === null || facts.diskTotalBytes === null) return false;
  const free = facts.diskFreeBytes;
  return free < 5 * 1024 ** 3 || free / facts.diskTotalBytes < 0.05;
}

/** Memory is short when the system reports under 10 % free. */
export function memoryIsShort(facts: MachineFacts): boolean {
  return facts.memoryFreePercent !== null && facts.memoryFreePercent < 10;
}

export function gigabytes(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB`;
}

function darwinMemoryFreePercent(): Promise<number | null> {
  return new Promise((resolve) => {
    execFile("memory_pressure", ["-Q"], { timeout: 5_000 }, (error, stdout) => {
      if (error) return resolve(null);
      const match = stdout.match(/free percentage:\s*(\d+)%/i);
      resolve(match ? Number(match[1]) : null);
    });
  });
}

export async function readMachineFacts(path: string): Promise<MachineFacts> {
  let diskFreeBytes: number | null = null;
  let diskTotalBytes: number | null = null;
  try {
    const stats = await statfs(path);
    diskFreeBytes = stats.bavail * stats.bsize;
    diskTotalBytes = stats.blocks * stats.bsize;
  } catch {
    // An unreadable volume is no reason to warn.
  }
  const memoryFreePercent =
    process.platform === "darwin"
      ? await darwinMemoryFreePercent()
      : Math.round((os.freemem() / os.totalmem()) * 100);
  return { diskFreeBytes, diskTotalBytes, memoryFreePercent };
}
