// Order is load-bearing: `deriveIdentityColorName` indexes into this array, so reordering
// changes the stored and wire identity assigned to existing projects. The names remain for
// compatibility even though Quiet Factory renders every identity with the same neutral roles.
export const IDENTITY_COLOR_NAMES = [
  "violet",
  "sky",
  "emerald",
  "orange",
  "pink",
  "indigo",
  "teal",
  "red",
  "amber",
  "blue",
] as const;

export type IdentityColorName = (typeof IDENTITY_COLOR_NAMES)[number];

const IDENTITY_FILL = "#59564f";
const IDENTITY_FOREGROUND_LIGHT = "#57544e";
const IDENTITY_FOREGROUND_DARK = "#b8b4aa";
const IDENTITY_TINT = "#6b68631a";

export function identityColor(_name: IdentityColorName): string {
  return IDENTITY_FILL;
}

export function identityForeground(
  _name: IdentityColorName,
  colorScheme: "light" | "dark",
): string {
  return colorScheme === "light" ? IDENTITY_FOREGROUND_LIGHT : IDENTITY_FOREGROUND_DARK;
}

/** A neutral translucent surface for legacy identity-backed chips. */
export function identityTint(_name: IdentityColorName): string {
  return IDENTITY_TINT;
}

function hashIdentityKey(key: string): number {
  let hash = 0;
  for (const character of key) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return hash;
}

export function deriveIdentityColorName(key: string): IdentityColorName {
  return IDENTITY_COLOR_NAMES[hashIdentityKey(key) % IDENTITY_COLOR_NAMES.length];
}
