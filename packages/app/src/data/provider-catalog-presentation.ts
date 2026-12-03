import type { AcpProviderCatalogEntry } from "./acp-provider-catalog";

export type ProviderCatalogPresentationEntry =
  | { kind: "acp"; entry: AcpProviderCatalogEntry }
  | {
      kind: "external";
      entry: { id: string; title: string; description: string; installLink: string };
    };

const EXTERNAL_PLATFORMS: ProviderCatalogPresentationEntry[] = [
  {
    kind: "external",
    entry: {
      id: "humanlayer",
      title: "HumanLayer",
      description:
        "Collaborative coding workspace and cloud. ACP integration is not available here.",
      installLink: "https://www.humanlayer.dev/",
    },
  },
  {
    kind: "external",
    entry: {
      id: "muse-code",
      title: "Muse Code",
      description:
        "Meta's coding agent offers experimental ACP support; this catalog does not configure it.",
      installLink: "https://dev.meta.ai/lp/muse-code",
    },
  },
];

// Editorial ordering, not measured market share. Keep installation metadata separate.
const PLATFORM_ORDER = ["factory-droid", "devin", "humanlayer", "muse-code"];
const POPULAR_ORDER = [
  "cursor",
  "gemini",
  "cline",
  "auggie",
  "kilo",
  "qwen-code",
  "kiro",
  "goose",
  "amp-acp",
  "mistral-vibe",
  "junie",
  "kimi",
];
const MORE_ORDER = [
  "hermes",
  "grok",
  "qoder",
  "traecli",
  "codebuddy-code",
  "cortex-code",
  "poolside",
  "deepagents",
  "fast-agent",
  "autohand",
  "vtcode",
  "stakpak",
  "codewhale",
  "agoragentic-acp",
  "glm-acp-agent",
  "minion-code",
  "nova",
  "corust-agent",
  "crow-cli",
  "dimcode",
  "dirac",
  "sigit",
];

export function providerCatalogGroups(
  entries: readonly AcpProviderCatalogEntry[],
  installed: ReadonlySet<string>,
  query: string,
) {
  const normalized = query.trim().toLowerCase();
  const catalogIds = new Set(entries.map((entry) => entry.id));
  const available: ProviderCatalogPresentationEntry[] = [
    ...entries
      .filter((entry) => !installed.has(entry.id))
      .map((entry) => ({ kind: "acp" as const, entry })),
    ...EXTERNAL_PLATFORMS.filter(({ entry }) => !catalogIds.has(entry.id)),
  ].filter(({ entry }) =>
    [entry.id, entry.title, entry.description].some((text) =>
      text.toLowerCase().includes(normalized),
    ),
  );
  return (["platforms", "popular", "more"] as const)
    .map((id) => {
      const orders = { platforms: PLATFORM_ORDER, popular: POPULAR_ORDER, more: MORE_ORDER };
      const order = orders[id];
      return {
        id,
        entries: available
          .filter(({ entry }) => {
            if (id === "platforms") return PLATFORM_ORDER.includes(entry.id);
            if (id === "popular") return POPULAR_ORDER.includes(entry.id);
            return !PLATFORM_ORDER.includes(entry.id) && !POPULAR_ORDER.includes(entry.id);
          })
          .sort((a, b) => {
            const rank = (value: string) => {
              const index = order.indexOf(value);
              return index < 0 ? order.length : index;
            };
            return (
              rank(a.entry.id) - rank(b.entry.id) ||
              a.entry.title.localeCompare(b.entry.title) ||
              a.entry.id.localeCompare(b.entry.id)
            );
          }),
      };
    })
    .filter((group) => group.entries.length > 0);
}
