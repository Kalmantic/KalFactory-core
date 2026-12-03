import { readFile } from "node:fs/promises";
import { Command } from "commander";
import { resolveopenKalsHome } from "@openkals/server";
import { runMedic } from "../../medic/run.js";
import { medicPaths } from "../../medic/store.js";
import type { MedicState } from "../../medic/types.js";

// Factory Medic (design/factory-medic.md). The desktop app runs `medic run` and keeps it alive;
// `medic status` reads what Medic last saw, without needing the daemon.

export function createMedicCommand(): Command {
  const medic = new Command("medic").description(
    "Factory Medic: watches Factory and PR runs and heals what breaks",
  );

  medic
    .command("run")
    .description("Watch every run on this host and heal it (runs until stopped)")
    .option("--host <host>", "Daemon host target")
    .option("--interval <seconds>", "Seconds between checks", "30")
    .action(async (options: { host?: string; interval: string }) => {
      const seconds = Number(options.interval);
      await runMedic({
        host: options.host,
        intervalMs: Number.isFinite(seconds) && seconds >= 5 ? seconds * 1000 : 30_000,
      });
      // Started by the app, Medic holds an IPC channel that keeps the process alive after it
      // stops; a Medic that never exits is never restarted.
      process.exit(0);
    });

  medic
    .command("status")
    .description("Show each live run as healthy, healing or needs you")
    .option("--json", "Print Medic's state as JSON")
    .action(async (options: { json?: boolean }) => {
      const file = medicPaths(resolveopenKalsHome()).state;
      let state: MedicState;
      try {
        state = JSON.parse(await readFile(file, "utf8")) as MedicState;
      } catch {
        process.stdout.write(options.json ? "null\n" : "Medic has not run on this host yet.\n");
        return;
      }
      if (options.json) {
        process.stdout.write(`${JSON.stringify(state, null, 2)}\n`);
        return;
      }
      const head = state.medic.enabled
        ? `Medic checked at ${state.updatedAt} · daemon ${state.medic.daemon} · Factory ${state.medic.factory}`
        : "Medic is switched off.";
      const rows = state.runs.map(
        (run) => `${run.state.padEnd(10)} ${run.name}${run.line ? ` · ${run.line}` : ""}`,
      );
      process.stdout.write(`${[head, ...rows].join("\n")}\n`);
    });

  return medic;
}
