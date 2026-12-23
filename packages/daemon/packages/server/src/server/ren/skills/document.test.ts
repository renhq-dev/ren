import { describe, expect, it } from "vitest";
import { parseSkillDocument } from "./document.js";

describe("parseSkillDocument", () => {
  it("reads folded descriptions and how the skill may run, and strips the front matter", () => {
    const source =
      "---\r\nname: release\r\ndescription: >-\r\n  Cuts a release.\r\n  Use when shipping.\r\ndisable-model-invocation: true\r\n---\r\n\r\n# Release\r\n";
    expect(parseSkillDocument(source)).toEqual({
      name: "release",
      description: "Cuts a release. Use when shipping.",
      modelInvocable: false,
      userInvocable: true,
      body: "# Release",
    });
  });

  it("keeps the fields it can when the front matter isn't valid YAML", () => {
    const source =
      '---\nname: "triage"\ndescription: Use when: a bug report lands\nuser-invocable: false\n---\nSteps';
    expect(parseSkillDocument(source)).toMatchObject({
      name: "triage",
      description: "Use when: a bug report lands",
      modelInvocable: true,
      userInvocable: false,
      body: "Steps",
    });
  });

  it("keeps the whole body after empty front matter", () => {
    expect(parseSkillDocument("---\n---\n# Run this\n\n---\nThen stop.").body).toBe(
      "# Run this\n\n---\nThen stop.",
    );
  });

  it("treats a file without front matter as a plain body", () => {
    expect(parseSkillDocument("# Notes\n\n---\n\nMore")).toMatchObject({
      name: null,
      description: "",
      body: "# Notes\n\n---\n\nMore",
    });
  });
});
