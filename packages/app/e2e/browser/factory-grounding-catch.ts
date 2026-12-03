export interface FactoryGroundingCatch {
  makerProvider?: string;
  checkerProvider?: string;
  bindingEvidence?: string;
  summary?: string;
}

export interface FactoryGroundingChain {
  makerProvider?: string;
  checkerProvider?: string;
  bindingEvidence?: string;
  independence?: string;
  verdict?: string;
}

export interface FactoryGroundingPair {
  makerProvider: string;
  checkerProvider: string;
}

export interface FactoryGroundingReport {
  catches?: readonly FactoryGroundingCatch[];
  chains?: readonly FactoryGroundingChain[];
}

export function isFactoryGroundingCatch(
  caught: FactoryGroundingCatch,
  expected: FactoryGroundingPair,
): boolean {
  const summary = caught.summary ?? "";
  return (
    caught.bindingEvidence === "resolved" &&
    caught.makerProvider === expected.makerProvider &&
    caught.checkerProvider === expected.checkerProvider &&
    /Factory|OpenFactory|Young Serif|Lemon|Tangerine|generic|template/i.test(summary) &&
    /brief|brand|research|source|ground/i.test(summary)
  );
}

export function hasFactoryGroundingEvidence(
  report: FactoryGroundingReport | null | undefined,
  expected: FactoryGroundingPair,
): boolean {
  const caught = report?.catches?.some((item) => isFactoryGroundingCatch(item, expected)) ?? false;
  if (!caught) return false;
  return (
    report?.chains?.some(
      (chain) =>
        chain.bindingEvidence === "resolved" &&
        chain.makerProvider === expected.makerProvider &&
        chain.checkerProvider === expected.checkerProvider &&
        chain.independence === "independent" &&
        chain.verdict === "reject",
    ) ?? false
  );
}
