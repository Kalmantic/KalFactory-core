import type { ComponentType } from "react";
import { SvgXml } from "react-native-svg";
import { withUnistyles } from "react-native-unistyles";
import { getFileIconSvg } from "@/components/file-icon-svg";
import type { PanelIconProps } from "@/panels/panel-registry";

function MaterialFileIconBase({
  fileName,
  size,
  color,
}: {
  fileName: string;
  size: number;
  color: string;
}) {
  return <SvgXml xml={getFileIconSvg(fileName, color)} width={size} height={size} />;
}

const ThemedMaterialFileIcon = withUnistyles(MaterialFileIconBase, (theme) => ({
  color: theme.colors.foregroundMuted,
}));

export function MaterialFileIcon({ fileName, size }: { fileName: string; size: number }) {
  return <ThemedMaterialFileIcon fileName={fileName} size={size} />;
}

export function createMaterialFileIcon(fileName: string): ComponentType<PanelIconProps> {
  function BoundMaterialFileIcon({ size }: PanelIconProps) {
    return <MaterialFileIcon fileName={fileName} size={size} />;
  }
  return BoundMaterialFileIcon;
}
