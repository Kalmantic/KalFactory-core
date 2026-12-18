/** A shell task the user can preview before it runs. */
export interface TerminalProposal {
  phrase: string;
  command: string | null;
  confident: boolean;
  risky: boolean;
  spoken: string;
  explanation: string;
}

export interface TerminalTaskRecord {
  phrase: string;
  command: string;
  at: string;
}

/** Spoken names for the commands people repeat every day. */
export const DEFAULT_VOICE_MACROS: Readonly<Record<string, string>> = {
  status: "git status --short",
  diff: "git diff",
  test: "npm test",
  tests: "npm test",
  install: "npm install",
  branch: "git branch --show-current",
  log: "git log -5 --oneline",
};

// Destructive tools are commands too, so "rm -rf dist" is previewed instead of sent to the model.
const DIRECT_COMMAND =
  /^(git|npm|pnpm|yarn|ls|pwd|cat|head|tail|rg|grep|node|python3?|cargo|make|bun|rm|sudo|chmod|chown|kill|pkill|docker|curl|wget|dd|mv|cp|mkdir)\b/;

const PHRASES: readonly { pattern: RegExp; command: string; explanation: string }[] = [
  {
    pattern: /^(?:the\s+)?(?:git\s+)?status$/,
    command: "git status --short",
    explanation: "Show the working tree",
  },
  {
    pattern: /^(?:the\s+)?(?:git\s+)?diff$/,
    command: "git diff",
    explanation: "Show unstaged changes",
  },
  {
    pattern: /^(?:the\s+)?tests?$/,
    command: "npm test",
    explanation: "Run the project tests",
  },
  {
    pattern: /^(?:the\s+)?(?:dependencies|deps|packages)$/,
    command: "npm install",
    explanation: "Install dependencies",
  },
  {
    pattern: /^(?:my\s+)?(?:current\s+)?branch$/,
    command: "git branch --show-current",
    explanation: "Show the current branch",
  },
  {
    pattern: /^(?:the\s+)?(?:recent\s+)?(?:commits|log)$/,
    command: "git log -5 --oneline",
    explanation: "Show recent commits",
  },
];

const RISKY_COMMAND =
  /\b(rm|sudo|mkfs|chmod|chown|shutdown|reboot|kill|pkill)\b|\bgit\s+(push|reset|clean)\b|\bnpm\s+publish\b|\bdocker\s+(rm|system\s+prune|volume\s+rm)\b|>\s*\/dev\/|\|\s*(sh|bash|zsh)\b|\bdd\b/;

function normalizePhrase(phrase: string): string {
  return phrase
    .trim()
    .replace(/[.?!]+$/g, "")
    .replace(/^(?:please\s+)?(?:run|execute|do|show me|show)\s+/i, "")
    .replace(/^(?:what's|what is)\s+(?:my\s+)?/i, "")
    .trim()
    .toLowerCase();
}

export function isRiskyCommand(command: string): boolean {
  return RISKY_COMMAND.test(command);
}

export function spokenConfirmation(command: string, risky: boolean): string {
  if (risky) {
    return `That command can change or delete things. Run ${command}?`;
  }
  return `Run ${command}?`;
}

export function proposeTerminalCommand(
  phrase: string,
  macros: Readonly<Record<string, string>> = DEFAULT_VOICE_MACROS,
): TerminalProposal {
  const trimmed = phrase.trim();
  const normalized = normalizePhrase(trimmed);
  const macro = macros[normalized];
  const matchedPhrase = PHRASES.find((entry) => entry.pattern.test(normalized));
  const direct = DIRECT_COMMAND.test(trimmed) && !trimmed.includes("\n") ? trimmed : null;
  const command = macro ?? matchedPhrase?.command ?? direct;
  const risky = command ? isRiskyCommand(command) : false;
  return {
    phrase: trimmed,
    command,
    confident: command !== null,
    risky,
    spoken: command ? spokenConfirmation(command, risky) : "I need a clearer terminal task.",
    explanation: matchedPhrase?.explanation ?? (command ? "Run this command" : "No command yet"),
  };
}

/** Composer text whose next Enter is the confirmation, not a silent run. */
export function formatTerminalPreview(proposal: TerminalProposal): string {
  if (!proposal.command) {
    return '# I couldn\'t turn that into one command. Try "run the tests" or "git status".';
  }
  return `# ${proposal.spoken}\n# Enter runs the /go line. Edit it first if this is wrong.\n/go ${proposal.command}`;
}

export function formatGoCommand(command: string): string {
  return `/go ${command}`;
}

export function explainErrorPrompt(detail: string): string {
  const body = detail.trim();
  const quoted = body.length > 0 ? `\n\n${body}` : "";
  return `Explain this error. Quote the important lines, name the likely cause, and give the one next command to try.${quoted}`;
}

export function rememberTerminalTask(
  history: readonly TerminalTaskRecord[],
  task: { phrase: string; command: string },
  at: string,
): TerminalTaskRecord[] {
  return [...history, { phrase: task.phrase, command: task.command, at }];
}

export function lastTerminalTask(
  history: readonly TerminalTaskRecord[],
): TerminalTaskRecord | null {
  return history[history.length - 1] ?? null;
}
