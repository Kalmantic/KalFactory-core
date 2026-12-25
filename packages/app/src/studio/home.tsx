import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { useIsCompactFormFactor } from "@/constants/layout";
import { usePanelStore } from "@/stores/panel-store";
import { useCloneLine } from "@/clone/use-line";
import { ActivityDrawer } from "./activity";
import { StudioStage } from "./home-stage";
import type { DeviceSize } from "./types";
import { useSetup } from "./use-setup";
import { useStudio } from "./use-studio";

function isUrl(value: string): boolean {
  return /^https?:\/\//.test(value.trim());
}

function stageFlags(input: {
  app: { ready: boolean; stuck: boolean } | null;
  composing: boolean;
  busy: boolean;
  cloneOpen: boolean;
  setupReady: boolean;
}): { working: boolean; stuck: boolean; showAsk: boolean } {
  const fixing = Boolean(
    input.app && !input.app.ready && !input.app.stuck && !input.composing && !input.busy,
  );
  const stuck = Boolean(input.app?.stuck && !input.composing && !input.busy);
  const working = input.busy || fixing;
  const showAsk =
    input.setupReady && !input.cloneOpen && !working && !stuck && (!input.app || input.composing);
  return { working, stuck, showAsk };
}

export function StudioHome({
  activity,
  onToggleActivity,
}: {
  activity: boolean;
  onToggleActivity: () => void;
}) {
  const { t } = useTranslation();
  const studio = useStudio();
  const line = useCloneLine();
  const setup = useSetup();
  const [prompt, setPrompt] = useState("");
  const [spoken, setSpoken] = useState(0);
  const [change, setChange] = useState("");
  const [changeTick, setChangeTick] = useState(0);
  const [composing, setComposing] = useState(false);
  const [device, setDevice] = useState<DeviceSize>("desktop");
  const [selecting, setSelecting] = useState(false);
  const app = studio.app;
  const compact = useIsCompactFormFactor();
  const openSidebar = usePanelStore((state) => state.openDesktopAgentList);
  useEffect(() => {
    if (!compact) openSidebar();
  }, [compact, openSidebar]);

  const make = useCallback(() => {
    const text = prompt.trim();
    if (!text) return;
    if (isUrl(text)) {
      void line.start(text);
      return;
    }
    setComposing(false);
    void studio.run("studio_create", { prompt: text }, t("studio.making"));
  }, [line, prompt, studio, t]);
  const speak = useCallback((text: string) => {
    setPrompt(text);
    setSpoken((value) => value + 1);
  }, []);
  const iterate = useCallback(() => {
    if (!app || !change.trim()) return;
    void studio
      .run("studio_iterate", { name: app.name, change: change.trim() }, t("studio.making"))
      .then(() => {
        setChange("");
        setChangeTick((value) => value + 1);
        return null;
      });
  }, [app, change, studio, t]);
  const revert = useCallback(
    (sha: string) => {
      if (!app) return;
      void studio.run("studio_revert", { name: app.name, sha });
    },
    [app, studio],
  );
  const rename = useCallback(
    (title: string) => {
      if (!app) return;
      void studio.run("studio_rename", { name: app.name, title });
    },
    [app, studio],
  );
  const pick = useCallback((label: string) => {
    setSelecting(false);
    setChange(label ? `Change this: ${label}` : "Change this");
  }, []);
  const chooseDesign = useCallback(
    (id: string) => {
      // Keep the three picks on screen so the chosen one stays visible.
      void line.choose(id);
    },
    [line],
  );
  const continueClone = useCallback(() => void line.proceed(), [line]);
  const openChrome = useCallback(() => void line.chrome(), [line]);
  const differentUrl = useCallback(() => {
    void line.reset();
    setComposing(true);
  }, [line]);
  const describe = useCallback(
    (text: string) => {
      void line.redirect(text).then(() => line.proceed());
    },
    [line],
  );
  const startSelect = useCallback(() => setSelecting(true), []);
  const startNew = useCallback(() => {
    void line.reset();
    setComposing(true);
  }, [line]);

  const cloneOpen = Boolean(line.run);
  const flags = stageFlags({
    app,
    composing,
    busy: studio.busy,
    cloneOpen,
    setupReady: setup.ready,
  });
  const working = flags.working;
  const stuck = flags.stuck;
  const showAsk = flags.showAsk;

  return (
    <ScrollView contentContainerStyle={styles.page} testID="studio-home">
      <StudioStage
        ready={setup.ready}
        showAsk={showAsk}
        working={working}
        cloneRun={line.run}
        app={app}
        composing={composing}
        setupLine={setup.line}
        agents={setup.agents}
        signInUrl={setup.signInUrl}
        installError={setup.installError}
        spoken={spoken}
        prompt={prompt}
        change={change}
        changeKey={String(changeTick)}
        device={device}
        selecting={selecting}
        busy={studio.busy}
        cloneBusy={line.busy}
        bottleneck={working ? studio.bottleneck : line.bottleneck}
        progress={studio.progress ?? app?.bugNote ?? null}
        stuck={stuck}
        onChoose={setup.choose}
        onOpenModel={setup.openModel}
        onPrompt={setPrompt}
        onMake={make}
        onSpeak={speak}
        onContinue={continueClone}
        onPickDesign={chooseDesign}
        onChrome={openChrome}
        onDifferentUrl={differentUrl}
        onDescribe={describe}
        onChange={setChange}
        onIterate={iterate}
        onRevert={revert}
        onDevice={setDevice}
        onSelect={startSelect}
        onPicked={pick}
        onRename={rename}
      />
      {studio.error ? <Text style={styles.body}>{studio.error}</Text> : null}
      {line.error ? <Text style={styles.body}>{line.error}</Text> : null}
      {activity ? (
        <ActivityDrawer
          run={line.run}
          progress={studio.progress}
          error={line.error}
          bottleneck={line.bottleneck}
          stages={line.stages}
          details={app?.details}
        />
      ) : null}
      <View style={styles.quiet}>
        {(app && !showAsk) || line.run?.stage === "done" ? (
          <Button variant="secondary" onPress={startNew} testID="studio-new">
            {t("studio.newApp")}
          </Button>
        ) : null}
        {line.run || working || app ? (
          <Button variant="secondary" onPress={onToggleActivity} testID="studio-activity">
            {activity ? t("studio.hideActivity") : t("studio.activity")}
          </Button>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flexGrow: 1,
    width: "100%",
    gap: theme.spacing[4],
    paddingHorizontal: theme.spacing[6],
    paddingVertical: theme.spacing[6],
    backgroundColor: theme.colors.factoryGround,
  },
  ask: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 640,
    gap: theme.spacing[3],
    paddingTop: theme.spacing[8],
  },
  split: { flexDirection: "row", gap: theme.spacing[4], minHeight: 480, width: "100%" },
  preview: {
    flex: 1,
    minHeight: 420,
    backgroundColor: theme.colors.surface1,
    padding: theme.spacing[4],
  },
  headline: { color: theme.colors.foreground, fontSize: 32 },
  body: { color: theme.colors.foreground, fontSize: 16 },
  quiet: { flexDirection: "row", gap: theme.spacing[2] },
}));
