import { createMemo, createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { createProfileOptions } from "./profileOptions";
import { dropDraftOptions, profileDraft, setDraftOption, type EditorDraft } from "./profileEditor";
import { must } from "../../test/assert";

const toggle = (key: string) => ({ type: "toggle", key, label: key });
const tier = (...values: string[]) => ({
  type: "select",
  key: "tier",
  label: "Tier",
  choices: values.map((value) => ({ value, label: value })),
});

let dispose = () => {};

function setup(saved: Record<string, unknown> = {}) {
  const requests: {
    input: unknown;
    settle: (res: unknown) => Promise<void>;
    fail: () => Promise<void>;
  }[] = [];
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve));
  const listControls = (input: unknown) =>
    new Promise((resolve, reject) =>
      requests.push({
        input,
        settle: (res) => (resolve(res), tick()),
        fail: () => (reject(new Error("offline")), tick()),
      }),
    );
  const result = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [editor, setEditor] = createSignal<EditorDraft | null>(
      profileDraft({ id: "p", name: "P", harnessId: "claude", model: "opus", options: saved }),
    );
    const [connected, setConnected] = createSignal(true);
    const target = createMemo(() => {
      const cur = editor();
      return cur?.model ? `${cur.harnessId}/${cur.model}` : null;
    });
    const options = createProfileOptions({
      client: () => ({ harnesses: { listControls } }) as never,
      connected,
      cwd: () => "/ren",
      target,
      onRemovedKeys: (keys) => setEditor((cur) => cur && dropDraftOptions(cur, keys)),
    });
    return {
      options,
      requests,
      editor,
      setConnected: (next: boolean) => {
        setConnected(next);
        flush();
      },
      edit: (update: (cur: EditorDraft) => EditorDraft) => {
        setEditor((cur) => cur && update(cur));
        flush();
      },
      close: () => {
        options.reset();
        setEditor(null);
        flush();
      },
      keys: () => options.available().map((c) => c.key),
    };
  });
  flush();
  return result;
}

