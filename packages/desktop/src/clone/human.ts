/** Why the line should stop and hand the browser to a person. */
export function humanReasonFrom(text: string): string | null {
  const lower = text.toLowerCase();
  if (lower.includes("captcha") || lower.includes("recaptcha") || lower.includes("not a robot")) {
    return "The site is asking for a captcha.";
  }
  if (
    lower.includes("verify your email") ||
    lower.includes("check your inbox") ||
    lower.includes("verification code")
  ) {
    return "The site wants an email verification.";
  }
  if (lower.includes("two-factor") || lower.includes("2fa") || lower.includes("authenticator")) {
    return "The site wants a second factor.";
  }
  if (
    lower.includes("continue with google") ||
    lower.includes("sign in with") ||
    lower.includes("single sign-on")
  ) {
    return "The site wants a single sign-on.";
  }
  return null;
}

export function looksLoggedIn(text: string, hasPassword: boolean): boolean {
  const lower = text.toLowerCase();
  const signedIn =
    lower.includes("log out") || lower.includes("sign out") || lower.includes("logout");
  return signedIn && !hasPassword;
}
