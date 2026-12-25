import { useMemo } from "react";
import { Image } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export function Thumb({
  uri,
  wide,
  compact,
  tall,
}: {
  uri: string;
  wide?: boolean;
  compact?: boolean;
  tall?: boolean;
}) {
  const source = useMemo(() => ({ uri }), [uri]);
  if (wide && compact) return <Image source={source} style={styles.compact} />;
  if (wide && tall) return <Image source={source} style={styles.tall} resizeMode="cover" />;
  if (wide) return <Image source={source} style={styles.wide} />;
  return <Image source={source} style={styles.thumb} />;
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
  compact: {
    width: "100%",
    height: 120,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  tall: {
    width: "100%",
    height: 420,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
}));
