import { describe, expect, it } from "vitest";
import { allCopy, collectCopy, type Copy } from "./copyCorpus";
import { THREAD_STATUS_LABELS } from "../../lib/daemon/threads";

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
    file: "src/lib/shell/quickSwitcher.ts",
    text: "Cron",
    reason: "Quick switcher keyword that finds Schedules, and is never shown",
  },
  {
    file: "src/lib/shell/quickSwitcher.ts",
    text: "Details",
    reason: "Quick switcher keyword that finds Right sidebar, and is never shown",
  },
  {
    file: "src/lib/interaction/overlay.ts",
    text: "button, input, select, textarea, a[href], [tabindex], video[controls], audio[controls], iframe",
    reason: "The selector for focusable elements, and is never shown",
  },
  {
    file: "src/components/settings/AboutView.tsx",
    text: "ren server is based on Paseo, © Paseo contributors, Apache License 2.0",
    reason: "Credits the Apache-2.0 project ren server is built from in Settings › About",
  },
  {
    file: "src/lib/settings/scheduleCron.ts",
    text: "Custom cron",
    reason: "Names the expression syntax a schedule uses, not the schedule itself",
  },
  {
    file: "src/components/ui/ApiKeyForm.tsx",
    text: "Create a key in Claude Console",
    reason:
      "Names Anthropic's Claude Console website where users create an API key, never a Terminal",
  },
  {
    file: "src/components/design/SetupSpecimens.tsx",
    text: "pnpm run build:daemon",
    reason: "Repo package script shown in a worktree setup log specimen",
  },
  {
    file: "src/components/design/ChromeSection.tsx",
    text: "/Users/sam/.ren-daemon/worktrees/ren/{}",
    reason: "Specimen filesystem path, not UI terminology",
  },
];

const findLeaks = (copy: readonly Copy[]) =>
  copy.flatMap(({ text, line }) =>
    BANNED.filter(([term]) => term.test(text)).map(([, use]) => ({ text, line, use })),
  );

const isAllowed = (file: string, text: string) =>
  ALLOWED.some((entry) => entry.file === file && entry.text === text);

describe("user-facing terminology", () => {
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

  it("names every thread status with the word its code uses", () => {
    expect(
      Object.entries(THREAD_STATUS_LABELS),
      "Keep THREAD_STATUS_LABELS aligned 1:1 with ThreadStatusKind in src/lib/threads/threads.ts (needs_input -> 'needs input', failed, working, waiting, finished, idle)",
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
  });

  it("allows an exception only in the file that owns it", () => {
    const [heading] = collectCopy(
      "planted.tsx",
      "<h1>ren server is based on Paseo, © Paseo contributors, Apache License 2.0</h1>",
    );
    if (!heading) throw new Error("Expected heading copy");
    expect(heading.text).toBe(
      "ren server is based on Paseo, © Paseo contributors, Apache License 2.0",
    );
    expect(isAllowed("src/components/planted.tsx", heading.text)).toBe(false);
    expect(isAllowed("src/components/settings/AboutView.tsx", heading.text)).toBe(true);
    expect(findLeaks([heading])).toHaveLength(1);
  });
});
