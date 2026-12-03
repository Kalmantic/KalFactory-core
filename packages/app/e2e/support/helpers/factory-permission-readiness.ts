import type { FactorySnapshot } from "./factory-local";

/** Stop the live permission matrix when its public Factory state can no longer reach the target. */
export function assertFactoryCanStillWaitForMakerPermission(snapshot: FactorySnapshot): void {
  const maker = snapshot.watch.tasks.find((task) => task.role === "implementation");
  const makerEnded =
    maker?.status === "failed" || maker?.status === "canceled" || maker?.status === "completed";
  const factoryEnded =
    snapshot.status === "waiting_for_provider" ||
    snapshot.status === "failed" ||
    snapshot.status === "needs_attention" ||
    snapshot.status === "archived" ||
    snapshot.status === "verified" ||
    snapshot.status === "verified_with_gaps" ||
    snapshot.status === "delivered_single_path";
  if (!makerEnded && !factoryEnded) return;

  throw new Error(
    `Factory Maker ended before permission: ${JSON.stringify({
      status: snapshot.status,
      decision: snapshot.pendingDecision?.id ?? null,
      hasError: snapshot.error != null,
      makerStatus: maker?.status ?? null,
      makerProvider: maker?.provider ?? null,
    })}`,
  );
}