describe("createProfileOptions", () => {
  afterEach(() => dispose());

  it("asks for the harness and model in the location, and stays loading until it answers", async () => {
    const { options, requests, keys } = setup();
    expect(requests.map((r) => r.input)).toEqual([{ provider: "claude/opus", cwd: "/ren" }]);
    expect(options.loading()).toBe(true);
    await must(requests[0]).settle({
      controls: [toggle("fast_mode")],
      options: { fast_mode: true },
    });
    expect(options.loading()).toBe(false);
    expect(keys()).toEqual(["fast_mode"]);
    expect(options.defaults()).toEqual({ fast_mode: true });
  });

  it("never asks again for an edit to the name, notes, or options", async () => {
    const { requests, edit } = setup();
    edit((cur) => ({ ...cur, name: "Renamed", notes: "n" }));
    edit((cur) => setDraftOption(cur, "fast_mode", true));
    expect(requests).toHaveLength(1);
  });

  it("keeps a saved option the host doesn't list on the first load", async () => {
    const { requests, editor } = setup({ retired: "x", fast_mode: true });
    await must(requests[0]).settle({ controls: [toggle("fast_mode")] });
    expect(editor()?.options).toEqual({ retired: "x", fast_mode: true });
  });

  it("drops options the previous model offered and the new one doesn't, on a model change", async () => {
    const { requests, editor, edit, keys, options } = setup({ retired: "x" });
    await must(requests[0]).settle({ controls: [toggle("fast_mode"), tier("normal", "flex")] });
    edit((cur) => setDraftOption(setDraftOption(cur, "fast_mode", false), "tier", "flex"));

    edit((cur) => ({ ...cur, model: "sonnet" }));
    expect(keys()).toEqual(["fast_mode", "tier"]);
    expect(options.loading()).toBe(true);
    await must(requests[1]).settle({ controls: [toggle("fast_mode")] });
    expect(editor()?.options).toEqual({ retired: "x", fast_mode: false });
  });

  it("compares against the last successful load when a lookup in between fails", async () => {
    const { requests, editor, edit, options } = setup();
    await must(requests[0]).settle({ controls: [tier("normal", "flex")] });
    edit((cur) => setDraftOption(cur, "tier", "flex"));
    edit((cur) => ({ ...cur, model: "sonnet" }));
    await must(requests[1]).fail();
    expect(options.available()).toEqual([]);
    expect(options.loading()).toBe(false);
    edit((cur) => ({ ...cur, model: "haiku" }));
    await must(requests[2]).settle({ controls: [toggle("fast_mode")] });
    expect(editor()?.options).toEqual({});
  });

  it("keeps the saved options and holds Save when the new model's lookup answers with an error", async () => {
    const { requests, editor, edit, options } = setup();
    await must(requests[0]).settle({ controls: [tier("normal", "flex")] });
    edit((cur) => setDraftOption(cur, "tier", "flex"));
    expect(options.holdsSave(editor()!.options)).toBe(false);
    edit((cur) => ({ ...cur, model: "sonnet" }));
    expect(options.holdsSave(editor()!.options)).toBe(true);
    await must(requests[1]).settle({ controls: [], error: "Unavailable" });
    expect(editor()?.options).toEqual({ tier: "flex" });
    expect(options.error()).toBe("Unavailable");
    expect(options.loading()).toBe(false);
    expect(options.holdsSave(editor()!.options)).toBe(true);
  });

  it("keeps the saved options and holds Save when the lookup rejects, then prunes after a retry succeeds", async () => {
    const { requests, editor, edit, options, keys } = setup();
    await must(requests[0]).settle({ controls: [tier("normal", "flex"), toggle("fast_mode")] });
    edit((cur) => setDraftOption(setDraftOption(cur, "tier", "flex"), "fast_mode", true));
    edit((cur) => ({ ...cur, model: "sonnet" }));
    await must(requests[1]).fail();
    expect(editor()?.options).toEqual({ tier: "flex", fast_mode: true });
    expect(options.error()).toBe("offline");
    expect(options.holdsSave(editor()!.options)).toBe(true);

    options.retry();
    flush();
    expect(requests).toHaveLength(3);
    expect(must(requests[2]).input).toEqual({ provider: "claude/sonnet", cwd: "/ren" });
    expect(options.error()).toBeNull();
    expect(options.loading()).toBe(true);
    await must(requests[2]).settle({ controls: [toggle("fast_mode")] });
    expect(keys()).toEqual(["fast_mode"]);
    expect(editor()?.options).toEqual({ fast_mode: true });
    expect(options.holdsSave(editor()!.options)).toBe(false);
  });

  it("still prunes every carried option when the new model genuinely has none", async () => {
    const { requests, editor, edit, options } = setup();
    await must(requests[0]).settle({ controls: [tier("normal", "flex")] });
    edit((cur) => setDraftOption(cur, "tier", "flex"));
    edit((cur) => ({ ...cur, model: "sonnet" }));
    await must(requests[1]).settle({ controls: [] });
    expect(editor()?.options).toEqual({});
    expect(options.error()).toBeNull();
    expect(options.holdsSave(editor()!.options)).toBe(false);
  });

  it("never holds Save for a draft that carries none of the previous model's options", async () => {
    const { requests, editor, edit, options } = setup({ retired: "x" });
    await must(requests[0]).settle({ controls: [tier("normal", "flex")] });
    edit((cur) => ({ ...cur, model: "sonnet" }));
    await must(requests[1]).fail();
    expect(options.error()).toBe("offline");
    expect(options.holdsSave(editor()!.options)).toBe(false);
    edit((cur) => setDraftOption(cur, "tier", "flex"));
    expect(options.holdsSave(editor()!.options)).toBe(true);
  });

  it("never holds Save for a failed first load, which keeps the saved options as they are", async () => {
    const { requests, editor, options } = setup({ tier: "flex" });
    await must(requests[0]).settle({ error: "Unavailable" });
    expect(editor()?.options).toEqual({ tier: "flex" });
    expect(options.error()).toBe("Unavailable");
    expect(options.holdsSave(editor()!.options)).toBe(false);
  });

  it("ignores a slow reply for a model the user already left", async () => {
    const { requests, editor, edit, keys } = setup({ tier: "flex" });
    await must(requests[0]).settle({ controls: [tier("normal", "flex")] });
    edit((cur) => ({ ...cur, model: "haiku" }));
    edit((cur) => ({ ...cur, model: "sonnet" }));
    await must(requests[2]).settle({ controls: [tier("normal", "flex"), toggle("sonnet")] });
    await must(requests[1]).settle({ controls: [toggle("haiku")] });
    expect(keys()).toEqual(["tier", "sonnet"]);
    expect(editor()?.options).toEqual({ tier: "flex" });
  });

  it("clears the available options on a harness change and forgets the previous keys on reset", async () => {
    const { requests, editor, edit, keys, options } = setup();
    await must(requests[0]).settle({ controls: [toggle("fast_mode")] });
    options.reset();
    flush();
    edit((cur) => ({ ...cur, harnessId: "codex", model: "gpt", options: { fast_mode: true } }));
    expect(keys()).toEqual([]);
    await must(requests[1]).settle({ controls: [toggle("web")] });
    expect(editor()?.options).toEqual({ fast_mode: true });
  });

  it("clears everything when the editor closes, and stays loading while offline", async () => {
    const { requests, close, setConnected, options, edit } = setup();
    setConnected(false);
    expect(requests).toHaveLength(1);
    await must(requests[0]).settle({ controls: [toggle("fast_mode")] });
    expect(options.available()).toEqual([]);
    expect(options.loading()).toBe(true);
    setConnected(true);
    await must(requests[1]).settle({ controls: [toggle("fast_mode")] });
    expect(options.loading()).toBe(false);
    close();
    expect(options.available()).toEqual([]);
    expect(options.loading()).toBe(false);
    edit((cur) => cur);
    expect(requests).toHaveLength(2);
  });
});
