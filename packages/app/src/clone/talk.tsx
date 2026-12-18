import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { isWeb } from "@/constants/platform";

interface SpeechResult {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechSession {
  lang: string;
  start: () => void;
  stop: () => void;
  addEventListener(type: "result", listener: (event: SpeechResult) => void): void;
  addEventListener(type: "error", listener: (event: { error: string }) => void): void;
}

interface SpeechCtor {
  new (): SpeechSession;
}

function isSpeechCtor(value: unknown): value is SpeechCtor {
  return typeof value === "function";
}

function speechCtor(): SpeechCtor | null {
  if (!isWeb || typeof window === "undefined") return null;
  const named = Reflect.get(window, "SpeechRecognition");
  if (isSpeechCtor(named)) return named;
  const webkit = Reflect.get(window, "webkitSpeechRecognition");
  return isSpeechCtor(webkit) ? webkit : null;
}

/** One hold starts one recognition. A denied mic stays as a sentence, not a second prompt. */
export function HoldToTalk({ onText }: { onText: (text: string) => void }) {
  const { t } = useTranslation();
  const [hint, setHint] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const session = useRef<SpeechSession | null>(null);

  const pressIn = useCallback(() => {
    const Ctor = speechCtor();
    if (!Ctor) {
      setHint(t("line.micMissing"));
      return;
    }
    const recognition = new Ctor();
    recognition.lang = "en-US";
    recognition.addEventListener("result", (event) => {
      const transcript = event.results[0]?.[0]?.transcript ?? "";
      if (transcript) onText(transcript);
    });
    recognition.addEventListener("error", (event) => {
      setListening(false);
      setHint(event.error === "not-allowed" ? t("line.micBlocked") : t("line.micMissing"));
    });
    session.current = recognition;
    setListening(true);
    setHint(null);
    recognition.start();
  }, [onText, t]);

  const pressOut = useCallback(() => {
    session.current?.stop();
    setListening(false);
  }, []);

  if (!isWeb) return null;

  return (
    <>
      <Pressable
        onPressIn={pressIn}
        onPressOut={pressOut}
        style={styles.hold}
        testID="clone-hold-to-talk"
        accessibilityRole="button"
      >
        <Text style={styles.holdText}>{listening ? t("line.listening") : t("line.hold")}</Text>
      </Pressable>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  hold: {
    alignSelf: "flex-start",
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
  },
  holdText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
