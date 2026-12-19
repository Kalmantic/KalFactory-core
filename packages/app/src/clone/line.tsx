import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { APP_BRAND_NAME } from "@/constants/distribution";
import { Button } from "@/components/ui/button";
import { EditingTextInput } from "@/components/ui/text-input";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { IntakeSources } from "./sources";
import { Shot } from "./shot";
import { HoldToTalk } from "./talk";
import { useCloneLine } from "./use-line";
import type { LineRole } from "./preview";

const STAGES = ["setup", "login", "capture", "design", "build", "verify"] as const;

function stageIndex(stage: string): number {
  if (stage === "done") return STAGES.length;
  const index = STAGES.findIndex((item) => item === stage);
  return index < 0 ? 0 : index;
}

function PromptField({
  role,
  onSave,
}: {
  role: LineRole;
  onSave: (roleId: string, prompt: string) => void;
}) {
  const save = useCallback(
    (prompt: string) => {
      onSave(role.id, prompt);
    },
    [onSave, role.id],
  );
  return (
    <View>
      <Text style={styles.note}>{`${role.name} · ${role.role}`}</Text>
      <EditingTextInput
        initialValue={role.prompt}
        multiline
        onChangeText={save}
        style={styles.prompt}
        testID={`clone-prompt-${role.id}`}
      />
    </View>
  );
}

export function CloneLine({
  otherWork,
  onToggleOther,
  onAcceptGoal,
}: {
  otherWork: boolean;
  onToggleOther: () => void;
  onAcceptGoal: (goal: string) => void;
}) {
  const { t } = useTranslation();
  const line = useCloneLine();
  const [url, setUrl] = useState("");
  const [redirect, setRedirect] = useState("");
  const urlInput = useRef<EditingTextInputHandle>(null);
  const run = line.run;
  const current = run ? stageIndex(run.stage) : -1;
  const submit = useCallback(() => {
    const match = url.match(/https?:\/\/\S+/);
    const target = match?.[0] ?? url.trim();
    if (!target.startsWith("http")) return;
    void line.start(target);
  }, [line, url]);
  const applySpeech = useCallback((text: string) => {
    setUrl(text);
    urlInput.current?.replaceText(text);
  }, []);
  const approve = useCallback(() => {
    if (redirect.trim()) void line.redirect(redirect.trim());
    else void line.proceed();
  }, [line, redirect]);
  const savePrompt = useCallback(
    (roleId: string, prompt: string) => {
      void line.savePrompt(roleId, prompt);
    },
    [line],
  );

  const actionKey = run?.checkpoint;
  const actionLabel = actionKey ? t(`line.actions.${actionKey}`) : "";

  return (
    <View style={styles.wrap} testID="clone-line">
      <Text style={styles.kicker}>{APP_BRAND_NAME}</Text>
      <Text style={styles.title}>{t("line.title")}</Text>
      <Text style={styles.note}>{t("line.localNote")}</Text>
      {run ? null : (
        <View style={styles.urlRow}>
          <EditingTextInput
            ref={urlInput}
            initialValue=""
            onChangeText={setUrl}
            placeholder={t("line.placeholder")}
            autoCapitalize="none"
            autoCorrect={false}
            style={styles.url}
            testID="clone-url"
            onSubmitEditing={submit}
          />
          <Button variant="default" onPress={submit} testID="clone-start" disabled={line.busy}>
            {t("line.start")}
          </Button>
          <HoldToTalk onText={applySpeech} />
        </View>
      )}
      {run ? (
        <View style={styles.stages} testID="clone-stages">
          {STAGES.map((stage, index) => (
            <Text
              key={stage}
              style={index === current ? styles.stageOn : styles.stage}
              testID={`clone-stage-${stage}`}
            >
              {t(`line.stages.${stage}`)}
            </Text>
          ))}
        </View>
      ) : null}
      {run?.pause ? <Text style={styles.pause}>{run.pause}</Text> : null}
      {run?.design ? (
        <View style={styles.change} testID="clone-design">
          <Text style={styles.changeTitle}>{run.design.title}</Text>
          <Text style={styles.note}>{run.design.reason}</Text>
        </View>
      ) : null}
      {run?.pages.map((page) => (
        <View key={page.name} style={styles.shot}>
          <Text style={styles.note}>{page.title}</Text>
          {page.screenshot ? <Shot uri={page.screenshot} label={page.title} /> : null}
        </View>
      ))}
      {actionKey ? (
        <View style={styles.checkpoint}>
          <EditingTextInput
            initialValue=""
            onChangeText={setRedirect}
            placeholder={t("line.redirect")}
            style={styles.url}
            testID="clone-redirect"
          />
          <Button variant="default" disabled={line.busy} testID="clone-continue" onPress={approve}>
            {actionLabel}
          </Button>
        </View>
      ) : null}
      {run && run.compares.length > 0 ? (
        <View style={styles.compare} testID="clone-compare">
          {run.compares.slice(0, 1).map((item) => (
            <View key={item.name} style={styles.compareRow}>
              <View>
                <Text style={styles.note}>{t("line.original")}</Text>
                {item.original ? <Shot uri={item.original} label={t("line.original")} /> : null}
              </View>
              <View>
                <Text style={styles.note}>{t("line.clone")}</Text>
                {item.clone ? <Shot uri={item.clone} label={t("line.clone")} /> : null}
              </View>
            </View>
          ))}
          {run.report ? <Text style={styles.note}>{run.report}</Text> : null}
        </View>
      ) : null}
      {run && run.team.length > 0 ? (
        <View style={styles.team} testID="clone-team">
          <Text style={styles.changeTitle}>{t("line.team")}</Text>
          {run.team.map((role) => (
            <PromptField key={role.id} role={role} onSave={savePrompt} />
          ))}
        </View>
      ) : null}
      {line.error ? <Text style={styles.error}>{line.error}</Text> : null}
      <IntakeSources onAcceptGoal={onAcceptGoal} />
      <Pressable onPress={onToggleOther} testID="clone-other-work" accessibilityRole="button">
        <Text style={styles.other}>{otherWork ? t("line.hideOther") : t("line.other")}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: {
    width: "100%",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[6],
    paddingVertical: theme.spacing[4],
  },
  kicker: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  title: {
    fontFamily: theme.fontFamily.display,
    fontSize: theme.fontSize["2xl"],
    color: theme.colors.foreground,
  },
  note: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  urlRow: {
    gap: theme.spacing[2],
  },
  url: {
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    paddingVertical: theme.spacing[2],
  },
  stages: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[3],
  },
  stage: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  stageOn: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  pause: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  change: {
    gap: theme.spacing[1],
  },
  changeTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
  },
  shot: {
    gap: theme.spacing[1],
  },
  checkpoint: {
    gap: theme.spacing[2],
  },
  compare: {
    gap: theme.spacing[2],
  },
  compareRow: {
    flexDirection: "row",
    gap: theme.spacing[3],
  },
  team: {
    gap: theme.spacing[2],
  },
  prompt: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    minHeight: 72,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  error: {
    color: theme.colors.sendbackText,
    fontSize: theme.fontSize.sm,
  },
  other: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingVertical: theme.spacing[3],
  },
}));
