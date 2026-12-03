import React, { useRef } from "react";
import {
  View,
  Text,
  type NativeSyntheticEvent,
  type TextInputContentSizeChangeEventData,
  type TextInputKeyPressEventData,
  type TextInputSelectionChangeEventData,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  EditingTextInput,
  type EditingTextInputHandle as ComposerTextInputHandle,
  type EditingTextInputProps,
} from "@/components/ui/text-input";
import type { Shortcut } from "@/components/ui/shortcut";
import type { NativePastedFile } from "@/composer/native-pasted-image";
import { useComposerKeyboardScope } from "@/composer/keyboard-scope";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { useFocusHintFit } from "./focus-hint-fit";

const ComposerTextInput = withUnistyles(EditingTextInput, (theme) => ({
  placeholderTextColor: theme.colors.foregroundMuted,
}));
const COMPOSER_INPUT_DATASET = { composerInput: "" } as const;
const COMPOSER_CODE_INPUT_DATASET = { ...COMPOSER_INPUT_DATASET, ...CODE_SURFACE_DATASET } as const;
type ShortcutChord = NonNullable<React.ComponentProps<typeof Shortcut>["chord"]>;

export type ComposerSurfaceKeyPressEvent = NativeSyntheticEvent<
  TextInputKeyPressEventData & {
    metaKey?: boolean;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    // Web-only: present on DOM KeyboardEvent during IME composition (CJK input).
    isComposing?: boolean;
    keyCode?: number;
  }
>;

function FocusHint({
  hintRef,
  visible,
  measurable,
  focusInputKeys,
  label,
}: {
  hintRef: React.Ref<Text>;
  visible: boolean;
  measurable: boolean;
  focusInputKeys: ShortcutChord | null | undefined;
  label: string;
}) {
  if (!measurable || !focusInputKeys || !label.trim()) return null;
  return (
    <Text
      ref={hintRef}
      testID="composer-focus-hint"
      style={[styles.focusHintText, !visible && styles.focusHintHidden]}
      pointerEvents="none"
      aria-hidden={!visible}
    >
      {label}
    </Text>
  );
}

interface ComposerTextSurfaceProps {
  isMonospace: boolean;
  readOnly: boolean;
  value: string;
  textInputRef: React.RefObject<ComposerTextInputHandle | null>;
  textInputStyle: EditingTextInputProps["style"];
  readOnlyTextStyle: React.ComponentProps<typeof Text>["style"];
  placeholder: string;
  accessibilityLabel: string;
  onChangeText: (text: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  editable: boolean;
  scrollEnabled: boolean;
  autoFocus: boolean;
  onContentSizeChange: (event: NativeSyntheticEvent<TextInputContentSizeChangeEventData>) => void;
  onKeyPress: ((event: ComposerSurfaceKeyPressEvent) => void) | undefined;
  onSelectionChange: (event: NativeSyntheticEvent<TextInputSelectionChangeEventData>) => void;
  onPasteImages: ((files: readonly NativePastedFile[]) => void) | undefined;
  onPasteError: (message: string) => void;
  focusHintEligible: boolean;
  focusInputKeys: ShortcutChord | null | undefined;
  focusHintLabel: string;
}

/**
 * The composer's content: an editable input, or static text when there is
 * nothing to type. Both sit in the same bordered surface, so read-only is a
 * state of this composer rather than a second one.
 */
export function ComposerTextSurface(props: ComposerTextSurfaceProps): React.ReactElement {
  const { isActiveComposer } = useComposerKeyboardScope();
  const hintRef = useRef<Text>(null);
  const focusHintMeasurable =
    props.focusHintEligible &&
    !props.readOnly &&
    props.editable &&
    isActiveComposer &&
    !!props.focusInputKeys;
  const focusHintFits = useFocusHintFit({
    textInputRef: props.textInputRef,
    hintRef,
    enabled: focusHintMeasurable,
    placeholder: props.placeholder,
    label: props.focusHintLabel,
  });
  if (props.readOnly) {
    return (
      <View style={styles.textInputScrollWrapper}>
        <Text
          dataSet={props.isMonospace ? CODE_SURFACE_DATASET : undefined}
          style={props.readOnlyTextStyle}
          testID="composer-readonly-content"
        >
          {props.value}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.textInputScrollWrapper}>
      <ComposerTextInput
        ref={props.textInputRef}
        dataSet={props.isMonospace ? COMPOSER_CODE_INPUT_DATASET : COMPOSER_INPUT_DATASET}
        initialValue={props.value}
        onChangeText={props.onChangeText}
        placeholder={props.placeholder}
        accessibilityLabel={props.accessibilityLabel}
        onFocus={props.onFocus}
        onBlur={props.onBlur}
        style={props.textInputStyle}
        multiline
        scrollEnabled={props.scrollEnabled}
        onContentSizeChange={props.onContentSizeChange}
        editable={props.editable}
        onKeyPress={props.onKeyPress}
        onSelectionChange={props.onSelectionChange}
        onPasteImages={props.onPasteImages}
        onPasteError={props.onPasteError}
        autoFocus={props.autoFocus}
      />
      <FocusHint
        hintRef={hintRef}
        visible={focusHintMeasurable && focusHintFits}
        measurable={focusHintMeasurable}
        focusInputKeys={props.focusInputKeys}
        label={props.focusHintLabel}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  textInputScrollWrapper: { position: "relative" },
  focusHintText: {
    position: "absolute",
    top: 0,
    right: 0,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    opacity: 0.5,
  },
  focusHintHidden: { opacity: 0 },
}));
