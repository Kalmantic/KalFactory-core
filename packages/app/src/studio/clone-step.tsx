import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { SitePane } from "@/clone/site-pane";
import { getDesktopHost } from "@/desktop/host";
import type { LineRun } from "@/clone/preview";
import { BlockedTurn, DesignTurn, FailedTurn } from "./clone-cards";
import { BottleneckCard } from "./bottleneck-card";
import { AssemblyLine } from "./line";
import { TeamNotes } from "./team-notes";
import { Thumb } from "./thumb";

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function lineIndex(stage: LineRun["stage"]): number {
  if (stage === "design") return 1;
  if (stage === "build") return 2;
  if (stage === "verify" || stage === "done") return 3;
  return 0;
}

function cloneFailed(run: LineRun): boolean {
  if (run.status === "failed") return true;
  return run.checkpoint === "verify" && Boolean(run.error || run.report);
}

export function CloneStep({
  run,
  busy,
  bottleneck,
  onContinue,
  onPick,
  onChrome,
  onDifferentUrl,
  onDescribe,
}: {
  run: LineRun;
  busy: boolean;
  bottleneck: string | null;
  onContinue: () => void;
  onPick: (id: string) => void;
  onChrome: () => void;
  onDifferentUrl: () => void;
  onDescribe: (text: string) => void;
}) {
  const { t } = useTranslation();
  const checkpoint = run.checkpoint;
  const picks = run.design && run.design.selectedId === null ? run.design.options : [];
  const needsSite = checkpoint === "login" || checkpoint === "blocked";
  const [checkClear, setCheckClear] = useState(false);
  const [chromeOpened, setChromeOpened] = useState(false);
  const [own, setOwn] = useState("");
  const [details, setDetails] = useState(false);
  const advanced = useRef(false);

  useEffect(() => {
    if (checkpoint !== "blocked") return;
    advanced.current = false;
    const invoke = getDesktopHost()?.invoke;
    if (typeof invoke !== "function") return;
    let stopped = false;
    const tick = () => {
      void invoke("clone_pane_check")
        .then((value) => {
          if (stopped || !value || typeof value !== "object" || !("blocked" in value)) return;
          const clear = value.blocked === false;
          setCheckClear(clear);
          if (clear && !advanced.current) {
            advanced.current = true;
            onContinue();
          }
          return null;
        })
        .catch(() => undefined);
    };
    const timer = setInterval(tick, 1500);
    tick();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [checkpoint, onContinue]);

  const chrome = useCallback(() => {
    setChromeOpened(true);
    onChrome();
  }, [onChrome]);
  const sendOwn = useCallback(() => {
    if (own.trim()) onDescribe(own.trim());
  }, [onDescribe, own]);
  const keepOriginal = useCallback(() => onPick("keep"), [onPick]);
  const toggleDetails = useCallback(() => setDetails((open) => !open), []);

  const outcome =
    run.pages.length > 0
      ? t("studio.capturedPages", { count: run.pages.length })
      : t("studio.openedSite", { host: hostOf(run.url) });

  return (
    <View style={styles.split} testID="clone-step">
      <View style={styles.card}>
        <AssemblyLine
          steps={[
            t("studio.understanding"),
            t("studio.designing"),
            t("studio.building"),
            t("studio.checking"),
          ]}
          active={lineIndex(run.stage)}
          failed={cloneFailed(run)}
          outcome={outcome}
        />
        {bottleneck ? <BottleneckCard line={bottleneck} /> : null}
        <TeamNotes team={run.team} note={outcome} thinksLike={t("studio.thinksLike")} />
        {checkpoint === "blocked" ? (
          <BlockedTurn
            host={hostOf(run.url)}
            busy={busy}
            checkClear={checkClear}
            chromeOpened={chromeOpened}
            onContinue={onContinue}
            onChrome={chrome}
            onDifferentUrl={onDifferentUrl}
          />
        ) : null}
        {checkpoint === "login" ? (
          <View style={styles.turn} testID="clone-your-turn">
            <Text style={styles.title}>{t("studio.yourTurnLogin", { host: hostOf(run.url) })}</Text>
            <Button variant="default" onPress={onContinue} disabled={busy} testID="clone-signed-in">
              {t("studio.signedIn")}
            </Button>
          </View>
        ) : null}
        {picks.length > 0 ? <Text style={styles.title}>{t("studio.pickDesign")}</Text> : null}
        {cloneFailed(run) ? (
          <FailedTurn
            run={run}
            busy={busy}
            details={details}
            onContinue={onContinue}
            onDetails={toggleDetails}
            onDifferentUrl={onDifferentUrl}
          />
        ) : null}
      </View>
      <View style={styles.right}>
        <CloneRight
          run={run}
          needsSite={needsSite}
          picks={picks}
          onOwn={setOwn}
          onPick={onPick}
          onSend={sendOwn}
          onKeep={keepOriginal}
          onChrome={chrome}
        />
      </View>
    </View>
  );
}

function CloneRight({
  run,
  needsSite,
  picks,
  onOwn,
  onPick,
  onSend,
  onKeep,
  onChrome,
}: {
  run: LineRun;
  needsSite: boolean;
  picks: NonNullable<LineRun["design"]>["options"];
  onOwn: (value: string) => void;
  onPick: (id: string) => void;
  onSend: () => void;
  onKeep: () => void;
  onChrome: () => void;
}) {
  const { t } = useTranslation();
  if (needsSite) {
    return (
      <SitePane
        url={run.url}
        label={t("studio.sitePanel")}
        backLabel={t("studio.back")}
        reloadLabel={t("studio.reload")}
        chromeLabel={t("studio.openChrome")}
        popLabel={t("studio.popOut")}
        failedLabel={t("studio.browserFailed")}
        onChrome={onChrome}
      />
    );
  }
  if (picks.length > 0) {
    return (
      <DesignTurn
        picks={picks}
        before={run.pages[0]?.screenshot ?? null}
        onOwn={onOwn}
        onPick={onPick}
        onSend={onSend}
        onKeep={onKeep}
      />
    );
  }
  const shots = run.pages.filter((page) => page.screenshot);
  return (
    <View style={styles.artifacts} testID="clone-artifacts">
      {run.status === "failed" && shots[0]?.screenshot ? (
        <View style={styles.dim}>
          <Thumb uri={shots[0].screenshot} wide />
          <Text style={styles.body}>{t("studio.fixingBuild")}</Text>
        </View>
      ) : null}
      {shots.length === 0 ? (
        <Text style={styles.body}>
          {run.status === "failed" ? t("studio.nothingCaptured") : t("studio.readingSite")}
        </Text>
      ) : null}
      {run.status === "failed" ? <Text style={styles.body}>{run.url}</Text> : null}
      {shots.map((page) =>
        page.screenshot ? <Thumb key={page.name} uri={page.screenshot} wide /> : null,
      )}
      {run.compares.map((item) => (
        <Thumb key={item.name} uri={item.clone} wide />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  split: { flexDirection: "row", gap: theme.spacing[4], minHeight: 560, width: "100%" },
  card: { width: 420, gap: theme.spacing[3] },
  right: { flex: 1 },
  turn: { gap: theme.spacing[3] },
  title: { color: theme.colors.foreground, fontSize: 28 },
  artifacts: { gap: theme.spacing[2] },
  body: { color: theme.colors.foreground, fontSize: 16 },
  dim: { opacity: 0.55, gap: theme.spacing[2] },
}));
