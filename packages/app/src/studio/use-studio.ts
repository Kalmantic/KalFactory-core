import { useCallback, useEffect, useState } from "react";

import { sentence, studioInvoke } from "./client";
import type { ReadinessGap, StudioApp } from "./types";

function textField(value: object, key: "title" | "prompt" | "progress", fallback: string): string {
  if (key === "title" && "title" in value && typeof value.title === "string") return value.title;
  if (key === "prompt" && "prompt" in value && typeof value.prompt === "string")
    return value.prompt;
  if (key === "progress" && "progress" in value && typeof value.progress === "string") {
    return value.progress;
  }
  return fallback;
}

function readVersions(value: object): StudioApp["versions"] {
  if (!("versions" in value) || !Array.isArray(value.versions)) return [];
  return value.versions.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("id" in item) || typeof item.id !== "string") return [];
    if (!("message" in item) || typeof item.message !== "string") return [];
    const thumbnail =
      "thumbnail" in item && typeof item.thumbnail === "string" ? item.thumbnail : null;
    const at = "at" in item && typeof item.at === "number" ? item.at : 0;
    const current = "current" in item && item.current === true;
    return [{ id: item.id, message: item.message, thumbnail, at, current }];
  });
}

function readDetails(value: object): string[] {
  if (!("details" in value) || !Array.isArray(value.details)) return [];
  return value.details.filter((item): item is string => typeof item === "string");
}

function readApp(value: unknown): StudioApp | null {
  if (!value || typeof value !== "object" || !("app" in value)) return null;
  const app = value.app;
  if (!app || typeof app !== "object") return null;
  if (!("name" in app) || typeof app.name !== "string") return null;
  if (!("path" in app) || typeof app.path !== "string") return null;
  return {
    name: app.name,
    title: textField(app, "title", app.name),
    path: app.path,
    url: "url" in app && typeof app.url === "string" ? app.url : null,
    prompt: textField(app, "prompt", ""),
    progress: textField(app, "progress", ""),
    versions: readVersions(app),
    bugs: "bugs" in app && typeof app.bugs === "number" ? app.bugs : 0,
    bugNote: "bugNote" in app && typeof app.bugNote === "string" ? app.bugNote : null,
    ready: !("ready" in app) || app.ready === true,
    stuck: "stuck" in app && app.stuck === true,
    details: readDetails(app),
  };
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
  const [bottleneck, setBottleneck] = useState<string | null>(null);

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
    const show = (event: Event) => {
      const name =
        event instanceof CustomEvent && typeof event.detail === "string" ? event.detail : "";
      if (!name) return;
      void studioInvoke("studio_show", { name })
        .then(apply)
        .catch((reason: unknown) => setError(sentence(reason)));
    };
    if (typeof window === "undefined") return;
    window.addEventListener("kalfactory-show", show);
    return () => window.removeEventListener("kalfactory-show", show);
  }, [apply]);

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

  useEffect(() => {
    if (!app?.name) return;
    const tick = () => {
      void studioInvoke("studio_show", { name: app.name })
        .then(apply)
        .catch(() => undefined);
    };
    const timer = setInterval(tick, 2000);
    return () => clearInterval(timer);
  }, [app?.name, apply]);

  useEffect(() => {
    if (!busy) {
      setBottleneck(null);
      return;
    }
    const tick = () => {
      void studioInvoke("studio_bottleneck", {
        id: "studio-generate",
        stage: "build",
        checkpoint: null,
        error: null,
      })
        .then((value) => {
          if (!value || typeof value !== "object" || !("line" in value)) return;
          if (typeof value.line === "string") setBottleneck(value.line);
          return null;
        })
        .catch(() => undefined);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [busy]);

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

  return { app, gap, error, busy, progress, bottleneck, run };
}
