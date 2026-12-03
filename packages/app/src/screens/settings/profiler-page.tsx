import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getIsElectron } from "@/constants/platform";
import { pickDirectory } from "@/desktop/pick-directory";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { SettingsSection } from "@/screens/settings/settings-section";
import { ProfilerReportFrame } from "@/screens/settings/profiler-report-frame";
import {
  PROFILER_PLUGIN_ID,
  PROFILER_REPORT_METHOD,
  parseProfilerReport,
  profilerRepoOptions,
  profilerReportInput,
  type ProfilerRepoOption,
  type ProfilerReport,
} from "@/screens/settings/profiler-report";
import { useWorkspaceStructure } from "@/stores/session-store-hooks";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE } from "@/styles/theme";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function RepoMenuItem({
  repo,
  selected,
  onSelect,
}: {
  repo: ProfilerRepoOption;
  selected: boolean;
  onSelect: (path: string) => void;
}) {
  const handleSelect = useCallback(() => onSelect(repo.path), [onSelect, repo.path]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect}>
      {repo.name}
    </DropdownMenuItem>
  );
}

function ProfilerScopeControls({
  scope,
  cwd,
  repos,
  onScope,
  onCwd,
}: {
  scope: "all" | "repo";
  cwd: string | null;
  repos: ProfilerRepoOption[];
  onScope: (scope: "all" | "repo") => void;
  onCwd: (path: string) => void;
}) {
  const { t } = useTranslation();
  const selectAll = useCallback(() => onScope("all"), [onScope]);
  const selectRepo = useCallback(() => onScope("repo"), [onScope]);
  const chooseFolder = useCallback(async () => {
    const path = await pickDirectory();
    if (path) onCwd(path);
  }, [onCwd]);
  const selected = repos.find((repo) => repo.path === cwd) ?? null;
  const label = selected?.name ?? cwd?.split("/").pop() ?? t("settings.profiler.chooseRepo");
  return (
    <View style={styles.scopeBlock}>
      <View style={styles.scopeRow}>
        <Button
          variant={scope === "all" ? "default" : "outline"}
          size="sm"
          onPress={selectAll}
          testID="settings-profiler-scope-all"
        >
          {t("settings.profiler.scopeAll")}
        </Button>
        <Button
          variant={scope === "repo" ? "default" : "outline"}
          size="sm"
          onPress={selectRepo}
          testID="settings-profiler-scope-repo"
        >
          {t("settings.profiler.scopeRepo")}
        </Button>
      </View>
      {scope === "repo" ? (
        <View style={styles.scopeRow}>
          <DropdownMenu>
            <DropdownMenuTrigger testID="settings-profiler-repo">
              <Text style={settingsStyles.rowTitle}>{label}</Text>
              <ChevronDown size={ICON_SIZE.sm} />
            </DropdownMenuTrigger>
            <DropdownMenuContent side="bottom" align="start" width={280}>
              {repos.map((repo) => (
                <RepoMenuItem
                  key={repo.path}
                  repo={repo}
                  selected={repo.path === cwd}
                  onSelect={onCwd}
                />
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {getIsElectron() ? (
            <Button variant="outline" size="sm" onPress={chooseFolder}>
              {t("settings.profiler.chooseFolder")}
            </Button>
          ) : null}
        </View>
      ) : null}
      {scope === "repo" && !cwd ? (
        <Text style={settingsStyles.rowHint}>
          {repos.length === 0
            ? t("settings.profiler.noRepos")
            : t("settings.profiler.repoRequired")}
        </Text>
      ) : null}
    </View>
  );
}

export function HostProfilerPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const serverIds = useMemo(() => [serverId], [serverId]);
  const structure = useWorkspaceStructure(serverIds);
  const repos = useMemo(() => profilerRepoOptions(structure.projects), [structure.projects]);
  const [scope, setScope] = useState<"all" | "repo">("all");
  const [cwd, setCwd] = useState<string | null>(null);
  const repoReady = scope === "all" || Boolean(cwd?.trim());
  const report = useMutation({
    mutationFn: async (): Promise<ProfilerReport> => {
      if (!client) throw new Error(t("settings.profiler.offline"));
      return parseProfilerReport(
        await client.invokePluginRpc(
          PROFILER_PLUGIN_ID,
          PROFILER_REPORT_METHOD,
          profilerReportInput(scope === "repo" ? cwd : null),
        ),
      );
    },
  });
  const run = useCallback(() => {
    report.mutate();
  }, [report]);
  const data = report.data;

  return (
    <SettingsSection title={t("settings.profiler.section")} testID="settings-profiler">
      <View style={settingsStyles.card}>
        <View style={styles.intro}>
          <Text style={settingsStyles.rowHint}>{t("settings.profiler.hint")}</Text>
          <Text style={settingsStyles.rowHint}>{t("settings.profiler.window")}</Text>
          <ProfilerScopeControls
            scope={scope}
            cwd={cwd}
            repos={repos}
            onScope={setScope}
            onCwd={setCwd}
          />
          <Button
            variant="outline"
            size="sm"
            onPress={run}
            disabled={report.isPending || !client || !repoReady}
            testID="settings-profiler-run"
          >
            {report.isPending ? t("settings.profiler.running") : t("settings.profiler.run")}
          </Button>
        </View>
        {report.isError ? (
          <Text style={styles.error} testID="settings-profiler-error">
            {errorText(report.error)}
          </Text>
        ) : null}
        {data?.html ? <ProfilerReportFrame html={data.html} /> : null}
        {data && !data.html ? (
          // COMPAT(profiler-html): added in 1.2.19, remove after 2026-12-23
          <View testID="settings-profiler-report">
            <Text style={styles.summary}>
              {t("settings.profiler.sessions", { count: data.sessions })}
            </Text>
            {data.goal ? <Text style={styles.goal}>{data.goal}</Text> : null}
            {data.findings.length === 0 ? (
              <Text style={styles.empty}>{t("settings.profiler.empty")}</Text>
            ) : (
              data.findings.map((finding, index) => (
                <View
                  key={finding.ruleId}
                  style={[styles.finding, index > 0 ? settingsStyles.rowBorder : null]}
                >
                  <Text style={settingsStyles.rowTitle}>{finding.title}</Text>
                  <Text style={settingsStyles.rowHint}>
                    {finding.lens} · {finding.severity} · {finding.costLabel}
                  </Text>
                  <Text style={styles.recommendation}>{finding.recommendation}</Text>
                  {finding.disclaimer ? (
                    <Text style={settingsStyles.rowHint}>{finding.disclaimer}</Text>
                  ) : null}
                </View>
              ))
            )}
            {data.warnings.map((warning) => (
              <Text key={warning} style={settingsStyles.rowHint}>
                {warning}
              </Text>
            ))}
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  intro: {
    gap: theme.spacing[2],
    padding: theme.spacing[4],
  },
  scopeBlock: {
    gap: theme.spacing[2],
  },
  scopeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    alignItems: "center",
  },
  error: {
    color: theme.colors.sendbackText,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  summary: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[2],
  },
  goal: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[3],
  },
  empty: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  finding: {
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  recommendation: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
}));
