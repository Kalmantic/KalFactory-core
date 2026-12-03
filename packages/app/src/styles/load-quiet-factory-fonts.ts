import * as Font from "expo-font";
import { QUIET_FACTORY_FONTS } from "./quiet-factory-fonts";

/** Loads the brand fonts. A failure leaves the platform fallback readable and does not block startup. */
export function loadQuietFactoryFonts(): Promise<void> {
  return Font.loadAsync({
    [QUIET_FACTORY_FONTS.ui]: require("../../assets/fonts/quiet-factory/InstrumentSans-Variable.ttf"),
    [QUIET_FACTORY_FONTS.mono]: require("../../assets/fonts/quiet-factory/IBMPlexMono-Regular.ttf"),
    [QUIET_FACTORY_FONTS.display]: require("../../assets/fonts/quiet-factory/YoungSerif-Regular.ttf"),
  }).then(
    () => undefined,
    () => undefined,
  );
}
