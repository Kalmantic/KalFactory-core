import { useCallback, useEffect, useState } from "react";

import { getDesktopHost } from "@/desktop/host";
import { parseLineRun } from "./parse";
import {
  previewContinue,
  previewRedirect,
  previewSavePrompt,
  previewStart,
  type LineRun,
} from "./preview";

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

const httpInvoke: Invoke = async (command, args) => {
  const response = await fetch("http://127.0.0.1:7420/invoke", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command, args }),
  });
  return response.json();
};

function desktopInvoke(): Invoke {
  const invoke = getDesktopHost()?.invoke;
  return typeof invoke === "function" ? invoke : httpInvoke;
}

function message(error: unknown): string {
  const raw = error instanceof Error ? error.message : "The line stopped.";
  if (raw.includes("destroyed") || raw.includes("openkals:invoke")) {
    return "The browser closed. Reopen it, then continue.";
  }
  return raw;
}

async function withImages(run: LineRun, invoke: Invoke): Promise<LineRun> {
  const files = new Set<string>();
  const consider = (value: string | null) => {
    if (value && !value.startsWith("data:")) files.add(value);
  };
  for (const page of run.pages) consider(page.screenshot);
  for (const compare of run.compares) {
    consider(compare.original);
    consider(compare.clone);
  }
  const mapped = new Map<string, string>();
  for (const file of files) {
    const raw = await invoke("clone_image", { file });
    if (!raw || typeof raw !== "object" || !("base64" in raw) || typeof raw.base64 !== "string")
      continue;
    mapped.set(file, `data:image/png;base64,${raw.base64}`);
  }
  const swap = (value: string | null) => (value ? (mapped.get(value) ?? value) : value);
  return {
    ...run,
    pages: run.pages.map((page) => ({ ...page, screenshot: swap(page.screenshot) })),
    compares: run.compares.map((item) => ({
      ...item,
      original: swap(item.original) ?? "",
      clone: swap(item.clone) ?? "",
    })),
  };
}

export function useCloneLine() {
  const [run, setRun] = useState<LineRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const invoke = desktopInvoke();

  const apply = useCallback(
    async (value: unknown) => {
      const parsed = parseLineRun(value);
      if (!parsed) return;
      setRun(invoke ? await withImages(parsed, invoke) : parsed);
    },
    [invoke],
  );

  useEffect(() => {
    if (!invoke) return;
    void invoke("clone_snapshot")
      .then(apply)
      .catch((reason: unknown) => setError(message(reason)));
  }, [apply, invoke]);

  const start = useCallback(
    async (url: string) => {
      setBusy(true);
      setError(null);
      try {
        if (!invoke) {
          setRun(previewStart(url));
          return;
        }
        await apply(await invoke("clone_start", { url }));
      } catch (reason) {
        setError(message(reason));
      } finally {
        setBusy(false);
      }
    },
    [apply, invoke],
  );

  const proceed = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      if (!invoke) {
        setRun((current) => (current ? previewContinue(current) : current));
        return;
      }
      await apply(await invoke("clone_continue"));
    } catch (reason) {
      setError(message(reason));
    } finally {
      setBusy(false);
    }
  }, [apply, invoke]);

  const redirect = useCallback(
    async (text: string) => {
      if (!invoke) {
        setRun((current) => (current ? previewRedirect(current, text) : current));
        return;
      }
      try {
        await apply(await invoke("clone_redirect", { text }));
      } catch (reason) {
        setError(message(reason));
      }
    },
    [apply, invoke],
  );

  const choose = useCallback(
    async (id: string) => {
      if (!invoke) return;
      try {
        await apply(await invoke("clone_choose", { id }));
      } catch (reason) {
        setError(message(reason));
      }
    },
    [apply, invoke],
  );

  const savePrompt = useCallback(
    async (roleId: string, prompt: string) => {
      if (!invoke) {
        setRun((current) => (current ? previewSavePrompt(current, roleId, prompt) : current));
        return;
      }
      try {
        await apply(await invoke("clone_save_prompt", { roleId, prompt }));
      } catch (reason) {
        setError(message(reason));
      }
    },
    [apply, invoke],
  );

  return { run, error, busy, desktop: true, start, proceed, redirect, choose, savePrompt };
}
