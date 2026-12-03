export function toastHeaderBandOffset(input: {
  placement: "app-shell" | "panel";
  insetTop: number;
  spacing: number;
}): number {
  if (input.placement !== "app-shell") {
    return input.spacing;
  }
  return input.insetTop + input.spacing;
}
