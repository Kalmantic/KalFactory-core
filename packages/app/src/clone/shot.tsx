import { useMemo } from "react";
import { Image } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export function Shot({ uri, label }: { uri: string; label: string }) {
  const source = useMemo(() => ({ uri }), [uri]);
  return <Image source={source} accessibilityLabel={label} style={styles.image} />;
}

const styles = StyleSheet.create((theme) => ({
  image: {
    width: 280,
    height: 160,
    backgroundColor: theme.colors.surface1,
  },
}));
