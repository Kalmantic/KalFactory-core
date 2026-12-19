import { useCallback, useEffect, useState } from "react";

import { sentence, studioInvoke } from "./client";
import type { ReadinessGap, StudioApp } from "./types";

function readApp(value: unknown): StudioApp | null {
  if (!value || typeof value !== "object" || !("app" in value)) return null;
  const app = value.app;
  if (!app || typeof app !== "object") return null;
  if (!("name" in app) || typeof app.name !== "string") return null;
  if (!("path" in app) || typeof app.path !== "string") return null;
  const title = "title" in app && typeof app.title === "string" ? app.title : app.name;
  const url = "url" in app && typeof app.url === "string" ? app.url : null;
  const prompt = "prompt" in app && typeof app.prompt === "string" ? app.prompt : "";
  const progress = "progress" in app && typeof app.progress === "string" ? app.progress : "";
  const versions =
    "versions" in app && Array.isArray(app.versions)
      ? app.versions.flatMap((item) => {
          if (!item || typeof item !== "object") return [];
          if (!("id" in item) || typeof item.id !== "string") return [];
          if (!("message" in item) || typeof item.message !== "string") return [];
          const thumbnail =
            "thumbnail" in item && typeof item.thumbnail === "string" ? item.thumbnail : null;
          const at = "at" in item && typeof item.at === "number" ? item.at : 0;
          const current = "current" in item && item.current === true;
          return [{ id: item.id, message: item.message, thumbnail, at, current }];
        })
      : [];
  return { name: app.name, title, path: app.path, url, prompt, progress, versions };
}

function readGap(value: unknown): ReadinessGap | null {
  if (!value || typeof value !== "object" || !("gap" in value)) return null;
  const gap = value.gap;
  if (!gap || typeof gap !== "object") return null;
  if (!("id" in gap) || (gap.id !== "node" && gap.id !== "model")) return null;
  if (!("message" in gap) || typeof gap.message !== "string") return null;
  if (!("action" in gap) || typeof gap.action !== "string") return null;
  if (
    gap.action !== "install-node" &&
    gap.action !== "install-agy" &&
    gap.action !== "sign-in-agy" &&
    gap.action !== "set-model"
  ) {
    return null;
  }
  return { id: gap.id, message: gap.message, action: gap.action };
}

function readError(value: unknown): string | null {
  if (!value || typeof value !== "object" || !("error" in value)) return null;
  return typeof value.error === "string" ? value.error : null;
}

export function useStudio() {
  const [app, setApp] = useState<StudioApp | null>(null);
  const [gap, setGap] = useState<ReadinessGap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);

  const apply = useCallback((value: unknown) => {
    const failed = readError(value);
    if (failed) {
      setError(failed);
      return;
    }
    const next = readApp(value);
    if (next) setApp(next);
    setGap(readGap(value));
  }, []);

  useEffect(() => {
    void studioInvoke("studio_readiness")
      .then(apply)
      .catch((reason: unknown) => setError(sentence(reason)));
    void studioInvoke("studio_list")
      .then((value) => {
        if (
          !value ||
          typeof value !== "object" ||
          !("apps" in value) ||
          !Array.isArray(value.apps)
        ) {
          return;
        }
        const latest = readApp({ app: value.apps.at(-1) });
        if (latest) setApp(latest);
        return latest;
      })
      .catch((reason: unknown) => setError(sentence(reason)));
  }, [apply]);

  const run = useCallback(
    async (command: string, args?: Record<string, unknown>, note?: string) => {
      setBusy(true);
      setError(null);
      setProgress(note ?? null);
      try {
        apply(await studioInvoke(command, args));
      } catch (reason) {
        setError(sentence(reason));
      } finally {
        setBusy(false);
        setProgress(null);
      }
    },
    [apply],
  );

  return { app, gap, error, busy, progress, run };
}
