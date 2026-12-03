export type AccountSnapshot =
  | { readonly signedIn: false }
  | {
      readonly signedIn: true;
      readonly displayName: string | null;
      readonly email: string | null;
    };

export type AccountErrorCode =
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
  | "unavailable";

export type AccountCommandResult =
  | { ok: true; snapshot: AccountSnapshot }
  | { ok: false; code: AccountErrorCode; message: string };
