import type { RefObject } from "react";
import type { Text } from "react-native";
import type { EditingTextInputHandle } from "@/components/ui/text-input";

interface Args {
  textInputRef: RefObject<EditingTextInputHandle | null>;
  hintRef: RefObject<Text | null>;
  enabled: boolean;
  placeholder: string;
  label: string;
}

export function useFocusHintFit(_args: Args): boolean {
  return false;
}
