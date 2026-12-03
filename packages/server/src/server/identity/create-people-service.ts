import type pino from "pino";
import {
  createFirebaseIdTokenVerifier,
  createGoogleSecureTokenKeySource,
} from "./firebase-id-token.js";
import { PeopleService } from "./people-service.js";
import { PeopleStore } from "./people-store.js";

export async function createPeopleService(input: {
  openkalsHome: string;
  firebaseProjectId: string | undefined;
  logger: pino.Logger;
}): Promise<PeopleService> {
  const store = new PeopleStore({ openkalsHome: input.openkalsHome });
  await store.load();
  const projectId = input.firebaseProjectId?.trim();
  const verifier = projectId
    ? createFirebaseIdTokenVerifier({ projectId, keys: createGoogleSecureTokenKeySource() })
    : null;
  input.logger.info(
    { firebaseProjectId: projectId ?? null, hasOwner: store.getOwner() !== null },
    projectId ? "People identity enabled" : "People identity unsupported: no Firebase project id",
  );
  return new PeopleService({ store, verifier, logger: input.logger });
}
