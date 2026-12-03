import type {
  NativeStackNavigationOptions,
  NativeStackNavigatorProps,
} from "@react-navigation/native-stack";
import { Stack } from "expo-router";
import { type ReactNode, useMemo } from "react";
import { withUnistyles } from "react-native-unistyles";

interface ThemedStackBaseProps {
  backgroundColor: string;
  children?: ReactNode;
  screenLayout?: NativeStackNavigatorProps["screenLayout"];
  screenOptions?: NativeStackNavigationOptions;
}

function ThemedStackBase({
  backgroundColor,
  children,
  screenLayout,
  screenOptions,
}: ThemedStackBaseProps) {
  const themedScreenOptions = useMemo<NativeStackNavigationOptions>(
    () => ({
      ...screenOptions,
      contentStyle: [{ backgroundColor }, screenOptions?.contentStyle],
    }),
    [backgroundColor, screenOptions],
  );

  return (
    <Stack screenLayout={screenLayout} screenOptions={themedScreenOptions}>
      {children}
    </Stack>
  );
}

export const ThemedStack = withUnistyles(ThemedStackBase, (theme) => ({
  backgroundColor: theme.colors.surface0,
}));
