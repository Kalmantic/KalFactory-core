/** Retire an abandoned request only if it still owns the host selection. */
export async function authorizeCurrentSquadHistory(input: {
  authorize: () => Promise<void>;
  clearIfOwned: () => Promise<void>;
  isCurrent: () => boolean;
}): Promise<boolean> {
  try {
    await input.authorize();
  } catch (error) {
    // A lost response may still have committed the selection.
    await input.clearIfOwned().catch(() => undefined);
    throw error;
  }
  if (input.isCurrent()) return true;
  await input.clearIfOwned();
  return false;
}
