import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ExternalLink, Search } from "lucide-react-native";
import { Button } from "@/components/ui/button";
import { getProviderIcon } from "@/components/provider-icons";
import { isWeb } from "@/constants/platform";
import {
  useAcpProviderCatalog,
  type AcpProviderCatalogItem,
} from "@/hooks/use-acp-provider-catalog";
import {
  providerCatalogGroups,
  type ProviderCatalogPresentationEntry,
} from "@/data/provider-catalog-presentation";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import type { Theme } from "@/styles/theme";
import { openExternalUrl } from "@/utils/open-external-url";
import { EditingTextInput as TextInput } from "@/components/ui/text-input";

interface ProviderCatalogListProps {
  serverId: string;
  installingProviderId: string | null;
  onInstall: (entry: AcpProviderCatalogItem) => Promise<void> | void;
}

const SEARCH_ICON_SIZE = 16;
const PROVIDER_ICON_SIZE = 24;

const ThemedSearch = withUnistyles(Search);
const ThemedExternalLink = withUnistyles(ExternalLink);
const ThemedTextInput = withUnistyles(TextInput, (theme) => ({
  placeholderTextColor: theme.colors.foregroundMuted,
}));

const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

interface CatalogRowProps {
  item: ProviderCatalogPresentationEntry;
  installing: boolean;
  onInstall: (entry: AcpProviderCatalogItem) => void;
}

function CatalogRow({ item, installing, onInstall }: CatalogRowProps) {
  const { entry } = item;
  const { t } = useTranslation();
  const ProviderIcon = getProviderIcon(entry.id);
  const actionLabel = installing
    ? t("providerCatalog.actions.adding")
    : t("providerCatalog.actions.add");
  const handleInstall = useCallback(() => {
    if (item.kind === "acp") onInstall(item.entry);
  }, [item, onInstall]);

  const handleOpenInstallLink = useCallback(() => {
    void openExternalUrl(entry.installLink);
  }, [entry.installLink]);

  return (
    <View testID={`provider-catalog-row-${entry.id}`} style={styles.row}>
      <View style={styles.iconFrame}>
        <ProviderIcon size={PROVIDER_ICON_SIZE} color={styles.providerIcon.color} />
      </View>
      <View style={styles.textColumn}>
        <View style={styles.titleRow}>
          <Text style={styles.name} numberOfLines={1}>
            {entry.title}
          </Text>
          {item.kind === "acp" && (
            <Text style={styles.version} numberOfLines={1}>
              {item.entry.version}
            </Text>
          )}
        </View>
        <Text style={styles.description} numberOfLines={1}>
          {entry.description || entry.id}
        </Text>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={t(
            item.kind === "acp"
              ? "providerCatalog.actions.installInstructionsFor"
              : "providerCatalog.actions.learnMoreFor",
            {
              provider: entry.title,
            },
          )}
          onPress={handleOpenInstallLink}
          style={styles.installLink}
        >
          <Text style={styles.installLinkText} numberOfLines={1}>
            {t(
              item.kind === "acp"
                ? "providerCatalog.actions.installInstructions"
                : "providerCatalog.actions.learnMore",
            )}
          </Text>
          <ThemedExternalLink size={12} uniProps={foregroundMutedColorMapping} />
        </Pressable>
      </View>
      {item.kind === "acp" && (
        <Button
          size="sm"
          variant="default"
          disabled={installing}
          loading={installing}
          onPress={handleInstall}
          style={styles.actionButton}
          testID={`install-provider-${entry.id}`}
        >
          {actionLabel}
        </Button>
      )}
    </View>
  );
}

export function ProviderCatalogList({
  serverId,
  installingProviderId,
  onInstall,
}: ProviderCatalogListProps) {
  const { t } = useTranslation();
  const { entries: catalogEntries } = useAcpProviderCatalog();
  const { entries: providerEntries } = useProvidersSnapshot(serverId);
  const [search, setSearch] = useState("");

  const installedIds = useMemo(
    () => new Set(providerEntries?.map((entry) => entry.provider) ?? []),
    [providerEntries],
  );

  const groups = useMemo(
    () => providerCatalogGroups(catalogEntries, installedIds, search),
    [catalogEntries, installedIds, search],
  );

  return (
    <View>
      <View style={styles.searchField}>
        <View style={styles.searchIcon}>
          <ThemedSearch size={SEARCH_ICON_SIZE} uniProps={foregroundMutedColorMapping} />
        </View>
        <ThemedTextInput
          testID="provider-catalog-search"
          initialValue={search}
          onChangeText={setSearch}
          accessibilityLabel={t("providerCatalog.search")}
          placeholder={t("providerCatalog.search")}
          // @ts-expect-error - outlineStyle is web-only
          style={[styles.searchInput, isWeb && { outlineStyle: "none" }]}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </View>

      {groups.length === 0 ? (
        <View style={styles.stateBox}>
          <Text style={styles.stateText}>{t("providerCatalog.noProviders")}</Text>
        </View>
      ) : (
        <View>
          {groups.map((group) => (
            <View key={group.id}>
              <Text accessibilityRole="header" style={styles.groupHeading}>
                {t(`providerCatalog.groups.${group.id}`)}
              </Text>
              <View style={styles.list}>
                {group.entries.map((item) => (
                  <CatalogRow
                    key={item.entry.id}
                    item={item}
                    installing={installingProviderId === item.entry.id}
                    onInstall={onInstall}
                  />
                ))}
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  groupHeading: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    paddingVertical: theme.spacing[3],
  },
  searchField: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.none,
    borderWidth: 0,
    paddingHorizontal: theme.spacing[3],
    marginBottom: theme.spacing[3],
  },
  searchIcon: {
    width: 18,
    alignItems: "center",
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: theme.spacing[3],
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
  },
  list: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.none,
    borderWidth: 0,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  iconFrame: {
    width: 36,
    height: 36,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  providerIcon: {
    color: theme.colors.foreground,
  },
  textColumn: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  name: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    flexShrink: 1,
  },
  version: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    flexShrink: 0,
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  installLink: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    maxWidth: "100%",
  },
  installLinkText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actionButton: {
    width: 92,
    flexShrink: 0,
  },
  stateBox: {
    minHeight: 96,
    borderRadius: theme.borderRadius.none,
    borderWidth: 0,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
  },
  stateText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));
