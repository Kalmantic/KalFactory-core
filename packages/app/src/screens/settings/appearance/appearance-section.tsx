import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ChevronDown, Monitor, Moon, Sun } from "lucide-react-native";
import {
  SYNTAX_THEME_OPTIONS,
  type SyntaxThemeId,
  type SyntaxThemeOption,
} from "@openkals/highlight";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Alert } from "@/components/ui/alert";
import { AppearanceStyleBoundary } from "@/components/appearance-style-boundary";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "@/screens/settings/settings-section";
import { EditingTextInput as TextInput } from "@/components/ui/text-input";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { sanitizeFontFamily, useAppSettings, type AppSettings } from "@/hooks/use-settings";
import {
  DEFAULT_MONO_FONT_STACK,
  DEFAULT_THEME_FAMILY,
  DEFAULT_UI_FONT_STACK,
  ICON_SIZE,
  THEME_OPTIONS,
  THEME_SWATCHES,
  type Theme,
} from "@/styles/theme";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import { settingsStyles } from "@/styles/settings";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { AppearancePreview } from "./appearance-preview";
import {
  createFontSizeDrafts,
  type FontSizeField,
  type FontSizeSaveAttempt,
} from "./font-size-drafts";

// ---------------------------------------------------------------------------
// Theme-reactive leaf icons (withUnistyles + uniProps color mapping — no
// useUnistyles). Icon sizes read the static ICON_SIZE token; the appearance
// feature does not scale icons.
// ---------------------------------------------------------------------------

const ThemedSun = withUnistyles(Sun);
const ThemedMoon = withUnistyles(Moon);
const ThemedMonitor = withUnistyles(Monitor);
const ThemedChevronDown = withUnistyles(ChevronDown);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const DEFAULT_FAMILY_THEME_OPTIONS = THEME_OPTIONS.filter(
  (option) => "family" in option && option.family === DEFAULT_THEME_FAMILY.name,
);
const ALTERNATE_THEME_OPTIONS = THEME_OPTIONS.filter((option) => !("family" in option));

function getThemeLabel(t: TFunction, value: AppSettings["theme"]): string {
  return t(`settings.appearance.theme.options.${value}`);
}

// Platform default stacks can be the bare native tokens ("normal"/"monospace");
// those read as a bug, so show a human label in the placeholder instead.
const BARE_DEFAULT_STACKS: ReadonlySet<string> = new Set(["normal", "monospace"]);

function resolveDefaultStackPlaceholder(t: TFunction, stack: string): string {
  return BARE_DEFAULT_STACKS.has(stack) ? t("settings.appearance.fonts.systemDefault") : stack;
}

// Local size string (digits only) -> preview override number. Empty/invalid
// yields undefined so the preview falls back to the committed theme value.
function sizeDraftToOverride(value: string): number | undefined {
  if (value.length === 0) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function dropdownTriggerStyle({ pressed }: PressableStateCallbackType) {
  return [styles.trigger, pressed ? styles.triggerPressed : null];
}

// ---------------------------------------------------------------------------
// Theme picker
// ---------------------------------------------------------------------------

interface ThemeLeadingProps {
  themeValue: AppSettings["theme"];
}

function ThemeLeading({ themeValue }: ThemeLeadingProps) {
  switch (themeValue) {
    case "light":
      return <ThemedSun size={ICON_SIZE.md} uniProps={mutedColorMapping} />;
    case "dark":
      return <ThemedMoon size={ICON_SIZE.md} uniProps={mutedColorMapping} />;
    case "auto":
      return <ThemedMonitor size={ICON_SIZE.md} uniProps={mutedColorMapping} />;
    default:
      return <ThemeSwatch color={THEME_SWATCHES[themeValue]} />;
  }
}

interface ThemeSwatchProps {
  color: string;
}

function ThemeSwatch({ color }: ThemeSwatchProps) {
  const swatchStyle = useMemo(() => [styles.swatch, { backgroundColor: color }], [color]);
  return <View style={swatchStyle} />;
}

interface ThemeMenuItemProps {
  themeValue: AppSettings["theme"];
  selected: boolean;
  onChange: (theme: AppSettings["theme"]) => void;
}

function ThemeMenuItem({ themeValue, selected, onChange }: ThemeMenuItemProps) {
  const { t } = useTranslation();
  const handleSelect = useCallback(() => {
    onChange(themeValue);
  }, [onChange, themeValue]);
  const leading = useMemo(() => <ThemeLeading themeValue={themeValue} />, [themeValue]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect} leading={leading}>
      {getThemeLabel(t, themeValue)}
    </DropdownMenuItem>
  );
}

