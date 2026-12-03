/** Opaque, per-socket authority; it never travels through the wire protocol. */
export type FactoryWorkAuthority = object;

export interface FactoryWorkAuthorityVerifier {
  owner(authority: FactoryWorkAuthority): string | undefined;
}

export interface FactoryWorkAuthorityIssuer {
  issue(owner: string): { authority: FactoryWorkAuthority; revoke(): void };
}

/** The daemon keeps the issuer private and gives AgentManager only the verifier. */
export function createFactoryWorkAuthorityRegistry(): {
  issuer: FactoryWorkAuthorityIssuer;
  verifier: FactoryWorkAuthorityVerifier;
} {
  const owners = new WeakMap<FactoryWorkAuthority, string>();
  return {
    issuer: {
      issue(owner) {
        if (!owner.startsWith("plugin:") || owner.length <= "plugin:".length)
          throw new Error("Factory work authority requires a plugin owner");
        const authority = Object.freeze({});
        owners.set(authority, owner);
        return {
          authority,
          revoke: () => {
            owners.delete(authority);
          },
        };
      },
    },
    verifier: { owner: (authority) => owners.get(authority) },
  };
}
