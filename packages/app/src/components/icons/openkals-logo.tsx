import { Factory } from "lucide-react-native";
import { UnistylesRuntime } from "react-native-unistyles";

interface OpenKalLogoProps {
  size?: number;
  color?: string;
}

export function OpenKalLogo({ size = 64, color }: OpenKalLogoProps) {
  const stroke = color ?? UnistylesRuntime.getTheme().colors.foreground;
  return <Factory size={size} color={stroke} />;
}

export const openKalsLogo = OpenKalLogo;
