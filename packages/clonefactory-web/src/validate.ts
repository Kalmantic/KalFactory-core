const FREE_MAIL = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "gmx.com",
  "mail.com",
  "yandex.com",
  "qq.com",
  "163.com",
  "126.com",
]);

export interface Intake {
  url: string;
  note: string;
  companySite: string;
  email: string;
}

export interface IntakeOk {
  ok: true;
  url: string;
  note: string;
  companySite: string;
  email: string;
  domain: string;
}

export interface IntakeFail {
  ok: false;
  message: string;
}

function hostOf(value: string): string | null {
  try {
    const url = value.includes("://") ? new URL(value) : new URL(`https://${value}`);
    return url.hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

function emailDomain(email: string): string | null {
  const match = email
    .trim()
    .toLowerCase()
    .match(/^[^\s@]+@([^\s@]+\.[^\s@]+)$/);
  return match?.[1] ?? null;
}

/** Work email, and the email domain must match the company site. */
export function validateIntake(input: Intake): IntakeOk | IntakeFail {
  const url = input.url.trim();
  const companySite = input.companySite.trim();
  const email = input.email.trim();
  const note = input.note.trim();
  if (!url) return { ok: false, message: "Paste the page you want us to clone." };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, message: "That does not look like a web address." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, message: "Use a public http or https address." };
  }
  if (!companySite) return { ok: false, message: "Add your company site." };
  const companyHost = hostOf(companySite);
  if (!companyHost)
    return { ok: false, message: "That company site does not look like a web address." };
  if (!email) return { ok: false, message: "Add your work email." };
  const domain = emailDomain(email);
  if (!domain) return { ok: false, message: "That does not look like an email address." };
  if (FREE_MAIL.has(domain)) {
    return {
      ok: false,
      message: "Use a work email. Personal mailboxes like Gmail are not accepted.",
    };
  }
  if (
    domain !== companyHost &&
    !domain.endsWith(`.${companyHost}`) &&
    !companyHost.endsWith(`.${domain}`)
  ) {
    return {
      ok: false,
      message: `That email is @${domain}, and the company site is ${companyHost}. Use a work email on the same domain.`,
    };
  }
  return {
    ok: true,
    url: parsed.toString(),
    note,
    companySite,
    email: email.toLowerCase(),
    domain: companyHost,
  };
}
