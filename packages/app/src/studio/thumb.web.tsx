const THUMB = { width: 72, height: 44, objectFit: "cover", objectPosition: "top left" } as const;
const WIDE = {
  width: "100%",
  height: 180,
  objectFit: "cover",
  objectPosition: "top left",
} as const;

export function Thumb({ uri, wide }: { uri: string; wide?: boolean }) {
  return <img alt="" src={uri} style={wide ? WIDE : THUMB} />;
}
