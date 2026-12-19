import { useMemo } from "react";
import { Image } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export function Thumb({ uri, wide }: { uri: string; wide?: boolean }) {
  const source = useMemo(() => ({ uri }), [uri]);
  return <Image source={source} style={wide ? styles.wide : styles.thumb} />;
}

const styles = StyleSheet.create((theme) => ({
  thumb: {
    width: 148,
    height: 92,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  wide: {
    width: "100%",
    height: 148,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
}));
