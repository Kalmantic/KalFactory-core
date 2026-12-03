import { readFile, rename, unlink, writeFile } from "node:fs/promises";

// Two Medics on one home both act on every failure: each retries the station, each asks the
// healer, and the ledger shows every step twice. That happened when an app opened from inside
// an agent started its own Medic on the agent's dev home beside the one already watching it.
// One Medic per home holds medic.lock; another one stands by until the holder goes.

export type MedicLockClaim =
  | { ok: true; release: () => Promise<void> }
  | { ok: false; holder: number };

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function holderOf(file: string): Promise<number | null> {
  try {
    const pid = Number.parseInt((await readFile(file, "utf8")).trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export async function claimMedicLock(
  file: string,
  pid: number = process.pid,
  alive: (pid: number) => boolean = isAlive,
): Promise<MedicLockClaim> {
  const release = async () => {
    if ((await holderOf(file)) === pid) await unlink(file).catch(() => undefined);
  };
  try {
    await writeFile(file, `${String(pid)}\n`, { flag: "wx" });
    return { ok: true, release };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const holder = await holderOf(file);
  if (holder !== null && holder !== pid && alive(holder)) return { ok: false, holder };
  // A Medic that died without releasing leaves its lock behind; the next one takes it over.
  const temp = `${file}.${String(pid)}.tmp`;
  await writeFile(temp, `${String(pid)}\n`, "utf8");
  await rename(temp, file);
  return { ok: true, release };
}
