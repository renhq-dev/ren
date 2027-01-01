import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { allCopy, collectCopy, type Copy } from "./copyCorpus";
import { THREAD_STATUS_KEYS } from "../../lib/daemon/threads";
import { catalog as enCatalog } from "virtual:ren-i18n/en";

const EN_CATALOG_DIR = path.resolve(import.meta.dirname, "../../lib/i18n/catalogs/en");

const BANNED: readonly [term: RegExp, use: string][] = [
  [/\bagents?\b/i, "Thread, or Subagent"],
  [/\bconversations?\b/i, "Thread"],
  [/\b(child|children|parents?)\b/i, "Subagent, or Back to <title>"],
  [/\bproviders?\b/i, "Harness"],
  [/\befforts?\b/i, "Reasoning"],
  [/\bmodes?\b/i, "Permissions"],
  [/\bcontrols\b/i, "Options"],
  [/\bpresets?\b/i, "Profile"],
  [/\b(workspaces?|destinations?)\b/i, "Location, Worktree, Main checkout, or Directory"],
  [/\bwork[ -]trees?\b/i, "Worktree"],
  [/\b(pty|shells?|consoles?)\b/i, "Terminal"],
  [/\b(crons?|automations?)\b/i, "Schedule"],
  [/^commands$|\b(insert|slash) commands?\b|\/ (for )?commands?\b/i, "Skill"],
  [/\bPaseo\b/, "ren, or no product name"],
  [/\b(work|personal)\s+accounts?\b/i, "Default account or Alternate account"],
  [/\bpersonal\s+claude\b/i, "default Claude Code account"],
  [/\bextended\s+accounts?\b/i, "Alternate account"],
  [/\bextra\s+accounts?\b/i, "Alternate account"],
  [
    /\b(toggle|open|close|resize|focus)\s+details\b/i,
    "Toggle/Open/Close/Resize/Focus right sidebar",
  ],
  [/^details$/i, "Right sidebar (or a specific noun)"],
  [/\bfocus\s+message\b/i, "Focus composer"],
  [/\b(grouped\s+by|moves\s+up\s+a)\s+folder\b/i, "Directory (for filesystem paths)"],
  [
    /\b(apply|applying)\s+updated\s+settings\b/i,
    "Send with new settings, Updating settings…, or New settings on next message",
  ],
  [/\bfailed\s+to\b/i, "Couldn't"],
  [/\bthis\s+host\b/i, "Primary host, the selected host's label, or drop the qualifier"],
  [/\bother\s+hosts\b/i, "Remote hosts"],
  [/\b(AMOLED|Amoled)\b/, "Black"],
  [/\bcommand\s+palette\b/i, "Quick switcher"],
  [/\bghost\s+text\b/i, "Suggested reply"],
  [
    /\b(toggle|open|close|resize)\s+sidebar\b/i,
    "Toggle/Open/Close/Resize left sidebar or right sidebar",
  ],
  [/\bweb servers?\b/i, "ren server, or Host"],
  [/\blocal servers?\b/i, "ren server, or Host"],
  [/\bdaemons?\b/i, "ren server, Host, or Background service"],
  [/\bserver id\b/i, "Host ID"],
];

const ALLOWED: readonly { file: string; text: string; reason: string }[] = [
  {
    file: "src/lib/threads/threadActions.ts",
    text: "is not in the tracked conversation",
    reason: "Matches the daemon's error text so ren can replace it, and is never shown",
  },
  {
    file: "src/lib/interaction/overlay.ts",
    text: "button, input, select, textarea, a[href], [tabindex], video[controls], audio[controls], iframe",
    reason: "The selector for focusable elements, and is never shown",
  },
];

const ALLOWED_CATALOG: readonly { file: string; key: string; text: string; reason: string }[] = [
  {
    file: "src/lib/i18n/catalogs/en/platform.json",
    key: "platform.setup.chooseHost",
    text: "Where should agents run?",
    reason: "Mac setup asks where coding agents execute before any threads exist",
  },
  {
    file: "src/lib/i18n/catalogs/en/schedules.json",
    key: "schedules.preset.custom",
    text: "Custom cron",
    reason: "Names the expression syntax a schedule uses, not the schedule itself",
  },
  {
    file: "src/lib/i18n/catalogs/en/ui.json",
    key: "ui.apiKeyForm.createClaudeKey",
    text: "Create a key in Claude Console",
    reason:
      "Names Anthropic's Claude Console website where users create an API key, never a Terminal",
  },
  {
    file: "src/lib/i18n/catalogs/en/settings.json",
    key: "settings.about.paseoCredit",
    text: "ren server is based on Paseo, © Paseo contributors, Apache License 2.0",
    reason: "Credits the Apache-2.0 project ren server is built from in Settings › About",
  },
];

