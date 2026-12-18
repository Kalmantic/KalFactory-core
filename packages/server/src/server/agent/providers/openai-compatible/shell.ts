import { spawn } from "node:child_process";

export interface ShellRunInput {
  command: string;
  cwd: string;
  onLine: (line: string) => void;
  signal: AbortSignal;
}

/** Confirmed commands run as one bash -lc argument, not through a host shell string. */
export function runShellCommand(input: ShellRunInput): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", ["-lc", input.command], {
      cwd: input.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const onAbort = () => {
      child.kill("SIGTERM");
    };
    if (input.signal.aborted) onAbort();
    else input.signal.addEventListener("abort", onAbort, { once: true });

    let buffer = "";
    const consume = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) input.onLine(line);
    };
    child.stdout.on("data", consume);
    child.stderr.on("data", consume);
    child.on("error", (error) => {
      input.signal.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      input.signal.removeEventListener("abort", onAbort);
      if (buffer.length > 0) input.onLine(buffer);
      resolve(code ?? 1);
    });
  });
}
