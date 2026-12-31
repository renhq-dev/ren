import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createArmConfirm } from "../../lib/interaction/confirm";
import type { EditorDraft } from "../../lib/settings/profileEditor";
import type { ProfileOption, ProfileOptions } from "../../lib/settings/profileOptions";
import { stubMatchMedia } from "../../test/domStubs";
import { ProfileEditor } from "./ProfileEditor";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

describe("ProfileEditor", () => {
  it("keeps Notes and Instructions above async harness options when controls resolve or fail", () => {
    const snapshot = {
      name: "Review",
      provider: "claude",
      model: "",
      thinkingOptionId: "",
      permissionId: "",
      options: {},
      notes: "",
      systemPrompt: "",
    };
    const [draft, setDraft] = createSignal<EditorDraft>({
      original: null,
      initial: snapshot,
      ...snapshot,
    });
    const [available, setAvailable] = createSignal<ProfileOption[]>([]);
    const [error, setError] = createSignal<string | null>(null);
    const [loading, setLoading] = createSignal(true);

    const harnessOptions: ProfileOptions = {
      available,
      defaults: () => ({}),
      loading,
      error,
      retry: () => 0,
      reset: () => {},
      holdsSave: () => false,
    };

    dispose = render(() => {
      const deleteConfirm = createArmConfirm({
        targetKey: () => null,
        onConfirm: () => {},
      });
      return (
        <ProfileEditor
          draft={draft}
          harnessCatalog={[
            {
              provider: "claude",
              label: "Claude Code",
              models: [{ id: "opus", label: "Opus", isDefault: true, thinkingOptions: [] }],
              modes: [],
            },
          ]}
          harnessOptions={harnessOptions}
          canMutate
          saving={false}
          savePending={false}
          deleting={false}
          deletePending={false}
          deleteConfirm={deleteConfirm}
          discardConfirm={null}
          onEdit={(update) => setDraft(update)}
          onSave={() => Promise.resolve()}
          onCancel={() => {}}
        />
      );
    }, document.body);

    const notes = document.querySelector<HTMLTextAreaElement>("#profile-notes")!;
    const prompt = document.querySelector<HTMLTextAreaElement>("#profile-prompt")!;
    expect(notes).not.toBeNull();
    expect(prompt).not.toBeNull();

    setLoading(false);
    setAvailable([
      {
        key: "fast",
        label: "Fast mode",
        description: "Prefer faster responses",
        type: "toggle",
        defaultValue: false,
      },
    ]);
    flush();

    const optionSwitch = document.querySelector<HTMLElement>(
      '[role="switch"][aria-label="Fast mode"]',
    )!;
    expect(optionSwitch).not.toBeNull();
    expect(Boolean(notes.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(
      true,
    );
    expect(
      Boolean(prompt.compareDocumentPosition(optionSwitch) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    setAvailable([]);
    setError("Timed out");
    flush();
    const errorAlert = document.querySelector<HTMLElement>('[role="alert"]')!;
    expect(errorAlert.textContent).toContain("Timed out");
    expect(
      Boolean(prompt.compareDocumentPosition(errorAlert) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
  });
});
