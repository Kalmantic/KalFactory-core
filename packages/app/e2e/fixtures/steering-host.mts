import { createPublicKey } from "node:crypto";
import { createTestopenKalsDaemon } from "../../../server/src/server/test-utils/openkals-daemon.js";
import { PeopleStore } from "../../../server/src/server/identity/people-store.js";
import { PeopleService } from "../../../server/src/server/identity/people-service.js";
import { createFirebaseIdTokenVerifier } from "../../../server/src/server/identity/firebase-id-token.js";

process.once("message", async (input: { publicKey: string }) => {
  const publicKey = createPublicKey(input.publicKey);
  const daemon = await createTestopenKalsDaemon({
    pluginsEnabled: true,
    corsAllowedOrigins: [`http://localhost:${process.env.E2E_METRO_PORT}`],
    peopleServiceFactory: async ({ openkalsHome, logger }) => {
      const store = new PeopleStore({ openkalsHome });
      await store.load();
      await store.setOwner({ uid: "alice", email: "alice@example.test" });
      return new PeopleService({
        store,
        logger,
        verifier: createFirebaseIdTokenVerifier({
          projectId: "steering-ui",
          keys: { getKey: async () => publicKey },
        }),
      });
    },
  });
  if (daemon.port === 6767) throw new Error("Reserved production port");
  process.once("SIGTERM", () => {
    void daemon.close().then(() => process.exit(0));
  });
  process.once("disconnect", () => {
    void daemon.close().then(() => process.exit(0));
  });
  process.send?.({ port: daemon.port, openkalsHome: daemon.openkalsHome });
});
