import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactElement,
} from "react";
import {
  Pressable,
  Text,
  View,
  type PressableStateCallbackType,
  type TextInputProps,
} from "react-native";
import { Search, X } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";
import {
  EditingTextInput as TextInput,
  type EditingTextInputHandle,
} from "@/components/ui/text-input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isWeb } from "@/constants/platform";

const ThemedSearch = withUnistyles(Search);
const ThemedX = withUnistyles(X);
const ThemedTextInput = withUnistyles(TextInput, (theme: Theme) => ({
  // Placeholders sit at foregroundMuted and no dimmer — see docs/design.md §14.
  placeholderTextColor: theme.colors.foregroundMuted,
  selectionColor: theme.colors.foreground,
}));

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function clearStyle(state: PressableStateCallbackType) {
  return "focused" in state && state.focused === true ? styles.clearFocused : null;
}

export interface SearchFieldProps {
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  /** Falls back to `placeholder`, which already names the field. */
  accessibilityLabel?: string;
  clearAccessibilityLabel: string;
  onKeyPress?: TextInputProps["onKeyPress"];
  onSubmitEditing?: TextInputProps["onSubmitEditing"];
  testID?: string;
  clearTestID?: string;
}

/**
 * The standalone search box that leads a screen's filter rail. Its chrome is
 * the host filter pill's, so the two sit on the same rail and read as one row
 * of controls; only the border colour moves on focus, which keeps the leading
 * icon from shifting. It owns its own clear affordance — a caller rendering its
 * own X has been handed the wrong component.
 */
export const SearchField = forwardRef<EditingTextInputHandle, SearchFieldProps>(
  function SearchField(
    {
      value,
      onChangeText,
      placeholder,
      accessibilityLabel,
      clearAccessibilityLabel,
      onKeyPress,
      onSubmitEditing,
      testID,
      clearTestID,
    },
    forwardedRef,
  ): ReactElement {
    const [isFocused, setIsFocused] = useState(false);
    const inputRef = useRef<EditingTextInputHandle>(null);
    const handleFocus = useCallback(() => setIsFocused(true), []);
    const handleBlur = useCallback(() => setIsFocused(false), []);
    const handleClear = useCallback(() => {
      inputRef.current?.replaceText("");
      onChangeText("");
    }, [onChangeText]);

    useImperativeHandle(
      forwardedRef,
      () => ({
        focus: () => inputRef.current?.focus(),
        blur: () => inputRef.current?.blur(),
        isFocused: () => inputRef.current?.isFocused() ?? false,
        getText: () => inputRef.current?.getText() ?? value,
        replaceText: (text, selection) => inputRef.current?.replaceText(text, selection),
        getNativeRef: () => inputRef.current?.getNativeRef(),
      }),
      [value],
    );

    useEffect(() => {
      if (inputRef.current?.getText() !== value) {
        inputRef.current?.replaceText(value);
      }
    }, [value]);

    return (
      <View style={[styles.field, isFocused && styles.fieldFocused]}>
        <ThemedSearch size={14} uniProps={mutedColorMapping} />
        <ThemedTextInput
          testID={testID}
          ref={inputRef}
          initialValue={value}
          onChangeText={onChangeText}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onKeyPress={onKeyPress}
          onSubmitEditing={onSubmitEditing}
          placeholder={placeholder}
          accessibilityLabel={accessibilityLabel ?? placeholder}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          style={styles.input}
        />
        {value.length > 0 ? (
          <Tooltip enabledOnDesktop={isWeb} enabledOnMobile={false}>
            <TooltipTrigger asChild>
              <Pressable
                testID={clearTestID}
                onPress={handleClear}
                accessibilityRole="button"
                accessibilityLabel={clearAccessibilityLabel}
                hitSlop={8}
                style={clearStyle}
              >
                <ThemedX size={14} uniProps={mutedColorMapping} />
              </Pressable>
            </TooltipTrigger>
            <TooltipContent
              side="bottom"
              align="end"
              offset={8}
              testID={clearTestID ? `${clearTestID}-tooltip` : undefined}
            >
              <Text style={styles.tooltipText}>{clearAccessibilityLabel}</Text>
            </TooltipContent>
          </Tooltip>
        ) : null}
      </View>
    );
  },
);

const SEARCH_FIELD_MAX_WIDTH = 420;

const styles = StyleSheet.create((theme) => ({
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flex: 1,
    minWidth: 0,
    maxWidth: SEARCH_FIELD_MAX_WIDTH,
    paddingVertical: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.none,
    backgroundColor: theme.colors.surface2,
  },
  fieldFocused: {
    outlineWidth: 2,
    outlineStyle: "solid",
    outlineColor: theme.colors.foreground,
    outlineOffset: 2,
  },
  input: {
    flex: 1,
    minWidth: 0,
    padding: 0,
    height: 20,
    outlineWidth: 0,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
  },
  clearFocused: {
    outlineWidth: 2,
    outlineStyle: "solid",
    outlineColor: theme.colors.foreground,
    outlineOffset: 2,
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
  },
}));
