import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, ScrollView, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { APP_BRAND_NAME } from "@/constants/distribution";
import { IntakeSources } from "@/clone/sources";
import { useCloneLine } from "@/clone/use-line";
import { CloneStep } from "./clone-step";
import { PromptCard } from "./prompt-card";
import { StudioSession } from "./session";
import type { DeviceSize } from "./types";
import { useStudio } from "./use-studio";

function isUrl(value: string): boolean {
  return /^https?:\/\//.test(value.trim());
}

export function StudioHome({
  otherWork,
  activity,
  onToggleOther,
  onToggleActivity,
  onAcceptGoal,
}: {
  otherWork: boolean;
  activity: boolean;
  onToggleOther: () => void;
  onToggleActivity: () => void;
  onAcceptGoal: (goal: string) => void;
}) {
  const { t } = useTranslation();
  const studio = useStudio();
  const line = useCloneLine();
  const [prompt, setPrompt] = useState("");
  const [spoken, setSpoken] = useState(0);
  const [change, setChange] = useState("");
  const [changeTick, setChangeTick] = useState(0);
  const [composing, setComposing] = useState(false);
  const [modelUrl, setModelUrl] = useState("");
  const [device, setDevice] = useState<DeviceSize>("desktop");
  const [selecting, setSelecting] = useState(false);
  const [compare, setCompare] = useState(false);
  const app = studio.app;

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
  const drop = useCallback(
    (note: string) => {
      setPrompt(note);
      setSpoken((value) => value + 1);
      void studio.run("studio_create", { prompt: note }, t("studio.making"));
    },
    [studio, t],
  );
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
  const saveModel = useCallback(() => {
    if (!modelUrl.trim()) return;
    void studio.run("studio_set_model", { url: modelUrl.trim() });
  }, [modelUrl, studio]);
  const installAgy = useCallback(() => {
    void studio.run("studio_install_agy");
  }, [studio]);
  const recheck = useCallback(() => {
    void studio.run("studio_readiness");
  }, [studio]);
  const pick = useCallback((label: string) => {
    setSelecting(false);
    setChange(label ? `Change this: ${label}` : "Change this");
  }, []);
  const chooseDesign = useCallback(
    (id: string) => {
      void line.choose(id);
    },
    [line],
  );
  const continueClone = useCallback(() => {
    void line.proceed();
  }, [line]);
  const toggleCompare = useCallback(() => setCompare((open) => !open), []);
  const startSelect = useCallback(() => setSelecting(true), []);
  const startNew = useCallback(() => setComposing(true), []);
  const cloneOpen = Boolean(line.run && line.run.stage !== "done");
  const showPrompt = !cloneOpen && (!app || composing);

  return (
    <ScrollView contentContainerStyle={styles.page} testID="studio-home">
      <Text style={styles.kicker}>{APP_BRAND_NAME}</Text>
      {showPrompt ? (
        <PromptCard
          gap={studio.gap}
          promptKey={String(spoken)}
          busy={studio.busy}
          onPrompt={setPrompt}
          onMake={make}
          onSpeak={speak}
          onModel={setModelUrl}
          onSaveModel={saveModel}
          onInstallAgy={installAgy}
          onRecheck={recheck}
          onDrop={drop}
        />
      ) : null}
      {studio.progress ? <Text style={styles.note}>{studio.progress}</Text> : null}
      {cloneOpen && line.run ? (
        <CloneStep
          run={line.run}
          busy={line.busy}
          onContinue={continueClone}
          onPick={chooseDesign}
        />
      ) : null}
      {app && !composing && !cloneOpen ? (
        <StudioSession
          app={app}
          change={change}
          changeKey={String(changeTick)}
          device={device}
          selecting={selecting}
          compare={compare}
          busy={studio.busy}
          onChange={setChange}
          onIterate={iterate}
          onRevert={revert}
          onDevice={setDevice}
          onSelect={startSelect}
          onPicked={pick}
          onCompare={toggleCompare}
        />
      ) : null}
      {studio.error ? <Text style={styles.error}>{studio.error}</Text> : null}
      {line.error ? <Text style={styles.error}>{line.error}</Text> : null}
      {app ? (
        <Pressable onPress={startNew} testID="studio-new">
          <Text style={styles.link}>{t("studio.newApp")}</Text>
        </Pressable>
      ) : null}
      <Pressable onPress={onToggleActivity} testID="studio-activity">
        <Text style={styles.link}>
          {activity ? t("studio.hideActivity") : t("studio.activity")}
        </Text>
      </Pressable>
      <Pressable onPress={onToggleOther} testID="studio-more">
        <Text style={styles.link}>{otherWork ? t("studio.hideMore") : t("studio.more")}</Text>
      </Pressable>
      {otherWork ? <IntakeSources onAcceptGoal={onAcceptGoal} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[6],
    paddingVertical: theme.spacing[4],
  },
  kicker: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  note: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  link: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    paddingVertical: theme.spacing[2],
  },
  error: { color: theme.colors.sendbackText, fontSize: theme.fontSize.sm },
}));
