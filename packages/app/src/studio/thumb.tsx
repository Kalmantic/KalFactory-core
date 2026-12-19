import { useMemo } from "react";
import { Image } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export function Thumb({ uri, wide }: { uri: string; wide?: boolean }) {
  const source = useMemo(() => ({ uri }), [uri]);
  return <Image source={source} style={wide ? styles.wide : styles.thumb} />;
}

const styles = StyleSheet.create((theme) => ({
  thumb: { width: 72, height: 44, backgroundColor: theme.colors.surface1 },
  wide: { width: "100%", height: 180, backgroundColor: theme.colors.surface1 },
}));
