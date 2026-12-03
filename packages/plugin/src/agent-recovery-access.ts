export interface RecoveryProviderAccess {
  authStatus?: "authenticated" | "unauthenticated" | "unknown";
  credentialedModelIds?: readonly string[];
}

export interface RecoveryModelAccess {
  id: string;
  aliases?: readonly string[];
}

/** A configured catalog name is not evidence of access to that model's account. */
export function hasRecoveryModelAccess(
  entry: RecoveryProviderAccess,
  model: RecoveryModelAccess,
): boolean {
  if (entry.authStatus === "unauthenticated") return false;
  const credentialed = entry.credentialedModelIds;
  if (credentialed !== undefined)
    return [model.id, ...(model.aliases ?? [])].some((id) => credentialed.includes(id));
  return entry.authStatus === "authenticated";
}
