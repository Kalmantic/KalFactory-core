export function normalizedReviewedText(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/[`*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
