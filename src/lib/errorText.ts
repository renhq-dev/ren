type ErrorTerms = Record<string, string>;

const SDK_TERMS: ErrorTerms = {
  agent: "thread",
  agents: "threads",
  provider: "harness",
  providers: "harnesses",
  workspace: "location",
  workspaces: "locations",
};

const REQUEST_DETAILS = /(?:(?:^|\s+)(?:requestType|code)=\S*)+\s*$/;
const SDK_NOUN = /(^|[^\w./~-])(?:(an?)(\s+))?(agents?|providers?|workspaces?)(?![\w/~-]|\.\w)/gi;

const DIAGNOSTIC_MARKS: readonly RegExp[] = [
  /\bE[A-Z]{2,}[A-Z0-9_]*\b/,
  /\bHTTP \d{3}\b/,
  /\bWebSocket\b/,
  /(?:^|[\s"'`(=:])(?:~|\/[^\s/]+)\/[^\s/]/,
];

export function isDiagnosticText(text: string): boolean {
  return DIAGNOSTIC_MARKS.some((mark) => mark.test(text));
}

function readable(text: unknown): string {
  if (typeof text !== "string") return "";
  return text.replace(REQUEST_DETAILS, "").replace(/\s+/g, " ").trim();
}

function rawText(err: unknown): string {
  if (typeof err === "string") return readable(err);
  if (!err || typeof err !== "object") {
    return typeof err === "number" ||
      typeof err === "boolean" ||
      typeof err === "bigint" ||
      typeof err === "symbol"
      ? readable(String(err))
      : "";
  }
  const { userMessage, message } = err as { userMessage?: unknown; message?: unknown };
  return readable(userMessage) || readable(message);
}

function matchCase(word: string, term: string): string {
  const head = term[0];
  return head && /^[A-Z]/.test(word) ? head.toUpperCase() + term.slice(1) : term;
}

export function errorText(
  err: unknown,
  { fallback = "Something went wrong", terms = {} }: { fallback?: string; terms?: ErrorTerms } = {},
): string {
  const text = rawText(err);
  if (!text) return fallback;
  const names = { ...SDK_TERMS, ...terms };
  return text.replace(
    SDK_NOUN,
    (
      _match,
      before: string,
      article: string | undefined = "",
      gap: string | undefined = "",
      word: string,
    ) => {
      const term = matchCase(word, names[word.toLowerCase()] ?? word);
      if (!article) return before + term;
      return before + matchCase(article, /^[aeiou]/i.test(term) ? "an" : "a") + gap + term;
    },
  );
}
