import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import type { LineRun } from "@/clone/preview";
import { BottleneckCard } from "./bottleneck-card";
import { CloneStep } from "./clone-step";
import { FactoryComposer } from "./composer";
import { AssemblyLine } from "./line";
import { StudioSession } from "./session";
import { SetupCard } from "./setup-card";
import { TeamNotes } from "./team-notes";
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
  prompt,
  change,
  changeKey,
  device,
  selecting,
  busy,
  cloneBusy,
  bottleneck,
  progress,
  stuck,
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
  prompt: string;
  change: string;
  changeKey: string;
  device: DeviceSize;
  selecting: boolean;
  busy: boolean;
  cloneBusy: boolean;
  bottleneck: string | null;
  progress: string | null;
  stuck: boolean;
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
  const examples = [t("studio.exampleHabit"), t("studio.exampleNotes"), t("studio.exampleClone")];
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
          <FactoryComposer
            fieldKey={String(spoken)}
            placeholder={t("studio.field")}
            action={t("studio.build")}
            busy={busy}
            testID="studio-prompt"
            initial={prompt}
            onChange={onPrompt}
            onSend={onMake}
            onSpeak={onSpeak}
          />
          <View style={styles.chips}>
            {examples.map((example) => (
              <ExampleChip key={example} label={example} onPick={onSpeak} />
            ))}
          </View>
          <SetupCard
            sentence={setupLine ?? t("studio.looking")}
            agents={agents}
            signInUrl={null}
            installError={null}
            onChoose={onChoose}
            onOpenModel={onOpenModel}
          />
        </View>
      ) : null}
      {working ? (
        <View style={styles.split} testID="studio-working">
          <View style={styles.column}>
            <Text style={styles.headline}>{t("studio.buildingNow")}</Text>
            <AssemblyLine
              steps={[
                t("studio.understanding"),
                t("studio.designing"),
                t("studio.building"),
                t("studio.checking"),
              ]}
              active={2}
              outcome={progress ?? t("studio.buildingNow")}
            />
            <TeamNotes
              team={[]}
              note={progress ?? t("studio.making")}
              thinksLike={t("studio.thinksLike")}
            />
            <BottleneckCard line={bottleneck ?? t("studio.workingNow")} />
          </View>
          <View style={styles.preview}>
            <View style={styles.skeleton} />
            <View style={styles.skeletonShort} />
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
      {stuck && app ? (
        <View style={styles.column} testID="studio-stuck">
          <Text style={styles.headline}>{t("studio.yourTurn")}</Text>
          <Text style={styles.body}>{t("studio.bugStuck")}</Text>
          <FactoryComposer
            fieldKey={changeKey}
            placeholder={t("studio.whatChange")}
            action={t("studio.iterate")}
            busy={busy}
            testID="studio-stuck-change"
            onChange={onChange}
            onSend={onIterate}
            onSpeak={onChange}
          />
        </View>
      ) : null}
      {app && !composing && !cloneOpen && !working && !stuck && ready ? (
        <StudioSession
          key={app.name}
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

function ExampleChip({ label, onPick }: { label: string; onPick: (value: string) => void }) {
  const press = useCallback(() => onPick(label), [label, onPick]);
  return (
    <Pressable onPress={press} style={styles.chip} testID="studio-example">
      <Text style={styles.body}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  ask: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 680,
    gap: theme.spacing[4],
    paddingTop: theme.spacing[8],
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  chip: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.factoryPanel,
  },
  split: { flexDirection: "row", gap: theme.spacing[6], minHeight: 480, width: "100%" },
  column: { width: 400, gap: theme.spacing[4] },
  preview: {
    flex: 1,
    minHeight: 420,
    backgroundColor: theme.colors.factoryPanel,
    padding: theme.spacing[4],
    borderRadius: theme.borderRadius.lg,
    gap: theme.spacing[3],
  },
  skeleton: { height: 18, borderRadius: 6, backgroundColor: theme.colors.factoryGround },
  skeletonShort: {
    height: 18,
    width: "60%",
    borderRadius: 6,
    backgroundColor: theme.colors.factoryGround,
  },
  headline: { color: theme.colors.foreground, fontSize: 32 },
  body: { color: theme.colors.foreground, fontSize: 16 },
}));
