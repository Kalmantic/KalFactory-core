import { Bot, Factory, GitPullRequest } from "lucide-react-native";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { RUN_MODES, RUN_MODE_LABEL, type RunMode } from "./run-mode";

const RUN_MODE_ICON = {
  agent: Bot,
  factory: Factory,
  pr: GitPullRequest,
} as const;

/**
 * The run mode of the conversation: an ordinary agent chat, a Factory run, or a
 * run against a pull request. It sits with the other composer controls, in the
 * app's own segmented-control pattern.
 */
export function RunModeControl({
  mode,
  onChange,
  disabled = false,
  iconOnly = false,
}: {
  mode: RunMode;
  onChange: (mode: RunMode) => void;
  disabled?: boolean;
  /** A phone keeps the three choices as icons so the composer row fits. */
  iconOnly?: boolean;
}) {
  return (
    <SegmentedControl
      size="xs"
      hideLabels={iconOnly}
      value={mode}
      onValueChange={onChange}
      options={RUN_MODES.map((value) => ({
        value,
        label: RUN_MODE_LABEL[value],
        disabled,
        icon: ({ color, size }) => {
          const Icon = RUN_MODE_ICON[value];
          return <Icon color={color} size={size} />;
        },
        testID: `run-mode-${value}`,
      }))}
      testID="run-mode-control"
    />
  );
}
