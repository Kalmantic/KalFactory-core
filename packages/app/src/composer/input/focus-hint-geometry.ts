interface FocusHintGeometry {
  textStart: number;
  placeholderWidth: number;
  hintLeft: number;
  hintRight: number;
  inputRight: number;
}

const MIN_HINT_GAP = 8;

export function focusHintFits(geometry: FocusHintGeometry): boolean {
  const values = Object.values(geometry);
  return (
    values.every(Number.isFinite) &&
    geometry.placeholderWidth > 0 &&
    geometry.hintRight > geometry.hintLeft &&
    geometry.textStart + geometry.placeholderWidth + MIN_HINT_GAP <= geometry.hintLeft &&
    geometry.hintRight <= geometry.inputRight
  );
}
