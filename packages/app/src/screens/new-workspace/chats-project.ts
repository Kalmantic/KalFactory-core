import type {
  ProjectCreateDirectoryResponse,
  WorkspaceProjectDescriptorPayload,
} from "@openkals/protocol/messages";

export const CHATS_PARENT = "~/Projects";

interface ChatsProjectClient {
  createProjectDirectory(input: {
    parentPath: string;
    name: string;
  }): Promise<
    Pick<
      ProjectCreateDirectoryResponse["payload"],
      "directoryPath" | "project" | "error" | "errorCode"
    >
  >;
}

/** Create on Send so opening the start chat never leaves unused project folders. */
export async function ensureChatsProject(
  client: ChatsProjectClient,
  now = new Date(),
): Promise<WorkspaceProjectDescriptorPayload> {
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${pad(now.getDate())}-${months[now.getMonth()]}-${now.getFullYear()}-${pad(now.getHours() % 12 || 12)}-${pad(now.getMinutes())}-${now.getHours() < 12 ? "AM" : "PM"}`;
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const prefix = attempt === 1 ? "Chat" : `Chat-${attempt}`;
    const created = await client.createProjectDirectory({
      parentPath: CHATS_PARENT,
      name: `${prefix}-${stamp}`,
    });
    if (created.project) return created.project;
    if (created.errorCode !== "directory_exists") {
      throw new Error(created.error ?? "Could not create the chat folder. Choose another folder.");
    }
  }
  throw new Error("Could not find an unused chat folder name. Choose another folder.");
}
