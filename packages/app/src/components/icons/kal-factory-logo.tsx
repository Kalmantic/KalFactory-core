import Svg, { Path } from "react-native-svg";
import { UnistylesRuntime } from "react-native-unistyles";
import mark from "../../../assets/brand/kal-factory.json";

interface KalFactoryLogoProps {
  size?: number;
  color?: string;
  accentColor?: string;
}

export function KalFactoryLogo({ size = 64, color, accentColor }: KalFactoryLogoProps) {
  const stroke = color ?? UnistylesRuntime.getTheme().colors.foreground;
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d={mark.outline} stroke={stroke} strokeWidth={2.8} />
      <Path d={mark.monogram} stroke={accentColor ?? stroke} strokeWidth={2.8} />
    </Svg>
  );
}
