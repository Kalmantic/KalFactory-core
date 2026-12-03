export type AccountSnapshot =
  | { readonly signedIn: false }
  | {
      readonly signedIn: true;
      readonly displayName: string | null;
      readonly email: string | null;
    };

export class AccountServiceError extends Error {
  readonly name = "AccountServiceError";
  constructor(
    readonly code:
      | "invalid_credentials"
      | "invalid_email"
      | "weak_password"
      | "email_in_use"
      | "google_unavailable"
      | "google_timeout"
      | "google_cancelled"
      | "microsoft_unavailable"
      | "microsoft_timeout"
      | "microsoft_cancelled"
      | "account_exists_with_different_credential"
      | "sign_in_expired"
      | "unavailable",
    message: string,
  ) {
    super(message);
  }
}

export interface AccountSession {
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly refreshToken: string;
}

export function snapshotFromSession(session: AccountSession | null): AccountSnapshot {
  if (!session) return { signedIn: false };
  return {
    signedIn: true,
    displayName: session.displayName,
    email: session.email,
  };
}
