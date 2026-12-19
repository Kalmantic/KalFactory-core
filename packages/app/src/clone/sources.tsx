import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui/button";
import { EditingTextInput } from "@/components/ui/text-input";
import { getDesktopHost } from "@/desktop/host";

interface SourceHealth {
  id: string;
  label: string;
  state: string;
  detail: string;
}

interface QueueItem {
  id: string;
  title: string;
  triage: string;
  goal: string | null;
}

function invoke() {
  const call = getDesktopHost()?.invoke;
  return typeof call === "function" ? call : null;
}

function readHealth(value: unknown): SourceHealth[] {
  if (
    !value ||
    typeof value !== "object" ||
    !("sources" in value) ||
    !Array.isArray(value.sources)
  ) {
    return [];
  }
  return value.sources.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("id" in item) || typeof item.id !== "string") return [];
    if (!("label" in item) || typeof item.label !== "string") return [];
    if (!("detail" in item) || typeof item.detail !== "string") return [];
    const state = "state" in item && typeof item.state === "string" ? item.state : "empty";
    return [{ id: item.id, label: item.label, state, detail: item.detail }];
  });
}

function withoutItem(items: QueueItem[], id: string): QueueItem[] {
  return items.filter((entry) => entry.id !== id);
}

function readItems(value: unknown): QueueItem[] {
  if (!value || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items))
    return [];
  return value.items.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    if (!("id" in item) || typeof item.id !== "string") return [];
    if (!("title" in item) || typeof item.title !== "string") return [];
    if (!("triage" in item) || item.triage !== "new") return [];
    const goal = "goal" in item && typeof item.goal === "string" ? item.goal : null;
    return [{ id: item.id, title: item.title, triage: "new", goal }];
  });
}

function QueueRow({
  item,
  onAccept,
  onReject,
  acceptLabel,
  rejectLabel,
}: {
  item: QueueItem;
  onAccept: (item: QueueItem) => void;
  onReject: (item: QueueItem) => void;
  acceptLabel: string;
  rejectLabel: string;
}) {
  const accept = useCallback(() => {
    onAccept(item);
  }, [item, onAccept]);
  const reject = useCallback(() => {
    onReject(item);
  }, [item, onReject]);
  return (
    <View style={styles.item}>
      <Text style={styles.health}>{item.title}</Text>
      <Button variant="ghost" onPress={accept}>
        {acceptLabel}
      </Button>
      <Button variant="ghost" onPress={reject}>
        {rejectLabel}
      </Button>
    </View>
  );
}

export function IntakeSources({ onAcceptGoal }: { onAcceptGoal: (goal: string) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const [folder, setFolder] = useState("");
  const [logs, setLogs] = useState("");
  const [repo, setRepo] = useState("");
  const [team, setTeam] = useState("");
  const [token, setToken] = useState("");
  const [health, setHealth] = useState<SourceHealth[]>([]);
  const [items, setItems] = useState<QueueItem[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const call = invoke();

  useEffect(() => {
    if (!call) return;
    let live = true;
    void (async () => {
      const value = await call("intake_snapshot");
      if (!live) return;
      setHealth(readHealth(value));
      setItems(readItems(value));
      if (value && typeof value === "object" && "skipped" in value && value.skipped === true) {
        setOpen(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [call]);
  const toggle = useCallback(() => {
    setOpen((value) => !value);
  }, []);

  const save = useCallback(() => {
    if (!call) {
      setNote(t("line.desktopSources"));
      return;
    }
    const sources: Array<{
      id: string;
      adapter: "folder" | "logs" | "github" | "linear";
      label: string;
      path?: string;
      repo?: string;
      team?: string;
    }> = [];
    if (folder.trim())
      sources.push({ id: "folder", adapter: "folder", label: "Folder", path: folder.trim() });
    if (logs.trim())
      sources.push({ id: "logs", adapter: "logs", label: "Logs", path: logs.trim() });
    if (repo.trim())
      sources.push({ id: "github", adapter: "github", label: "GitHub", repo: repo.trim() });
    if (team.trim())
      sources.push({ id: "linear", adapter: "linear", label: "Linear", team: team.trim() });
    const tokens = token.trim() ? { linear: token.trim() } : {};
    void call("intake_save_sources", { sources, tokens }).then((value) => {
      setHealth(readHealth(value));
      setItems(readItems(value));
      setToken("");
      setOpen(false);
      return value;
    });
  }, [call, folder, logs, repo, t, team, token]);

  const skip = useCallback(() => {
    if (!call) {
      setOpen(false);
      setNote(t("line.desktopSources"));
      return;
    }
    void call("intake_skip").then((value) => {
      setHealth(readHealth(value));
      setOpen(false);
      return value;
    });
  }, [call, t]);

  const accept = useCallback(
    (item: QueueItem) => {
      if (!call) return;
      void call("intake_triage", { itemId: item.id, action: "accept" }).then((value) => {
        const goal =
          value && typeof value === "object" && "goal" in value && typeof value.goal === "string"
            ? value.goal
            : item.title;
        setItems((current) => withoutItem(current, item.id));
        onAcceptGoal(goal);
        return value;
      });
    },
    [call, onAcceptGoal],
  );

  const reject = useCallback(
    (item: QueueItem) => {
      if (!call) return;
      void call("intake_triage", { itemId: item.id, action: "reject" }).then((value) => {
        setItems((current) => withoutItem(current, item.id));
        return value;
      });
    },
    [call],
  );

  return (
    <View style={styles.box} testID="clone-sources">
      <Pressable onPress={toggle} accessibilityRole="button">
        <Text style={styles.title}>{t("line.sources")}</Text>
      </Pressable>
      {open ? (
        <View style={styles.form}>
          <Text style={styles.later}>{t("line.later")}</Text>
          <EditingTextInput
            initialValue=""
            onChangeText={setFolder}
            placeholder={t("line.folder")}
            style={styles.input}
            testID="clone-source-folder"
          />
          <EditingTextInput
            initialValue=""
            onChangeText={setLogs}
            placeholder={t("line.logs")}
            style={styles.input}
          />
          <EditingTextInput
            initialValue=""
            onChangeText={setRepo}
            placeholder={t("line.github")}
            style={styles.input}
            autoCapitalize="none"
          />
          <EditingTextInput
            initialValue=""
            onChangeText={setTeam}
            placeholder={t("line.linearTeam")}
            style={styles.input}
            autoCapitalize="none"
          />
          <EditingTextInput
            initialValue=""
            onChangeText={setToken}
            placeholder={t("line.linearToken")}
            style={styles.input}
            secureTextEntry
            autoCapitalize="none"
          />
          <View style={styles.actions}>
            <Button variant="ghost" onPress={skip} testID="clone-sources-skip">
              {t("line.skip")}
            </Button>
            <Button variant="secondary" onPress={save} testID="clone-sources-save">
              {t("line.save")}
            </Button>
          </View>
        </View>
      ) : null}
      {health.map((source) => (
        <Text key={source.id} style={styles.health}>{`${source.label}: ${source.detail}`}</Text>
      ))}
      {items.map((item) => (
        <QueueRow
          key={item.id}
          item={item}
          onAccept={accept}
          onReject={reject}
          acceptLabel={t("line.accept")}
          rejectLabel={t("line.reject")}
        />
      ))}
      {note ? <Text style={styles.later}>{note}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  box: {
    gap: theme.spacing[2],
    paddingTop: theme.spacing[4],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  title: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  later: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  form: {
    gap: theme.spacing[2],
  },
  input: {
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    paddingVertical: theme.spacing[2],
  },
  actions: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  health: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));
