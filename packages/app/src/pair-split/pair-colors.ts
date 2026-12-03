import { PAIR_COLOR_NAMES, type Theme } from "@/styles/theme";
import type { PairColorSlot } from "./state";

/** The theme's colours for one pair: `mark` for its tabs, `edge` and `glow` for its panes. */
export function pairColorOf(theme: Theme, slot: PairColorSlot) {
  const colors = theme.colors.pairColors;
  return colors[PAIR_COLOR_NAMES[Math.abs(Math.trunc(slot)) % PAIR_COLOR_NAMES.length]!];
}
