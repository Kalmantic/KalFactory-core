import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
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

function roleNote(run: LineRun, id: LineRun["team"][number]["id"]): string {
  return run.team.find((role) => role.id === id)?.artifact ?? "";
}

function stageOutcome(run: LineRun, captured: string): string {
  if (run.stage === "build") {
    // The Architect writes the plan first. Build starts after that note lands.
    return roleNote(run, "frontend").includes("Building")
      ? "Building the local pages."
      : "The Architect is writing the plan.";
  }
  if (run.stage === "verify") {
    return roleNote(run, "tester").startsWith("Pass:")
      ? "Verifier gate. Done stays closed until the check passes."
      : "Tester is checking the pages and the run.";
  }
  if (run.stage === "done") return "Done. The clone is running beside the original.";
  return captured;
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
  const picks = run.checkpoint === "design" && run.design ? run.design.options : [];
  const designing = picks.length > 0;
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
      <ScrollView
        style={designing ? styles.cardNarrow : styles.card}
        contentContainerStyle={styles.cardBody}
        testID="clone-left"
      >
        <AssemblyLine
          steps={[
            t("studio.understanding"),
            t("studio.designing"),
            t("studio.building"),
            t("studio.checking"),
          ]}
          active={lineIndex(run.stage)}
          failed={cloneFailed(run)}
          complete={run.stage === "done"}
          outcome={stageOutcome(run, outcome)}
        />
        {bottleneck ? <BottleneckCard line={bottleneck} /> : null}
        <CloneNotes team={run.team} />
        <TeamNotes team={run.team} note={outcome} />
        {run.stage === "done" ? (
          <View style={styles.turn} testID="clone-done">
            <Text style={styles.title}>Done</Text>
            <Text style={styles.body}>
              {run.localUrl ? `The clone is running at ${run.localUrl}` : "The clone is ready."}
            </Text>
            {run.report ? <Text style={styles.body}>{run.report}</Text> : null}
          </View>
        ) : null}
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
      </ScrollView>
      <ScrollView style={styles.right} contentContainerStyle={styles.cardBody}>
        <CloneRight
          run={run}
          needsSite={needsSite}
          picks={picks}
          onOwn={setOwn}
          onPick={onPick}
          onSend={sendOwn}
          onKeep={keepOriginal}
          onChrome={chrome}
          onContinue={onContinue}
          selectedId={run.design?.selectedId ?? null}
        />
      </ScrollView>
    </View>
  );
}

function CloneNotes({ team }: { team: LineRun["team"] }) {
  const research = team.find((role) => role.id === "researcher")?.artifact;
  const interviews = team.find((role) => role.id === "interviewer")?.artifact;
  const brief = team.find((role) => role.id === "pm")?.artifact;
  const plan = team.find((role) => role.id === "architect")?.artifact;
  const tester = team.find((role) => role.id === "tester")?.artifact;
  const verifier = team.find((role) => role.id === "verifier")?.artifact;
  return (
    <View style={styles.turn}>
      {research ? (
        <View testID="clone-research">
          <Text style={styles.title}>Research</Text>
          <Text style={styles.body}>{research}</Text>
        </View>
      ) : null}
      {interviews ? (
        <View testID="clone-interviews">
          <Text style={styles.title}>Interviews</Text>
          <Text style={styles.body}>{interviews}</Text>
        </View>
      ) : null}
      {brief ? (
        <View testID="clone-brief">
          <Text style={styles.title}>PM brief</Text>
          <Text style={styles.body}>{brief}</Text>
        </View>
      ) : null}
      {plan ? (
        <View testID="clone-plan">
          <Text style={styles.title}>Architect plan</Text>
          <Text style={styles.body}>{plan}</Text>
        </View>
      ) : null}
      {tester ? (
        <View testID="clone-tester">
          <Text style={styles.title}>Tester</Text>
          <Text style={styles.body}>{tester}</Text>
        </View>
      ) : null}
      {verifier ? (
        <View testID="clone-verifier">
          <Text style={styles.title}>Verifier</Text>
          <Text style={styles.body}>{verifier}</Text>
        </View>
      ) : null}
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
  onContinue,
  selectedId,
}: {
  run: LineRun;
  needsSite: boolean;
  picks: NonNullable<LineRun["design"]>["options"];
  onOwn: (value: string) => void;
  onPick: (id: string) => void;
  onSend: () => void;
  onKeep: () => void;
  onChrome: () => void;
  onContinue: () => void;
  selectedId: string | null;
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
        selectedId={selectedId}
        onContinue={onContinue}
      />
    );
  }
  const shots = run.pages.filter((page) => page.screenshot);
  if (run.stage === "done" && run.compares[0]) {
    return (
      <View style={styles.artifacts} testID="clone-side-by-side">
        <Text style={styles.body}>Original</Text>
        {run.compares[0].original ? <Thumb uri={run.compares[0].original} wide tall /> : null}
        <Text style={styles.body}>Clone</Text>
        {run.compares[0].clone ? <Thumb uri={run.compares[0].clone} wide tall /> : null}
        {run.localUrl ? <Text style={styles.body}>{run.localUrl}</Text> : null}
      </View>
    );
  }
  return (
    <View style={styles.artifacts} testID="clone-artifacts">
      {run.stage === "build" ? (
        <Text style={styles.body}>{stageOutcome(run, "Building the local pages.")}</Text>
      ) : null}
      {run.stage === "verify" ? (
        <Text style={styles.body}>{stageOutcome(run, "Checking the local pages.")}</Text>
      ) : null}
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
  split: { flexDirection: "row", gap: theme.spacing[4], height: 940, width: "100%" },
  card: { width: 420, flexShrink: 0 },
  cardNarrow: { width: 320, flexShrink: 0 },
  cardBody: { gap: theme.spacing[3], paddingBottom: theme.spacing[4] },
  right: { flex: 1, height: 940, minWidth: 0 },
  turn: { gap: theme.spacing[3] },
  title: { color: theme.colors.foreground, fontSize: 28 },
  artifacts: { gap: theme.spacing[2] },
  body: { color: theme.colors.foreground, fontSize: 16 },
  dim: { opacity: 0.55, gap: theme.spacing[2] },
}));
