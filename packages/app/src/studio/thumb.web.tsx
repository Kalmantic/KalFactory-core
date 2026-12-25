const THUMB = { width: 72, height: 44, objectFit: "cover", objectPosition: "top left" } as const;
const WIDE = {
  width: "100%",
  height: 180,
  objectFit: "cover",
  objectPosition: "top left",
} as const;
const COMPACT = {
  width: "100%",
  height: 120,
  objectFit: "cover",
  objectPosition: "top left",
} as const;
const TALL = {
  width: "100%",
  height: 420,
  objectFit: "cover",
  objectPosition: "top left",
} as const;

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
  // Electron uses this file. Compact keeps the three design picks on one screen.
  // Tall keeps the Done original and clone readable beside each other.
  let style: typeof THUMB | typeof COMPACT | typeof TALL | typeof WIDE = THUMB;
  if (wide && compact) style = COMPACT;
  else if (wide && tall) style = TALL;
  else if (wide) style = WIDE;
  return <img alt="" src={uri} style={style} />;
}
