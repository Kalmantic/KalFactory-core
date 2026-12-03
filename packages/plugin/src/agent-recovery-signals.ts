const TASK_LIMIT_CODES = new Set([
  "sessionbudgetexceeded",
  "contextwindowexceeded",
  "errormaxbudgetusd",
  "errormaxturns",
  "errormaxstructuredoutputretries",
]);

const QUOTA_CODES = new Set([
  "usagelimitexceeded",
  "modelusagelimitexceeded",
  "insufficientquota",
  "quotaexceeded",
  "quotaexhausted",
  "creditsexhausted",
  "insufficientcredits",
  "providerquotaexhausted",
  "ratelimitexceeded",
  "ratelimiterror",
]);

/** Only a terminal provider diagnostic is a recovery signal; task limits retain their scope. */
export function recoveryFailureKind(failure: {
  error: string;
  code?: string;
}): "quota" | "task_limit" | null {
  const code = (failure.code ?? "").replace(/[_\s-]/g, "").toLowerCase();
  if (TASK_LIMIT_CODES.has(code)) return "task_limit";
  if (QUOTA_CODES.has(code)) return "quota";
  const text = failure.error.replace(/[_-]/g, " ").toLowerCase();
  if (
    /\b(?:(?:goal|session|token|spend|cost|turn) budget|context window|max budget usd|max turns|max structured output retries)\b/.test(
      text,
    )
  )
    return "task_limit";
  if (
    /\b(?:out of (?:usage )?credits|quota (?:exceeded|exhausted)|exceeded your (?:current )?quota|insufficient (?:quota|credits|balance)|(?:credit |account )?balance is too low|free usage exceeded|purchase more credits|(?:usage|session|weekly|monthly|rate) limit (?:reached|exceeded|exhausted))\b/.test(
      text,
    ) ||
    /^you['’]ve (?:hit|reached) your (?:usage|session|weekly|monthly) limit\b/.test(text) ||
    /^you['’]ve hit your limit\b.{0,160}\bresets\b/.test(text)
  )
    return "quota";
  return null;
}
