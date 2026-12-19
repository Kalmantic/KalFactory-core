/** y/n approve a pending card. Alt+Y and Alt+N still work while typing. */
export function permissionKeyDecision(input: {
  key: string;
  altKey: boolean;
  editableTarget: boolean;
}): "allow" | "deny" | null {
  const key = input.key.toLowerCase();
  if (key !== "y" && key !== "n") return null;
  if (input.editableTarget && !input.altKey) return null;
  return key === "y" ? "allow" : "deny";
}
