import { describe, expect, it } from "vitest";
import { allCopy, collectCopy, type Copy } from "./copyCorpus";
import {
  englishCatalogCopy,
  extractCatalogEntries,
  type CatalogCopyEntry,
} from "./lib/catalogCopy";
import { THREAD_STATUS_KEYS } from "../../lib/daemon/threads";
import { catalog as enCatalog } from "virtual:ren-i18n/en";

const BANNED: readonly [term: RegExp, use: string][] = [
  [/\bagents?\b/i, "Thread, or Subagent"],
  [/\b(conversations?|chats?)\b/i, "Thread or messages"],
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
  [
    /\b(grouped\s+by|moves\s+up\s+a|shares\s+this|same|containing|config|root|working|project|clone|file)\s+folders?\b|\bfolder paths?\b/i,
    "Directory (for filesystem paths)",
  ],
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
  [/(?<!\bleft |\bright )\bsidebars?\b/i, "Left sidebar or Right sidebar"],
  [/\bvoice\s+settings\b/i, "Dictation settings"],
  [/\bren\s+hosts?\b/i, "ren server or Host"],
  [/\bscheduled\s+jobs?\b/i, "Schedule"],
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

const findLeaks = (copy: readonly Pick<Copy, "text" | "line">[]) =>
  copy.flatMap(({ text, line }) =>
    BANNED.filter(([term]) => term.test(text)).map(([, use]) => ({ text, line, use })),
  );

const CATALOG_TERMS: readonly [key: RegExp, term: RegExp, use: string][] = [
  [
    /^(git|locations|threads\.actions\.forkDetail|composer\.location|timeline\.preview|ui\.locationForm|settings\.projects)\./,
    /\bfolders?\b/i,
    "Directory",
  ],
  [/^timeline\.workflow\./, /\bsteps?\b/i, "Stage or Subagent"],
  [/^ui\.mediaViewer\./, /\bpreviews?\b/i, "Media viewer"],
  [
    /^(whatsNew|sidebar\.update|ui\.releaseNotes|platform\.updates)\./,
    /\brelease notes\b/i,
    "What's new",
  ],
  [/^settings\.harnesses\./, /\brules\b/i, "Instructions"],
];

const findCatalogLeaks = (entries: readonly CatalogCopyEntry[]) =>
  entries.flatMap(({ file, key, text }) =>
    ALLOWED_CATALOG.some((entry) => entry.file === file && entry.key === key && entry.text === text)
      ? []
      : [
          ...BANNED.filter(([term]) => term.test(text)).map(([, use]) => use),
          ...CATALOG_TERMS.filter(([scope, term]) => scope.test(key) && term.test(text)).map(
            ([, , use]) => use,
          ),
        ].map((use) => `${file} (${key}) ${JSON.stringify(text)}, use ${use}`),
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

  it.each([
    ["settings.audio", "Read voice settings", "Read dictation settings"],
    ["platform.install", "Downloading ren host", "Downloading ren server"],
    ["platform.install", "ren hosts", "Remote hosts"],
    ["platform.updates.count", "1 scheduled job", "1 schedule"],
    ["platform.updates.count", "2 scheduled jobs", "2 schedules"],
    ["threads.actions.forkDetail.turn", "Copy this chat", "Copy these messages"],
    ["thread.title", "Recent chats", "Recent threads"],
    ["interaction.row", "Click a sidebar row", "Click a left sidebar row"],
    ["timeline.tool", "Reading sidebar", "Reading right sidebar"],
    ["settings.hosts", "Manage sidebar folders", "Manage left sidebar folders"],
    ["threads.actions.forkDetail.location", "Share a folder", "Share a directory"],
    ["git.files", "In this folder", "In this directory"],
    ["interaction.files", "Grouped by folder", "Grouped by directory"],
    ["timeline.workflow.progress", "3 steps", "3 stages"],
    ["ui.mediaViewer.label", "Video preview", "Media viewer"],
    ["whatsNew.action", "Release notes", "What's new"],
    ["settings.harnesses.share", "Share rules", "Share instructions"],
  ])("rejects %s copy %j and accepts its replacement", (key, bad, good) => {
    const leaks = (text: string) =>
      findCatalogLeaks(extractCatalogEntries("planted.json", { [key]: text }));
    expect(leaks(bad)).not.toEqual([]);
    expect(leaks(good)).toEqual([]);
  });

  it("allows sidebar groups, file previews and timeline steps in their own contexts", () => {
    expect(
      findCatalogLeaks(
        extractCatalogEntries("planted.json", {
          "sidebar.folder.action": "New folder",
          "timeline.preview.name": "File preview",
          "timeline.steps.label": "Steps",
          "interaction.resize": "Resize left or right sidebar",
        }),
      ),
    ).toEqual([]);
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
