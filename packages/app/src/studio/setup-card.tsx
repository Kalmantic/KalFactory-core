import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { SitePane } from "@/clone/site-pane";

export interface FoundAgent {
  id: string;
  name: string;
  detail: string;
  ready: boolean;
}

export function SetupCard({
  sentence,
  agents,
  signInUrl,
  installError,
  onChoose,
  onOpenModel,
}: {
  sentence: string;
  agents: FoundAgent[];
  signInUrl: string | null;
  installError: string | null;
  onChoose: (id: string) => void;
  onOpenModel: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((value) => !value), []);

  if (signInUrl) {
    return (
      <View style={styles.split} testID="studio-signin">
        <View style={styles.card}>
          <Text style={styles.title}>{t("studio.signInTitle")}</Text>
          <Text style={styles.body}>{t("studio.signInHelp")}</Text>
        </View>
        <SitePane
          url={signInUrl}
          label={t("studio.signInTitle")}
          backLabel={t("studio.back")}
          reloadLabel={t("studio.reload")}
          chromeLabel={t("studio.openChrome")}
          popLabel={t("studio.popOut")}
          failedLabel={t("studio.browserFailed")}
          onChrome={onOpenModel}
        />
      </View>
    );
  }

  return (
    <View style={styles.card} testID="studio-setup">
      {installError ? <Text style={styles.body}>{installError}</Text> : null}
      {installError ? (
        <Button variant="default" onPress={onOpenModel} testID="studio-open-model">
          {t("studio.useOpenModel")}
        </Button>
      ) : null}
      <Text style={styles.body} testID="studio-default-line">
        {sentence.replace(/ Change$/, "")}
      </Text>
      <View style={styles.actions}>
        <Button variant="secondary" size="sm" onPress={toggle} testID="studio-change-default">
          {t("studio.changeDefault")}
        </Button>
      </View>
      {open
        ? agents.map((agent) => <AgentChoice key={agent.id} agent={agent} onChoose={onChoose} />)
        : null}
    </View>
  );
}

function AgentChoice({ agent, onChoose }: { agent: FoundAgent; onChoose: (id: string) => void }) {
  const press = useCallback(() => onChoose(agent.id), [agent.id, onChoose]);
  return (
    <Button variant="secondary" size="sm" onPress={press} testID={`studio-agent-${agent.id}`}>
      {`${agent.name} · ${agent.detail}`}
    </Button>
  );
}

const styles = StyleSheet.create((theme) => ({
  split: { flexDirection: "row", gap: theme.spacing[4], minHeight: 480 },
  card: { width: "100%", maxWidth: 400, gap: theme.spacing[2] },
  actions: { alignItems: "flex-start" },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.xl,
    fontFamily: theme.fontFamily.display,
  },
  body: { color: theme.colors.foreground, fontSize: theme.fontSize.base },
}));