interface ThemeRowProps {
  value: AppSettings["theme"];
  onChange: (theme: AppSettings["theme"]) => void;
  disabled?: boolean;
  baseSize: number;
}

function ThemeRow({ value, onChange, disabled = false, baseSize }: ThemeRowProps) {
  const { t } = useTranslation();
  const selectedLabel = getThemeLabel(t, value);
  return (
    <View style={settingsStyles.row}>
      <View style={settingsStyles.rowContent}>
        <Text style={[settingsStyles.rowTitle, inlineUnistylesStyle({ fontSize: baseSize })]}>
          {t("settings.appearance.theme.title")}
        </Text>
      </View>
      <DropdownMenu>
        <DropdownMenuTrigger
          style={dropdownTriggerStyle}
          disabled={disabled}
          accessibilityLabel={t("settings.appearance.theme.accessibilityLabel", {
            value: selectedLabel,
          })}
        >
          <ThemeLeading themeValue={value} />
          <Text style={[styles.triggerText, inlineUnistylesStyle({ fontSize: baseSize })]}>
            {selectedLabel}
          </Text>
          <ThemedChevronDown size={ICON_SIZE.sm} uniProps={mutedColorMapping} />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="end" width={200} testID="appearance-theme-menu">
          <DropdownMenuGroup label={DEFAULT_THEME_FAMILY.name}>
            {DEFAULT_FAMILY_THEME_OPTIONS.map((option) => (
              <ThemeMenuItem
                key={option.name}
                themeValue={option.name}
                selected={value === option.name}
                onChange={onChange}
              />
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          {ALTERNATE_THEME_OPTIONS.map((option) => (
            <ThemeMenuItem
              key={option.name}
              themeValue={option.name}
              selected={value === option.name}
              onChange={onChange}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </View>
  );
}

interface AutoExpandReasoningRowProps {
  value: boolean;
  onChange: (value: boolean) => void;
  baseSize: number;
  smallSize: number;
}

function AutoExpandReasoningRow({
  value,
  onChange,
  baseSize,
  smallSize,
}: AutoExpandReasoningRowProps) {
  const { t } = useTranslation();
  return (
    <View style={settingsStyles.row}>
      <View style={settingsStyles.rowContent}>
        <Text style={[settingsStyles.rowTitle, inlineUnistylesStyle({ fontSize: baseSize })]}>
          {t("settings.appearance.autoExpandReasoning.label")}
        </Text>
        <Text style={[settingsStyles.rowHint, inlineUnistylesStyle({ fontSize: smallSize })]}>
          {t("settings.appearance.autoExpandReasoning.description")}
        </Text>
      </View>
      <Switch value={value} onValueChange={onChange} />
    </View>
  );
}

interface ChatOutlineRowProps {
  value: boolean;
  onChange: (value: boolean) => void;
  baseSize: number;
  smallSize: number;
}

function ChatOutlineRow({ value, onChange, baseSize, smallSize }: ChatOutlineRowProps) {
  const { t } = useTranslation();
  return (
    <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
      <View style={settingsStyles.rowContent}>
        <Text style={[settingsStyles.rowTitle, inlineUnistylesStyle({ fontSize: baseSize })]}>
          {t("settings.appearance.chatOutline.title")}
        </Text>
        <Text style={[settingsStyles.rowHint, inlineUnistylesStyle({ fontSize: smallSize })]}>
          {t("settings.appearance.chatOutline.description")}
        </Text>
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        accessibilityLabel={t("settings.appearance.chatOutline.title")}
      />
    </View>
  );
}

const TOOL_CALL_DETAIL_LEVELS: readonly AppSettings["toolCallDetailLevel"][] = [
  "detailed",
  "overview",
];

function getToolCallDetailLevelLabel(
  t: TFunction,
  value: AppSettings["toolCallDetailLevel"],
): string {
  return t(`settings.appearance.toolCallDetail.options.${value}`);
}

interface ToolCallDetailMenuItemProps {
  value: AppSettings["toolCallDetailLevel"];
  selected: boolean;
  onChange: (value: AppSettings["toolCallDetailLevel"]) => void;
}

function ToolCallDetailMenuItem({ value, selected, onChange }: ToolCallDetailMenuItemProps) {
  const { t } = useTranslation();
  const handleSelect = useCallback(() => onChange(value), [onChange, value]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect}>
      {getToolCallDetailLevelLabel(t, value)}
    </DropdownMenuItem>
  );
}

interface ToolCallDetailRowProps {
  value: AppSettings["toolCallDetailLevel"];
  onChange: (value: AppSettings["toolCallDetailLevel"]) => void;
  baseSize: number;
  smallSize: number;
}

function ToolCallDetailRow({ value, onChange, baseSize, smallSize }: ToolCallDetailRowProps) {
  const { t } = useTranslation();
  const selectedLabel = getToolCallDetailLevelLabel(t, value);
  return (
    <View style={[settingsStyles.row, settingsStyles.rowBorder]}>
      <View style={settingsStyles.rowContent}>
        <Text style={[settingsStyles.rowTitle, inlineUnistylesStyle({ fontSize: baseSize })]}>
          {t("settings.appearance.toolCallDetail.label")}
        </Text>
        <Text style={[settingsStyles.rowHint, inlineUnistylesStyle({ fontSize: smallSize })]}>
          {t("settings.appearance.toolCallDetail.description")}
        </Text>
      </View>
      <DropdownMenu>
        <DropdownMenuTrigger
          style={dropdownTriggerStyle}
          accessibilityLabel={t("settings.appearance.toolCallDetail.accessibilityLabel", {
            value: selectedLabel,
          })}
        >
          <Text style={[styles.triggerText, inlineUnistylesStyle({ fontSize: baseSize })]}>
            {selectedLabel}
          </Text>
          <ThemedChevronDown size={ICON_SIZE.sm} uniProps={mutedColorMapping} />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="end" width={200}>
          {TOOL_CALL_DETAIL_LEVELS.map((option) => (
            <ToolCallDetailMenuItem
              key={option}
              value={option}
              selected={value === option}
              onChange={onChange}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Fonts: family text fields + numeric size fields (commit on blur/submit/exit)
// ---------------------------------------------------------------------------

interface FontFamilyRowProps {
  title: string;
  hint: string;
  accessibilityLabel: string;
  placeholder: string;
  value: string;
  draft: string;
  compact: boolean;
  withBorder: boolean;
  onChangeDraft: (value: string) => void;
  onCommit: (value: string) => void;
  baseSize: number;
  smallSize: number;
}

function FontFamilyRow({
  title,
  hint,
  accessibilityLabel,
  placeholder,
  value,
  draft,
  compact,
  withBorder,
  onChangeDraft,
  onCommit,
  baseSize,
  smallSize,
}: FontFamilyRowProps) {
  const handleCommit = useCallback(() => {
    onCommit(draft);
  }, [draft, onCommit]);

  // Resync from the committed value when it changes elsewhere.
  useEffect(() => {
    onChangeDraft(value);
    // Only resync on external value changes, not on local keystrokes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return (
    <View
      style={[
        withBorder ? styles.rowWithBorder : settingsStyles.row,
        compact ? styles.fontFamilyRowCompact : null,
      ]}
    >
      <View
        style={[settingsStyles.rowContent, compact ? styles.fontFamilyRowContentCompact : null]}
      >
        <Text style={[settingsStyles.rowTitle, inlineUnistylesStyle({ fontSize: baseSize })]}>
          {title}
        </Text>
        <Text style={[settingsStyles.rowHint, inlineUnistylesStyle({ fontSize: smallSize })]}>
          {hint}
        </Text>
      </View>
      <TextInput
        initialValue={draft}
        onChangeText={onChangeDraft}
        onBlur={handleCommit}
        onSubmitEditing={handleCommit}
        placeholder={placeholder}
        placeholderTextColor={styles.placeholderColor.color}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={[
          styles.fontFamilyInput,
          compact ? styles.fontFamilyInputCompact : null,
          inlineUnistylesStyle({ fontSize: baseSize }),
        ]}
        accessibilityLabel={accessibilityLabel}
      />
    </View>
  );
}

interface FontSizeRowProps {
  inputRef: React.RefObject<EditingTextInputHandle | null>;
  title: string;
  accessibilityLabel: string;
  draft: string;
  saving: boolean;
  savingTestID: string;
  withBorder?: boolean;
  onChangeDraft: (value: string) => void;
  onCommit: () => string;
  baseSize: number;
  smallSize: number;
}

function FontSizeRow({
  inputRef,
  title,
  accessibilityLabel,
  draft,
  saving,
  savingTestID,
  withBorder = true,
  onChangeDraft,
  onCommit,
  baseSize,
  smallSize,
}: FontSizeRowProps) {
  const { t } = useTranslation();
  const handleCommit = useCallback(() => {
    inputRef.current?.replaceText(onCommit());
  }, [inputRef, onCommit]);

  return (
    <View style={withBorder ? styles.rowWithBorder : settingsStyles.row}>
      <View style={settingsStyles.rowContent}>
        <Text style={[settingsStyles.rowTitle, inlineUnistylesStyle({ fontSize: baseSize })]}>
          {title}
        </Text>
      </View>
      <View style={styles.sizeField}>
        <TextInput
          ref={inputRef}
          initialValue={draft}
          onChangeText={onChangeDraft}
          onBlur={handleCommit}
          onSubmitEditing={handleCommit}
          keyboardType="number-pad"
          inputMode="numeric"
          selectTextOnFocus
          style={[styles.sizeInput, inlineUnistylesStyle({ fontSize: baseSize })]}
          accessibilityLabel={accessibilityLabel}
        />
        <Text style={[styles.unit, inlineUnistylesStyle({ fontSize: baseSize })]}>px</Text>
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.sizeWriteStatus, inlineUnistylesStyle({ fontSize: smallSize })]}
          testID={savingTestID}
        >
          {saving ? t("settings.appearance.fonts.saving") : ""}
        </Text>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Syntax highlight theme picker (commits immediately)
// ---------------------------------------------------------------------------

function syntaxLabelForId(id: SyntaxThemeId): string {
  const option = SYNTAX_THEME_OPTIONS.find((entry) => entry.id === id);
  return option ? option.label : id;
}

interface SyntaxMenuItemProps {
  option: SyntaxThemeOption;
  selected: boolean;
  onChange: (id: SyntaxThemeId) => void;
}

function SyntaxMenuItem({ option, selected, onChange }: SyntaxMenuItemProps) {
  const handleSelect = useCallback(() => {
    onChange(option.id);
  }, [onChange, option.id]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect}>
      {option.label}
    </DropdownMenuItem>
  );
}

interface SyntaxRowProps {
  value: SyntaxThemeId;
  onChange: (id: SyntaxThemeId) => void;
  withBorder?: boolean;
  baseSize: number;
  smallSize: number;
}

function SyntaxRow({ value, onChange, withBorder = false, baseSize, smallSize }: SyntaxRowProps) {
  const { t } = useTranslation();
  const selectedLabel = syntaxLabelForId(value);
  return (
    <View style={withBorder ? styles.rowWithBorder : settingsStyles.row}>
      <View style={settingsStyles.rowContent}>
        <Text style={[settingsStyles.rowTitle, inlineUnistylesStyle({ fontSize: baseSize })]}>
          {t("settings.appearance.syntax.highlightTheme")}
        </Text>
        <Text style={[settingsStyles.rowHint, inlineUnistylesStyle({ fontSize: smallSize })]}>
          {t("settings.appearance.syntax.highlightThemeHint")}
        </Text>
      </View>
      <DropdownMenu>
        <DropdownMenuTrigger
          style={dropdownTriggerStyle}
          accessibilityLabel={t("settings.appearance.syntax.highlightThemeAccessibility", {
            value: selectedLabel,
          })}
        >
          <Text style={[styles.triggerText, inlineUnistylesStyle({ fontSize: baseSize })]}>
            {selectedLabel}
          </Text>
          <ThemedChevronDown size={ICON_SIZE.sm} uniProps={mutedColorMapping} />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="end" width={200}>
          {SYNTAX_THEME_OPTIONS.map((option) => (
            <SyntaxMenuItem
              key={option.id}
              option={option}
              selected={value === option.id}
              onChange={onChange}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

interface AppearanceSectionBaseProps {
  baseSize: number;
  smallSize: number;
}

function AppearanceSectionBase({ baseSize, smallSize }: AppearanceSectionBaseProps) {
  const { t } = useTranslation();
  const { settings, updateSettings, getCommittedSettings } = useAppSettings();
  const compact = useIsCompactFormFactor();
  const showInterfaceFontFamilyRow = !isNative;
  const uiFontPlaceholder = resolveDefaultStackPlaceholder(t, DEFAULT_UI_FONT_STACK);
  const monoFontPlaceholder = resolveDefaultStackPlaceholder(t, DEFAULT_MONO_FONT_STACK);

  const [uiFontDraft, setUiFontDraft] = useState(settings.uiFontFamily);
  const [monoFontDraft, setMonoFontDraft] = useState(settings.monoFontFamily);
  const [fontSizeDrafts] = useState(() => createFontSizeDrafts(settings));
  const [uiBaseSizeDraft, setUiBaseSizeDraft] = useState(
    () => fontSizeDrafts.getDrafts().uiBaseFontSize,
  );
  const [codeSizeDraft, setCodeSizeDraft] = useState(() => fontSizeDrafts.getDrafts().codeFontSize);
  const uiBaseSizeInputRef = useRef<EditingTextInputHandle>(null);
  const codeSizeInputRef = useRef<EditingTextInputHandle>(null);
  const mountedRef = useRef(true);
  const [uiBaseSizeFailure, setUiBaseSizeFailure] = useState<FontSizeSaveAttempt | null>(null);
  const [codeSizeFailure, setCodeSizeFailure] = useState<FontSizeSaveAttempt | null>(null);
  const [fontSizePendingIds, setFontSizePendingIds] = useState<
    Record<FontSizeField, number | null>
  >({
    uiBaseFontSize: null,
    codeFontSize: null,
  });
  const updateSettingsRef = useRef(updateSettings);
  updateSettingsRef.current = updateSettings;
  const themeWritePendingRef = useRef(false);
  const themeWriteIdRef = useRef(0);
  const [themeWritePending, setThemeWritePending] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const toggleTools = useCallback(() => setShowTools((open) => !open), []);
  const [themeWriteFailure, setThemeWriteFailure] = useState<{
    attempted: AppSettings["theme"];
    themeAtFailure: AppSettings["theme"];
  } | null>(null);
  useEffect(() => {
    setThemeWriteFailure((failure) =>
      failure && failure.themeAtFailure !== settings.theme ? null : failure,
    );
  }, [settings.theme]);

  // Resync numeric drafts when the committed value changes elsewhere.
  useEffect(() => {
    const previous = fontSizeDrafts.getDrafts();
    const drafts = fontSizeDrafts.reconcile({
      uiBaseFontSize: settings.uiBaseFontSize,
      codeFontSize: settings.codeFontSize,
    });
    setUiBaseSizeDraft(drafts.uiBaseFontSize);
    setCodeSizeDraft(drafts.codeFontSize);
    if (drafts.uiBaseFontSize !== previous.uiBaseFontSize) {
      uiBaseSizeInputRef.current?.replaceText(drafts.uiBaseFontSize);
    }
    if (drafts.codeFontSize !== previous.codeFontSize) {
      codeSizeInputRef.current?.replaceText(drafts.codeFontSize);
    }
    setUiBaseSizeFailure((failure) =>
      failure && !fontSizeDrafts.isFailureCurrent(failure) ? null : failure,
    );
    setCodeSizeFailure((failure) =>
      failure && !fontSizeDrafts.isFailureCurrent(failure) ? null : failure,
    );
  }, [fontSizeDrafts, settings.uiBaseFontSize, settings.codeFontSize]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const writeFontSizeAttempts = useCallback(
    async (updates: Partial<AppSettings>, attempts: FontSizeSaveAttempt[]) => {
      if (attempts.length === 0) return;
      try {
        await updateSettingsRef.current(updates);
        for (const attempt of attempts) fontSizeDrafts.succeed(attempt);
      } catch {
        for (const attempt of attempts) {
          const failure = fontSizeDrafts.fail(attempt);
          if (!failure || !mountedRef.current) continue;
          if (failure.field === "uiBaseFontSize") {
            setUiBaseSizeDraft(failure.saved);
            uiBaseSizeInputRef.current?.replaceText(failure.saved);
            setUiBaseSizeFailure(attempt);
          } else {
            setCodeSizeDraft(failure.saved);
            codeSizeInputRef.current?.replaceText(failure.saved);
            setCodeSizeFailure(attempt);
          }
        }
      } finally {
        if (mountedRef.current) {
          setFontSizePendingIds((current) => {
            const next = { ...current };
            for (const attempt of attempts) {
              if (next[attempt.field] === attempt.id) next[attempt.field] = null;
            }
            return next;
          });
        }
      }
    },
    [fontSizeDrafts],
  );

  const commitFontSizeDrafts = useCallback(
    (fields: readonly FontSizeField[], updateDisplay: boolean) => {
      const { updates, attempts, drafts } = fontSizeDrafts.begin(fields);
      if (updateDisplay) {
        setUiBaseSizeDraft(drafts.uiBaseFontSize);
        setCodeSizeDraft(drafts.codeFontSize);
        if (attempts.length > 0) {
          setFontSizePendingIds((current) => {
            const next = { ...current };
            for (const attempt of attempts) next[attempt.field] = attempt.id;
            return next;
          });
        }
      }
      void writeFontSizeAttempts(updates, attempts);
      return drafts;
    },
    [fontSizeDrafts, writeFontSizeAttempts],
  );

  useEffect(
    () => () => {
      commitFontSizeDrafts(["uiBaseFontSize", "codeFontSize"], false);
    },
    [commitFontSizeDrafts],
  );

  const handleThemeChange = useCallback(
    async (theme: AppSettings["theme"]) => {
      if (themeWritePendingRef.current) return;
      themeWritePendingRef.current = true;
      const writeId = ++themeWriteIdRef.current;
      setThemeWritePending(true);
      setThemeWriteFailure(null);
      try {
        await updateSettings({ theme });
      } catch {
        if (themeWriteIdRef.current === writeId) {
          setThemeWriteFailure({ attempted: theme, themeAtFailure: getCommittedSettings().theme });
        }
      } finally {
        if (themeWriteIdRef.current === writeId) {
          themeWritePendingRef.current = false;
          setThemeWritePending(false);
        }
      }
    },
    [getCommittedSettings, updateSettings],
  );

  const dismissThemeWriteFailure = useCallback(() => {
    setThemeWriteFailure(null);
  }, []);

  const handleSyntaxThemeChange = useCallback(
    (syntaxTheme: SyntaxThemeId) => {
      void updateSettings({ syntaxTheme });
    },
    [updateSettings],
  );

  const handleAutoExpandReasoningChange = useCallback(
    (autoExpandReasoning: boolean) => {
      void updateSettings({ autoExpandReasoning });
    },
    [updateSettings],
  );

  const handleToolCallDetailLevelChange = useCallback(
    (toolCallDetailLevel: AppSettings["toolCallDetailLevel"]) => {
      void updateSettings({ toolCallDetailLevel });
    },
    [updateSettings],
  );

  const handleChatOutlineChange = useCallback(
    (chatOutlineEnabled: boolean) => {
      void updateSettings({ chatOutlineEnabled });
    },
    [updateSettings],
  );

  const commitUiFontFamily = useCallback(
    (value: string) => {
      const sanitized = sanitizeFontFamily(value);
      if (sanitized === null) {
        setUiFontDraft(settings.uiFontFamily);
        return;
      }
      setUiFontDraft(sanitized);
      if (sanitized !== settings.uiFontFamily) {
        void updateSettings({ uiFontFamily: sanitized });
      }
    },
    [settings.uiFontFamily, updateSettings],
  );

  const commitMonoFontFamily = useCallback(
    (value: string) => {
      const sanitized = sanitizeFontFamily(value);
      if (sanitized === null) {
        setMonoFontDraft(settings.monoFontFamily);
        return;
      }
      setMonoFontDraft(sanitized);
      if (sanitized !== settings.monoFontFamily) {
        void updateSettings({ monoFontFamily: sanitized });
      }
    },
    [settings.monoFontFamily, updateSettings],
  );

  const handleUiBaseSizeChange = useCallback(
    (value: string) => {
      const previous = fontSizeDrafts.getDrafts().uiBaseFontSize;
      const next = fontSizeDrafts.edit("uiBaseFontSize", value);
      setUiBaseSizeDraft(next);
      if (next !== previous) {
        setUiBaseSizeFailure(null);
        setFontSizePendingIds((current) => ({ ...current, uiBaseFontSize: null }));
      }
    },
    [fontSizeDrafts],
  );

  const handleCodeSizeChange = useCallback(
    (value: string) => {
      const previous = fontSizeDrafts.getDrafts().codeFontSize;
      const next = fontSizeDrafts.edit("codeFontSize", value);
      setCodeSizeDraft(next);
      if (next !== previous) {
        setCodeSizeFailure(null);
        setFontSizePendingIds((current) => ({ ...current, codeFontSize: null }));
      }
    },
    [fontSizeDrafts],
  );

  const commitUiBaseSize = useCallback(() => {
    return commitFontSizeDrafts(["uiBaseFontSize"], true).uiBaseFontSize;
  }, [commitFontSizeDrafts]);

  const commitCodeSize = useCallback(() => {
    return commitFontSizeDrafts(["codeFontSize"], true).codeFontSize;
  }, [commitFontSizeDrafts]);

  const retryFontSize = useCallback(
    (attempt: FontSizeSaveAttempt) => {
      const { updates, attempts, drafts } = fontSizeDrafts.retry(attempt);
      if (attempts.length === 0) return;
      setFontSizePendingIds((current) => ({ ...current, [attempt.field]: attempts[0].id }));
      if (attempt.field === "uiBaseFontSize") {
        setUiBaseSizeFailure(null);
        setUiBaseSizeDraft(drafts.uiBaseFontSize);
        uiBaseSizeInputRef.current?.replaceText(drafts.uiBaseFontSize);
      } else {
        setCodeSizeFailure(null);
        setCodeSizeDraft(drafts.codeFontSize);
        codeSizeInputRef.current?.replaceText(drafts.codeFontSize);
      }
      void writeFontSizeAttempts(updates, attempts);
    },
    [fontSizeDrafts, writeFontSizeAttempts],
  );

  const dismissFontSizeFailure = useCallback(
    (attempt: FontSizeSaveAttempt) => {
      fontSizeDrafts.dismiss(attempt);
      if (attempt.field === "uiBaseFontSize") setUiBaseSizeFailure(null);
      else setCodeSizeFailure(null);
    },
    [fontSizeDrafts],
  );

  const retryUiBaseSize = useCallback(() => {
    if (uiBaseSizeFailure) retryFontSize(uiBaseSizeFailure);
  }, [retryFontSize, uiBaseSizeFailure]);
  const dismissUiBaseSizeFailure = useCallback(() => {
    if (uiBaseSizeFailure) dismissFontSizeFailure(uiBaseSizeFailure);
  }, [dismissFontSizeFailure, uiBaseSizeFailure]);
  const retryCodeSize = useCallback(() => {
    if (codeSizeFailure) retryFontSize(codeSizeFailure);
  }, [retryFontSize, codeSizeFailure]);
  const dismissCodeSizeFailure = useCallback(() => {
    if (codeSizeFailure) dismissFontSizeFailure(codeSizeFailure);
  }, [dismissFontSizeFailure, codeSizeFailure]);

  // Live-while-typing: the in-progress drafts drive the preview without
  // committing to the global theme. Empty/invalid fields fall back to the
  // theme value inside the preview.
  const previewOverrides = useMemo(
    () => ({
      monoFontFamily: monoFontDraft,
      codeFontSize: sizeDraftToOverride(codeSizeDraft),
    }),
    [codeSizeDraft, monoFontDraft],
  );

  return (
    <View>
      <SettingsSection
        title={t("settings.appearance.theme.title")}
        titleTextStyle={inlineUnistylesStyle({ fontSize: smallSize })}
      >
        <View style={settingsStyles.card}>
          <ThemeRow
            value={settings.theme}
            onChange={handleThemeChange}
            disabled={themeWritePending}
            baseSize={baseSize}
          />
        </View>
        {themeWritePending ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.themeWriteStatus, inlineUnistylesStyle({ fontSize: smallSize })]}
          >
            {t("settings.appearance.theme.saving")}
          </Text>
        ) : null}
        {themeWriteFailure ? (
          <Alert
            variant="error"
            description={t("settings.appearance.theme.saveFailed", {
              theme: getThemeLabel(t, themeWriteFailure.attempted),
            })}
            testID="appearance-theme-save-error"
          >
            <Button variant="outline" size="sm" onPress={dismissThemeWriteFailure}>
              {t("common.actions.dismiss")}
            </Button>
          </Alert>
        ) : null}
      </SettingsSection>
      <Button variant="secondary" onPress={toggleTools} testID="appearance-advanced">
        {t("settings.groups.advanced")}
      </Button>
      {showTools ? (
        <>
          <SettingsSection
            title={t("settings.appearance.chat.title")}
            titleTextStyle={inlineUnistylesStyle({ fontSize: smallSize })}
          >
            <View style={settingsStyles.card}>
              <AutoExpandReasoningRow
                value={settings.autoExpandReasoning}
                onChange={handleAutoExpandReasoningChange}
                baseSize={baseSize}
                smallSize={smallSize}
              />
              <ToolCallDetailRow
                value={settings.toolCallDetailLevel}
                onChange={handleToolCallDetailLevelChange}
                baseSize={baseSize}
                smallSize={smallSize}
              />
              {!isNative ? (
                <ChatOutlineRow
                  value={settings.chatOutlineEnabled}
                  onChange={handleChatOutlineChange}
                  baseSize={baseSize}
                  smallSize={smallSize}
                />
              ) : null}
            </View>
          </SettingsSection>
          <SettingsSection
            title={t("settings.appearance.fonts.title")}
            titleTextStyle={inlineUnistylesStyle({ fontSize: smallSize })}
          >
            <View style={settingsStyles.card}>
              {showInterfaceFontFamilyRow ? (
                <FontFamilyRow
                  title={t("settings.appearance.fonts.interfaceFont")}
                  hint={t("settings.appearance.fonts.interfaceFontHint")}
                  accessibilityLabel={t("settings.appearance.fonts.interfaceFontAccessibility")}
                  placeholder={uiFontPlaceholder}
                  value={settings.uiFontFamily}
                  draft={uiFontDraft}
                  compact={compact}
                  withBorder={false}
                  onChangeDraft={setUiFontDraft}
                  onCommit={commitUiFontFamily}
                  baseSize={baseSize}
                  smallSize={smallSize}
                />
              ) : null}
              <FontSizeRow
                inputRef={uiBaseSizeInputRef}
                saving={fontSizePendingIds.uiBaseFontSize !== null}
                savingTestID="appearance-size-saving-status"
                title={t("settings.appearance.fonts.baseSize")}
                accessibilityLabel={t("settings.appearance.fonts.baseSizeAccessibility")}
                draft={uiBaseSizeDraft}
                withBorder={showInterfaceFontFamilyRow}
                onChangeDraft={handleUiBaseSizeChange}
                onCommit={commitUiBaseSize}
                baseSize={baseSize}
                smallSize={smallSize}
              />
              {uiBaseSizeFailure ? (
                <Alert
                  variant="default"
                  description={t("settings.appearance.fonts.saveFailed", {
                    field: t("settings.appearance.fonts.baseSize"),
                    size: uiBaseSizeFailure.value,
                  })}
                  testID="appearance-size-save-error"
                >
                  <Button variant="outline" size="sm" onPress={retryUiBaseSize}>
                    {t("common.actions.retry")}
                  </Button>
                  <Button variant="outline" size="sm" onPress={dismissUiBaseSizeFailure}>
                    {t("common.actions.dismiss")}
                  </Button>
                </Alert>
              ) : null}
            </View>
          </SettingsSection>
          <SettingsSection
            title={t("settings.appearance.syntax.title")}
            titleTextStyle={inlineUnistylesStyle({ fontSize: smallSize })}
          >
            <View style={settingsStyles.card}>
              <FontFamilyRow
                title={t("settings.appearance.fonts.codeFont")}
                hint={t("settings.appearance.fonts.codeFontHint")}
                accessibilityLabel={t("settings.appearance.fonts.codeFontAccessibility")}
                placeholder={monoFontPlaceholder}
                value={settings.monoFontFamily}
                draft={monoFontDraft}
                compact={compact}
                withBorder={false}
                onChangeDraft={setMonoFontDraft}
                onCommit={commitMonoFontFamily}
                baseSize={baseSize}
                smallSize={smallSize}
              />
              <FontSizeRow
                inputRef={codeSizeInputRef}
                saving={fontSizePendingIds.codeFontSize !== null}
                savingTestID="appearance-code-size-saving-status"
                title={t("settings.appearance.fonts.codeSize")}
                accessibilityLabel={t("settings.appearance.fonts.codeSizeAccessibility")}
                draft={codeSizeDraft}
                onChangeDraft={handleCodeSizeChange}
                onCommit={commitCodeSize}
                baseSize={baseSize}
                smallSize={smallSize}
              />
              {codeSizeFailure ? (
                <Alert
                  variant="default"
                  description={t("settings.appearance.fonts.saveFailed", {
                    field: t("settings.appearance.fonts.codeSize"),
                    size: codeSizeFailure.value,
                  })}
                  testID="appearance-code-size-save-error"
                >
                  <Button variant="outline" size="sm" onPress={retryCodeSize}>
                    {t("common.actions.retry")}
                  </Button>
                  <Button variant="outline" size="sm" onPress={dismissCodeSizeFailure}>
                    {t("common.actions.dismiss")}
                  </Button>
                </Alert>
              ) : null}
              <SyntaxRow
                value={settings.syntaxTheme}
                onChange={handleSyntaxThemeChange}
                withBorder
                baseSize={baseSize}
                smallSize={smallSize}
              />
            </View>
            <View style={styles.preview}>
              <AppearanceStyleBoundary>
                <AppearancePreview overrides={previewOverrides} />
              </AppearanceStyleBoundary>
            </View>
          </SettingsSection>
        </>
      ) : null}
    </View>
  );
}

export const AppearanceSection = withUnistyles(AppearanceSectionBase, (theme: Theme) => ({
  baseSize: theme.fontSize.base,
  smallSize: theme.fontSize.sm,
}));

const styles = StyleSheet.create((theme) => ({
  themeWriteStatus: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  preview: {
    marginTop: theme.spacing[4],
  },
  rowWithBorder: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
  },
  trigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  triggerPressed: {
    opacity: 0.85,
  },
  triggerText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  swatch: {
    width: ICON_SIZE.md,
    height: ICON_SIZE.md,
    borderRadius: ICON_SIZE.md / 2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  fontFamilyInput: {
    flexGrow: 1,
    flexShrink: 1,
    maxWidth: 280,
    minHeight: 36,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "left",
  },
  fontFamilyRowCompact: {
    alignItems: "stretch",
    flexDirection: "column",
    gap: theme.spacing[3],
  },
  fontFamilyRowContentCompact: {
    marginRight: 0,
    width: "100%",
  },
  fontFamilyInputCompact: {
    flexGrow: 0,
    flexShrink: 0,
    maxWidth: "100%",
    width: "100%",
  },
  sizeField: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  sizeWriteStatus: {
    width: 96,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  sizeInput: {
    width: 64,
    minHeight: 36,
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "right",
  },
  unit: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  placeholderColor: {
    color: theme.colors.foregroundMuted,
  },
}));
