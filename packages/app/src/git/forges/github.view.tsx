import { GitPullRequest } from "lucide-react-native";
import type { ClientForgeViewModule } from "@/git/client-forge-module";

export const githubForgeView = {
  id: "github",
  icon: GitPullRequest,
} satisfies ClientForgeViewModule;
