import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronDown } from "lucide-react-native";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MenuHint, MenuTextField } from "@/components/ui/menu";
import { ICON_SIZE, type Theme } from "@/styles/theme";

const ThemedChevronDown = withUnistyles(ChevronDown);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const searchFocusMarker = { menuInitialFocus: "true" };

function providerLabel(provider: string): string {
  const match = /^factory-goose\/([^/]+)\/(.+)$/.exec(provider);
  if (!match) return provider;
  const backend = match[1] === "zai_coding_plan" ? "Z.ai Coding Plan" : match[1];
  return `Goose · ${match[2]} (${backend})`;
}

function dropdownTriggerStyle({ pressed }: PressableStateCallbackType) {
  return [styles.trigger, pressed ? styles.triggerPressed : null];
}

/** A host-local model selector; changing the search never changes the saved choice. */
export function FactoryProviderMenu({
  label,
  value,
  providers,
  autoLabel,
  onChange,
  width = 260,
}: {
  label: string;
  value: string | null;
  providers: readonly string[];
  autoLabel: string;
  onChange: (value: string | null) => void;
  width?: number;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return normalized
      ? providers.filter(
          (provider) =>
            provider.toLowerCase().includes(normalized) ||
            providerLabel(provider).toLowerCase().includes(normalized),
        )
      : providers;
  }, [providers, query]);
  const handleOpenChange = useCallback((open: boolean) => {
    if (open) setQuery("");
  }, []);
  const chooseAuto = useCallback(() => onChange(null), [onChange]);
  return (
    <DropdownMenu onOpenChange={handleOpenChange} compactMode="sheet" dismissKeyboardOnOpen={false}>
      <DropdownMenuTrigger style={dropdownTriggerStyle} accessibilityLabel={label}>
        <Text style={styles.triggerText} numberOfLines={1}>
          {value ? providerLabel(value) : autoLabel}
        </Text>
        <ThemedChevronDown size={ICON_SIZE.sm} uniProps={mutedColorMapping} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="bottom"
        align="end"
        width={width}
        maxHeight={420}
        scrollable
        sheetTitle={label}
      >
        <View dataSet={searchFocusMarker}>
          <MenuTextField
            placeholder={t("modelSelector.searchAllPlaceholder")}
            onChangeText={setQuery}
            autoFocus
          />
        </View>
        <DropdownMenuItem selected={value === null} onSelect={chooseAuto}>
          {autoLabel}
        </DropdownMenuItem>
        {matches.length === 0 ? <MenuHint>{t("modelSelector.noMatches")}</MenuHint> : null}
        {matches.map((provider) => (
          <ProviderChoice
            key={provider}
            provider={provider}
            selected={value === provider}
            onChange={onChange}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProviderChoice({
  provider,
  selected,
  onChange,
}: {
  provider: string;
  selected: boolean;
  onChange: (value: string | null) => void;
}) {
  const choose = useCallback(() => onChange(provider), [onChange, provider]);
  return (
    <DropdownMenuItem selected={selected} onSelect={choose}>
      {providerLabel(provider)}
    </DropdownMenuItem>
  );
}

const styles = StyleSheet.create((theme) => ({
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    maxWidth: 220,
  },
  triggerPressed: { opacity: 0.7 },
  triggerText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    maxWidth: 180,
  },
}));
