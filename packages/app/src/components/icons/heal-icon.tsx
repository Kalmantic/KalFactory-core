import Svg, { Circle, Path } from "react-native-svg";

interface HealIconProps {
  size?: number;
  color?: string;
  strokeWidth?: number;
}

/** Factory Medic's mark: a cross in a turning circle, held in an open hand. */
export function HealIcon({ size = 16, color = "currentColor", strokeWidth = 1.6 }: HealIconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Circle cx={12} cy={8.5} r={6} strokeDasharray="2.2 1.7" />
      <Path d="M15.8 2.6 L17.9 3.4 L16.9 5.4" />
      <Path d="M12 5.6 V11.4 M9.1 8.5 H14.9" strokeWidth={strokeWidth + 0.6} />
      <Path d="M2.5 16.5 H5.8 L10.4 15.4 C11.6 15.1 12.6 15.9 12.3 16.9 L9.4 17.6 M5.8 20.6 L13.6 20 L19 16.9 C19.9 16.4 20.9 17.1 20.6 18 L14.6 21.8 L5.8 22.4" />
    </Svg>
  );
}
