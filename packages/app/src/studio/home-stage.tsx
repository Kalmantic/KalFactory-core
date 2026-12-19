import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import type { LineRun } from "@/clone/preview";
import { CloneStep } from "./clone-step";
import { FactoryComposer } from "./composer";
import { AssemblyLine } from "./line";
import { StudioSession } from "./session";
import { SetupCard } from "./setup-card";
import type { DeviceSize, FoundAgent, StudioApp } from "./types";

export function StudioStage({
  ready,
  showAsk,
  working,
  cloneRun,
  app,
  composing,
  setupLine,
  agents,
  signInUrl,
  installError,
  spoken,
  change,
  changeKey,
  device,
  selecting,
  busy,
  cloneBusy,
  bottleneck,
  progress,
  onChoose,
  onOpenModel,
  onPrompt,
  onMake,
  onSpeak,
  onContinue,
  onPickDesign,
  onChrome,
  onDifferentUrl,
  onDescribe,
  onChange,
  onIterate,
  onRevert,
  onDevice,
  onSelect,
  onPicked,
  onRename,
}: {
  ready: boolean;
  showAsk: boolean;
  working: boolean;
  cloneRun: LineRun | null;
  app: StudioApp | null;
  composing: boolean;
  setupLine: string | null;
  agents: FoundAgent[];
  signInUrl: string | null;
  installError: string | null;
  spoken: number;
  change: string;
  changeKey: string;
  device: DeviceSize;
  selecting: boolean;
  busy: boolean;
  cloneBusy: boolean;
  bottleneck: string | null;
  progress: string | null;
  onChoose: (id: string) => void;
  onOpenModel: () => void;
  onPrompt: (value: string) => void;
  onMake: () => void;
  onSpeak: (value: string) => void;
  onContinue: () => void;
  onPickDesign: (id: string) => void;
  onChrome: () => void;
  onDifferentUrl: () => void;
  onDescribe: (text: string) => void;
  onChange: (value: string) => void;
  onIterate: () => void;
  onRevert: (sha: string) => void;
  onDevice: (device: DeviceSize) => void;
  onSelect: () => void;
  onPicked: (label: string) => void;
  onRename: (title: string) => void;
}) {
  const { t } = useTranslation();
  const cloneOpen = Boolean(cloneRun && cloneRun.stage !== "done");
  return (
    <>
      {!ready ? (
        <SetupCard
          sentence={setupLine ?? t("studio.looking")}
          agents={agents}
          signInUrl={signInUrl}
          installError={installError}
          onChoose={onChoose}
          onOpenModel={onOpenModel}
        />
      ) : null}
      {showAsk ? (
        <View style={styles.ask} testID="studio-ask">
          <Text style={styles.headline}>{t("studio.ask")}</Text>
          <Text style={styles.body}>{setupLine ?? t("studio.looking")}</Text>
          <Text style={styles.body}>{t("studio.firstStep")}</Text>
          <FactoryComposer
            fieldKey={String(spoken)}
            placeholder={t("studio.field")}
            action={t("studio.make")}
            busy={busy}
            testID="studio-prompt"
            onChange={onPrompt}
            onSend={onMake}
            onSpeak={onSpeak}
          />
        </View>
      ) : null}
      {working ? (
        <View style={styles.split} testID="studio-working">
          <AssemblyLine
            steps={[
              t("studio.understanding"),
              t("studio.designing"),
              t("studio.building"),
              t("studio.checking"),
            ]}
            active={2}
            outcome={progress ?? t("studio.buildingNow")}
            bottleneck={bottleneck ?? t("studio.workingNow")}
          />
          <View style={styles.preview}>
            <Text style={styles.body}>{t("studio.startingApp")}</Text>
          </View>
        </View>
      ) : null}
      {cloneOpen && cloneRun ? (
        <CloneStep
          run={cloneRun}
          busy={cloneBusy}
          bottleneck={bottleneck}
          onContinue={onContinue}
          onPick={onPickDesign}
          onChrome={onChrome}
          onDifferentUrl={onDifferentUrl}
          onDescribe={onDescribe}
        />
      ) : null}
      {app && !composing && !cloneOpen && !working && ready ? (
        <StudioSession
          app={app}
          change={change}
          changeKey={changeKey}
          device={device}
          selecting={selecting}
          busy={busy}
          onChange={onChange}
          onIterate={onIterate}
          onRevert={onRevert}
          onDevice={onDevice}
          onSelect={onSelect}
          onPicked={onPicked}
          onRename={onRename}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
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
}));