interface CatalogCopyEntry {
  readonly file: string;
  readonly key: string;
  readonly text: string;
}

function stripRichTags(text: string): string {
  return text.replace(/<\/?[a-z][a-zA-Z0-9_]*>/g, "");
}

function extractCatalogEntries(file: string, parsed: Record<string, unknown>): CatalogCopyEntry[] {
  const entries: CatalogCopyEntry[] = [];
  for (const [key, raw] of Object.entries(parsed)) {
    if (typeof raw === "string") {
      entries.push({ file, key, text: stripRichTags(raw) });
      continue;
    }
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.message === "string") {
      entries.push({ file, key, text: stripRichTags(record.message) });
    }
    if (record.plural && typeof record.plural === "object") {
      for (const [branch, text] of Object.entries(record.plural as Record<string, unknown>)) {
        if (typeof text === "string") {
          entries.push({ file, key: `${key}[${branch}]`, text: stripRichTags(text) });
        }
      }
    }
  }
  return entries;
}

const englishCatalogCopy: readonly CatalogCopyEntry[] = readdirSync(EN_CATALOG_DIR)
  .filter((name) => name.endsWith(".json"))
  .sort((a, b) => a.localeCompare(b))
  .flatMap((name) => {
    const file = `src/lib/i18n/catalogs/en/${name}`;
    const parsed = JSON.parse(readFileSync(path.join(EN_CATALOG_DIR, name), "utf8")) as Record<
      string,
      unknown
    >;
    return extractCatalogEntries(file, parsed);
  });

const findLeaks = (copy: readonly Pick<Copy, "text" | "line">[]) =>
  copy.flatMap(({ text, line }) =>
    BANNED.filter(([term]) => term.test(text)).map(([, use]) => ({ text, line, use })),
  );

const findCatalogLeaks = (entries: readonly CatalogCopyEntry[]) =>
  entries.flatMap(({ file, key, text }) =>
    ALLOWED_CATALOG.some((entry) => entry.file === file && entry.key === key && entry.text === text)
      ? []
      : BANNED.filter(([term]) => term.test(text)).map(
          ([, use]) => `${file} (${key}) ${JSON.stringify(text)}, use ${use}`,
        ),
  );

const BANNED_PUNCTUATION = /[·•—]|\.\.\./;

const findCatalogPunctuationLeaks = (entries: readonly CatalogCopyEntry[]) =>
  entries.flatMap(({ file, key, text }) =>
    BANNED_PUNCTUATION.test(text)
      ? [
          `${file} (${key}) ${JSON.stringify(text)} uses disallowed punctuation (no mid dots, bullets, em dashes, or ...)`,
        ]
      : [],
  );

const isAllowed = (file: string, text: string) =>
  ALLOWED.some((entry) => entry.file === file && entry.text === text);

