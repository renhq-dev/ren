import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { must } from "../../test/assert";
import type { Thread } from "../../lib/daemon/domain";
import type { SkillEntry } from "../../lib/composer/skills";
import { findRowRanges } from "../../lib/timeline/searchHighlight";
import { buildSearchPattern } from "../../lib/timeline/timelineSearch";
import { TimelineRow } from "./TimelineRow";
import styles from "./TimelineRow.module.css";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

const THREAD = {
  id: "b71e0a44-0000-4000-8000-000000000001",
  title: "Token audit",
  provider: "codex",
  status: "idle",
  cwd: "/Users/sam/ren",
} as unknown as Thread;

const SKILLS: SkillEntry[] = [
  { name: "review", description: "Review diff", argumentHint: "", kind: "command" },
  { name: "my-yeet", description: "Commit and push", argumentHint: "", kind: "skill" },
];

describe("sent slash tokens in TimelineRow", () => {
  it("renders neutral slash pills with a split / prefix alongside @mentions and plain paths", () => {
    dispose = render(
      () => (
        <TimelineRow
          item={{
            key: "m-mixed",
            type: "user_message",
            text: `/review [@Token audit](thread://${THREAD.id}) then /my-yeet on /Users/sam/ren`,
            messageId: "m-mixed",
          }}
          threads={[THREAD]}
          skills={SKILLS}
        />
      ),
      document.body,
    );

    const pills = [...document.querySelectorAll(`.${styles.slashToken}`)];
    expect(pills).toHaveLength(2);
    for (const pill of pills) {
      expect(pill.tagName).toBe("SPAN");
      expect(pill.className).toBe(styles.slashToken);
      const prefix = pill.querySelector(`.${styles.slashPrefix}`);
      expect(prefix?.tagName).toBe("SPAN");
      expect(prefix?.textContent).toBe("/");
    }
    expect(pills.map((pill) => pill.textContent)).toEqual(["/review", "/my-yeet"]);

    const mention = document.querySelector<HTMLButtonElement>(
      `button[data-thread-id="${THREAD.id}"]`,
    );
    expect(mention?.textContent).toBe("@Token audit");
    expect(mention?.classList.contains(must(styles.slashToken, "styles.slashToken"))).toBe(false);

    const userText = document.querySelector("[data-search-text]");
    expect(userText?.textContent).toBe("/review @Token audit then /my-yeet on /Users/sam/ren");
  });

  it("renders a bare leading command without cached skills and matches search ranges across /", () => {
    dispose = render(
      () => (
        <TimelineRow
          item={{
            key: "m-bare",
            type: "user_message",
            text: "/compact",
            messageId: "m-bare",
          }}
        />
      ),
      document.body,
    );

    const pills = [...document.querySelectorAll(`.${styles.slashToken}`)];
    expect(pills).toHaveLength(1);
    expect(pills[0]?.className).toBe(styles.slashToken);
    expect(pills[0]?.querySelector(`.${styles.slashPrefix}`)?.textContent).toBe("/");
    expect(pills[0]?.textContent).toBe("/compact");

    const full = findRowRanges(document.body, buildSearchPattern("/compact")!);
    expect(full.map((range) => range.toString())).toEqual(["/compact"]);
    const nameOnly = findRowRanges(document.body, buildSearchPattern("compact")!);
    expect(nameOnly.map((range) => range.toString())).toEqual(["compact"]);
  });

  it("keeps in-thread search ranges intact across the split / prefix for inline skills", () => {
    dispose = render(
      () => (
        <TimelineRow
          item={{
            key: "m-search",
            type: "user_message",
            text: "Ship with /my-yeet once green",
            messageId: "m-search",
          }}
          skills={SKILLS}
        />
      ),
      document.body,
    );

    const full = findRowRanges(document.body, buildSearchPattern("/my-yeet")!);
    expect(full.map((range) => range.toString())).toEqual(["/my-yeet"]);
    const nameOnly = findRowRanges(document.body, buildSearchPattern("my-yeet")!);
    expect(nameOnly.map((range) => range.toString())).toEqual(["my-yeet"]);
  });
});
