import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import type { AccountCommandResult, AccountSnapshot } from "@/desktop/account/types";

function parseResult(value: unknown): AccountCommandResult {
  if (!value || typeof value !== "object") {
    return { ok: false, code: "unavailable", message: "Account service is unavailable" };
  }
  const result = value as AccountCommandResult;
  if (result.ok === true && result.snapshot) return result;
  if (result.ok === false && result.code) return result;
  return { ok: false, code: "unavailable", message: "Account service is unavailable" };
}

export async function getAccountSnapshot(): Promise<AccountSnapshot> {
  const result = parseResult(await invokeDesktopCommand("get_account_snapshot"));
  return result.ok ? result.snapshot : { signedIn: false };
}

export async function signInAccountGoogle(): Promise<AccountCommandResult> {
  return parseResult(await invokeDesktopCommand("sign_in_account_google"));
}

export async function signInAccountMicrosoft(): Promise<AccountCommandResult> {
  return parseResult(await invokeDesktopCommand("sign_in_account_microsoft"));
}

export async function signOutAccount(): Promise<AccountCommandResult> {
  return parseResult(await invokeDesktopCommand("sign_out_account"));
}

export async function publishAccountHostClaim(input: {
  url: string;
  hostname: string | null;
}): Promise<{ ok: true; published: boolean } | { ok: false; message: string }> {
  const value = await invokeDesktopCommand("publish_account_host_claim", input);
  if (!value || typeof value !== "object") {
    return { ok: false, message: "Couldn't publish this machine to your account" };
  }
  const result = value as { ok?: boolean; published?: boolean; message?: string };
  if (result.ok === true) {
    return { ok: true, published: result.published === true };
  }
  return {
    ok: false,
    message:
      typeof result.message === "string"
        ? result.message
        : "Couldn't publish this machine to your account",
  };
}