describe("user-facing terminology", () => {
  it("checks visible fallback text, labels and nested JSX inside technical props", () => {
    const copy = collectCopy(
      "planted.tsx",
      [
        'const caption = () => "agent";',
        "const view = <Row label={caption()} icon={<svg><title>Workspace</title></svg>} />;",
        'function message() { return reason ?? "Failed to connect"; }',
      ].join("\n"),
    );
    expect(findLeaks(copy).map(({ text }) => text)).toEqual([
      "agent",
      "Workspace",
      "Failed to connect",
    ]);
  });

  it("uses only the terms from docs/TERMINOLOGY.md", () => {
    const leaks = allCopy.flatMap(({ file, ...copy }) =>
      isAllowed(file, copy.text)
        ? []
        : findLeaks([copy]).map(
            ({ text, line, use }) => `${file}:${line} ${JSON.stringify(text)}, use ${use}`,
          ),
    );
    expect(
      leaks,
      "Replace banned terms with canonical UI terms from docs/TERMINOLOGY.md (each entry below names its replacement)",
    ).toEqual([]);
  });

  it("validates English i18n catalog messages against docs/TERMINOLOGY.md", () => {
    expect(englishCatalogCopy.length).toBeGreaterThan(0);
    expect(
      findCatalogLeaks(englishCatalogCopy),
      "Replace banned terms in src/lib/i18n/catalogs/en/*.json with canonical UI terms from docs/TERMINOLOGY.md",
    ).toEqual([]);

    const planted = extractCatalogEntries("src/lib/i18n/catalogs/en/planted.json", {
      "planted.error": "Failed to connect to the daemon.",
      "planted.rich": {
        rich: true,
        message: "Open <docs>command palette</docs>.",
      },
      "planted.plural": {
        plural: {
          one: "{count} agent",
          other: "{count} agents",
        },
      },
    });
    expect(findCatalogLeaks(planted)).toEqual([
      'src/lib/i18n/catalogs/en/planted.json (planted.error) "Failed to connect to the daemon.", use Couldn\'t',
      'src/lib/i18n/catalogs/en/planted.json (planted.error) "Failed to connect to the daemon.", use ren server, Host, or Background service',
      'src/lib/i18n/catalogs/en/planted.json (planted.rich) "Open command palette.", use Quick switcher',
      'src/lib/i18n/catalogs/en/planted.json (planted.plural[one]) "{count} agent", use Thread, or Subagent',
      'src/lib/i18n/catalogs/en/planted.json (planted.plural[other]) "{count} agents", use Thread, or Subagent',
    ]);
  });

  it("enforces docs/TERMINOLOGY.md punctuation rules on English i18n catalogs", () => {
    expect(
      findCatalogPunctuationLeaks(englishCatalogCopy),
      "Use en dashes (–) and real ellipses (…) instead of mid dots (·), bullets (•), em dashes (—), or three periods (...)",
    ).toEqual([]);

    const planted = extractCatalogEntries("src/lib/i18n/catalogs/en/planted.json", {
      "planted.middot": "Host · v1",
      "planted.bullet": "Host • v1",
      "planted.emdash": "Host — v1",
      "planted.dots": "Loading...",
      "planted.ok": "Host – v1…",
    });
    expect(findCatalogPunctuationLeaks(planted)).toHaveLength(4);
  });

  it("names every thread status with the word its code uses", () => {
    expect(
      Object.entries(THREAD_STATUS_KEYS).map(([kind, key]) => [kind, enCatalog[key]]),
      "Keep THREAD_STATUS_KEYS aligned 1:1 with ThreadStatusKind in src/lib/daemon/threads.ts (needs_input -> 'needs input', failed, working, waiting, finished, idle)",
    ).toEqual([
      ["needs_input", "needs input"],
      ["failed", "failed"],
      ["working", "working"],
      ["waiting", "waiting"],
      ["finished", "finished"],
      ["idle", "idle"],
    ]);
  });

  it("has no unused exceptions", () => {
    const used = new Set(allCopy.map(({ file, text }) => `${file}\n${text}`));
    expect(
      ALLOWED.filter(({ file, text }) => !used.has(`${file}\n${text}`)),
      "Remove unused entries from ALLOWED in src/test/contracts/terminology.test.ts",
    ).toEqual([]);
    const usedCatalog = new Set(
      englishCatalogCopy.map(({ file, key, text }) => `${file}\n${key}\n${text}`),
    );
    expect(
      ALLOWED_CATALOG.filter(({ file, key, text }) => !usedCatalog.has(`${file}\n${key}\n${text}`)),
      "Remove unused entries from ALLOWED_CATALOG in src/test/contracts/terminology.test.ts",
    ).toEqual([]);
  });

  it("allows an exception only in the file that owns it", () => {
    const [raw] = collectCopy("planted.ts", 'const msg = "is not in the tracked conversation";');
    if (!raw) throw new Error("Expected copy entry");
    expect(raw.text).toBe("is not in the tracked conversation");
    expect(isAllowed("src/lib/planted.ts", raw.text)).toBe(false);
    expect(isAllowed("src/lib/threads/threadActions.ts", raw.text)).toBe(true);
    expect(findLeaks([raw])).toHaveLength(1);
    expect(
      findCatalogLeaks([
        {
          file: "src/lib/i18n/catalogs/en/other.json",
          key: "settings.about.paseoCredit",
          text: "ren server is based on Paseo, © Paseo contributors, Apache License 2.0",
        },
      ]),
    ).toHaveLength(1);
    expect(
      findCatalogLeaks([
        {
          file: "src/lib/i18n/catalogs/en/settings.json",
          key: "settings.about.paseoCredit",
          text: "ren server is based on Paseo, © Paseo contributors, Apache License 2.0",
        },
      ]),
    ).toEqual([]);
  });
});
