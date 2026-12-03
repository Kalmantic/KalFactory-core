import {
  AccountHostClaimSchema,
  type AccountHostClaim,
} from "@openkals/protocol/account-host-claim";

export interface HostClaimAuthorization {
  uid: string;
  idToken: string;
}

export interface HostClaimStore {
  list(auth: HostClaimAuthorization): Promise<AccountHostClaim[]>;
  publish(input: { auth: HostClaimAuthorization; claim: AccountHostClaim }): Promise<void>;
}

export function createMemoryHostClaimStore(): HostClaimStore & {
  records: Map<string, AccountHostClaim>;
} {
  const records = new Map<string, AccountHostClaim>();
  return {
    records,
    async list(auth) {
      const prefix = `${auth.uid}:`;
      return [...records.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, claim]) => claim);
    },
    async publish({ auth, claim }) {
      records.set(`${auth.uid}:${claim.serverId}`, AccountHostClaimSchema.parse(claim));
    },
  };
}

interface FirestoreValue {
  stringValue?: string;
  integerValue?: string;
  booleanValue?: boolean;
  mapValue?: { fields?: Record<string, FirestoreValue> };
}

interface FirestoreDocument {
  fields?: Record<string, FirestoreValue>;
}

function stringField(value: FirestoreValue | undefined): string | undefined {
  return typeof value?.stringValue === "string" ? value.stringValue : undefined;
}

function booleanField(value: FirestoreValue | undefined): boolean | undefined {
  return typeof value?.booleanValue === "boolean" ? value.booleanValue : undefined;
}

function claimToFields(claim: AccountHostClaim): Record<string, FirestoreValue> {
  const relay: Record<string, FirestoreValue> = {
    endpoint: { stringValue: claim.relay.endpoint },
  };
  if (claim.relay.useTls !== undefined) {
    relay.useTls = { booleanValue: claim.relay.useTls };
  }
  const fields: Record<string, FirestoreValue> = {
    v: { integerValue: "1" },
    serverId: { stringValue: claim.serverId },
    daemonPublicKeyB64: { stringValue: claim.daemonPublicKeyB64 },
    publishedAt: { stringValue: claim.publishedAt },
    relay: { mapValue: { fields: relay } },
  };
  if (claim.hostname) {
    fields.hostname = { stringValue: claim.hostname };
  }
  return fields;
}

function claimFromDocument(document: FirestoreDocument): AccountHostClaim {
  const fields = document.fields ?? {};
  const relayFields = fields.relay?.mapValue?.fields ?? {};
  return AccountHostClaimSchema.parse({
    v: 1,
    serverId: stringField(fields.serverId),
    daemonPublicKeyB64: stringField(fields.daemonPublicKeyB64),
    publishedAt: stringField(fields.publishedAt),
    hostname: stringField(fields.hostname),
    relay: {
      endpoint: stringField(relayFields.endpoint),
      useTls: booleanField(relayFields.useTls),
    },
  });
}

export function createFirestoreHostClaimStore(input: {
  projectId: string;
  fetch?: typeof globalThis.fetch;
}): HostClaimStore {
  const fetchImpl = input.fetch ?? globalThis.fetch;
  const collection = (uid: string) =>
    `https://firestore.googleapis.com/v1/projects/${input.projectId}/databases/(default)/documents/users/${uid}/hosts`;

  async function request(url: string, init: RequestInit): Promise<Response> {
    const response = await fetchImpl(url, init);
    if (!response.ok) {
      throw new Error(`Host claim store failed (${response.status})`);
    }
    return response;
  }

  return {
    async list(auth) {
      const response = await request(collection(auth.uid), {
        headers: { Authorization: `Bearer ${auth.idToken}` },
        signal: AbortSignal.timeout(12_000),
      });
      const body = (await response.json()) as { documents?: FirestoreDocument[] };
      return (body.documents ?? []).map(claimFromDocument);
    },
    async publish({ auth, claim }) {
      const parsed = AccountHostClaimSchema.parse(claim);
      await request(`${collection(auth.uid)}/${encodeURIComponent(parsed.serverId)}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${auth.idToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ fields: claimToFields(parsed) }),
        signal: AbortSignal.timeout(12_000),
      });
    },
  };
}
