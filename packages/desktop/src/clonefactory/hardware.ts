import { execFileSync } from "node:child_process";
import { hostname } from "node:os";

export interface WorkerHardware {
  platform: NodeJS.Platform;
  localTest: boolean;
  machine: string;
  chip: string;
  badge: string;
}

function sysctl(name: string): string {
  try {
    return execFileSync("sysctl", ["-n", name], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

function macModelName(): string {
  try {
    const text = execFileSync("system_profiler", ["SPHardwareDataType"], { encoding: "utf8" });
    const line = text.split("\n").find((item) => item.includes("Model Name:"));
    return line?.split(":")[1]?.trim() ?? "";
  } catch {
    return "";
  }
}

/** Read the machine that is actually running the worker. Never invent a Mac name. */
export function readWorkerHardware(): WorkerHardware {
  if (process.platform === "darwin") {
    const machine = macModelName() || sysctl("hw.model") || "Mac";
    const chip = sysctl("machdep.cpu.brand_string") || sysctl("hw.model");
    return {
      platform: "darwin",
      localTest: false,
      machine,
      chip,
      badge: `Built on a Mac by KalFactory R Edition · ${machine}${chip ? ` · ${chip}` : ""}`,
    };
  }
  const machine = hostname();
  return {
    platform: process.platform,
    localTest: true,
    machine,
    chip: process.arch,
    badge: `Local test worker · ${machine} · not a Mac`,
  };
}
