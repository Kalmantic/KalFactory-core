import { useCallback } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export function DropHint({ label, onDrop }: { label: string; onDrop: (note: string) => void }) {
  const accept = useCallback(
    (event: { preventDefault: () => void; dataTransfer?: { files?: FileList } }) => {
      event.preventDefault();
      const file = event.dataTransfer?.files?.[0];
      if (!file) return;
      onDrop(`Build an app from this screenshot: ${file.name}`);
    },
    [onDrop],
  );
  const allow = useCallback((event: { preventDefault: () => void }) => {
    event.preventDefault();
  }, []);
  return (
    <div data-testid="studio-drop" onDragOver={allow} onDrop={accept}>
      <Text style={styles.note}>{label}</Text>
    </div>
  );
}

const styles = StyleSheet.create((theme) => ({
  note: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
