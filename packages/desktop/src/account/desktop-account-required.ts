export const OPENFACTORY_SSO_DISABLED_SWITCH = "--openfactory-sso-disabled";

export function isDesktopAccountRequired(
  isPackaged: boolean,
  env: NodeJS.ProcessEnv = process.env,
  officialAccount = true,
): boolean {
  if (!officialAccount) return false;
  if (env.OPENFACTORY_SSO_DISABLED === "1") return false;
  return isPackaged || env.OPENFACTORY_SSO === "1";
}

export function desktopAccountAdditionalArguments(accountRequired: boolean): string[] {
  return accountRequired ? [] : [OPENFACTORY_SSO_DISABLED_SWITCH];
}
