import { useCallback, useEffect, useState } from "react";

import { sentence, studioInvoke } from "./client";
import type { FoundAgent } from "./types";

function readAgents(value: unknown): FoundAgent[] {
  if (!value || typeof value !== "object" || !("detection" in value)) return [];
  const detection = value.detection;
  if (!detection || typeof detection !== "object" || !("agents" in detection)) return [];
  if (!Array.isArray(detection.agents)) return [];
  return detection.agents.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("id" in item) || typeof item.id !== "string") return [];
    if (!("name" in item) || typeof item.name !== "string") return [];
    const detail = "detail" in item && typeof item.detail === "string" ? item.detail : "";
    const ready = "ready" in item && item.ready === true;
    return [{ id: item.id, name: item.name, detail, ready }];
  });
}

function readSentence(value: unknown): string | null {
  if (!value || typeof value !== "object" || !("detection" in value)) return null;
  const detection = value.detection;
  if (!detection || typeof detection !== "object" || !("sentence" in detection)) return null;
  return typeof detection.sentence === "string" ? detection.sentence : null;
}

function readRecommended(value: unknown): string | null {
  if (!value || typeof value !== "object" || !("detection" in value)) return null;
  const detection = value.detection;
  if (!detection || typeof detection !== "object" || !("recommendedId" in detection)) return null;
  return typeof detection.recommendedId === "string" ? detection.recommendedId : null;
}

/** First launch: find a signed-in agent, install Antigravity if none is ready, then ask. */
export function useSetup() {
  const [line, setLine] = useState<string | null>(null);
  const [agents, setAgents] = useState<FoundAgent[]>([]);
  const [signInUrl, setSignInUrl] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    const value = await studioInvoke("studio_detect");
    setAgents(readAgents(value));
    setLine(readSentence(value));
    const recommended = readRecommended(value);
    const found = readAgents(value);
    const agy = found.find((agent) => agent.id === "agy");
    if (recommended) {
      setSignInUrl(null);
      setReady(true);
      return;
    }
    if (agy && !agy.ready) {
      const login = await studioInvoke("studio_agy_login");
      if (login && typeof login === "object" && "url" in login && typeof login.url === "string") {
        setSignInUrl(login.url);
      }
      setReady(false);
      return;
    }
    const installed = await studioInvoke("studio_install_agy");
    if (installed && typeof installed === "object" && "ok" in installed && installed.ok === false) {
      const message =
        "message" in installed && typeof installed.message === "string"
          ? installed.message
          : "Antigravity could not be installed.";
      setInstallError(message);
      setReady(false);
      return;
    }
    const again = await studioInvoke("studio_detect");
    setAgents(readAgents(again));
    setLine(readSentence(again));
    if (readRecommended(again)) {
      setReady(true);
      return;
    }
    const login = await studioInvoke("studio_agy_login");
    if (login && typeof login === "object" && "url" in login && typeof login.url === "string") {
      setSignInUrl(login.url);
    }
  }, []);

  useEffect(() => {
    void refresh().catch((reason: unknown) => setInstallError(sentence(reason)));
  }, [refresh]);

  useEffect(() => {
    if (!signInUrl) return;
    const timer = setInterval(() => {
      void studioInvoke("studio_agy_ready")
        .then((value) => {
          if (value && typeof value === "object" && "ready" in value && value.ready === true) {
            setSignInUrl(null);
            void refresh();
          }
          return null;
        })
        .catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [refresh, signInUrl]);

  const choose = useCallback(
    (id: string) => {
      void studioInvoke("studio_choose", { id }).then(() => refresh());
    },
    [refresh],
  );

  const openModel = useCallback(() => {
    void studioInvoke("studio_choose", { id: "ollama" }).then(() => {
      setInstallError(null);
      setReady(true);
      return refresh();
    });
  }, [refresh]);

  return { line, agents, signInUrl, installError, ready, choose, openModel };
}
