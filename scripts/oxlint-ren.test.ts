import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { focusManagedTags, overrideProblems } from "./lib/oxlint-coverage";
import { importAliases, keyedRemount } from "./lib/oxlint-jsx.mjs";
import { parseModule, walk } from "./lib/ast.mjs";
import type { AstNode } from "../src/test/ast";
import { RuleTester } from "oxlint/plugins-dev";
import { describe, it, expect } from "vitest";
import ren from "./oxlint-ren.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const filename = "src/components/Picker.tsx";
const tester = new RuleTester();
tester.run("ren/solid-reactivity", ren.rules["solid-reactivity"], {
  valid: [
    { filename, code: `const options = [{id: 1}, {id: 2}] as const; <For each={options} />` },
    { filename, code: `<For each={Object.freeze(["ok"])} />` },
    { filename, code: `<For keyed={false} each={rows()} />` },
    { filename, code: `<For keyed={(item) => item.id} each={rows()} />` },
    { filename, code: `const key = (item) => item.id; <For keyed={key} each={rows()} />` },
    { filename, code: `<Keyed><Button style={stable} /></Keyed>; <Button style={{color}} />` },
    { filename, code: `createMemo(() => ({ icon: () => <Icon /> }));` },
    { filename, code: `createMemo(() => { const render = () => <Icon />; return render; })` },
    { filename, code: `<For keyed={false} each={rows()}>{() => <button style={{color}} />}</For>` },
    { filename: "src/components/design/Examples.tsx", code: `<For each={rows()} />` },
    { filename: "src/components/Picker.test.tsx", code: `<For each={rows()} />` },
    {
      filename,
      code: `function f() { let anchor: object | null = null; const ensure = () => (anchor ??= {}); onSettled(() => { ensure(); }); createEffect(() => x(), () => ensure()); }`,
    },
    {
      filename,
      code: `function f() { let settled = false; onSettled(() => { settled = true; return () => { settled = false; }; }); onCleanup(() => { void settled; }); }`,
    },
    {
      filename,
      code: `function f() { let sizes: (() => void) | undefined; onSettled(() => { sizes = () => {}; return () => sizes?.(); }); }`,
    },
    {
      filename,
      code: `function f() { let dirty = false; const onClick = () => onSettled(() => { dirty = true; }); createEffect(() => open(), () => { if (dirty) dirty = false; }); return onClick; }`,
    },
    {
      filename,
      code: `function f() { let anchor: object | null = null; const ensure = () => (anchor ??= {}); onSettled(ensure); createEffect(() => x(), () => ensure()); }`,
    },
    {
      filename,
      code: `function f() { let disposed = false; onSettled(() => () => { disposed = true; }); createEffect(() => x(), () => { if (!disposed) work(); }); }`,
    },
    { filename, code: `function f() { createEffect(() => x(), () => {}); }` },
    {
      filename: "src/components/View.tsx",
      code: `function View(props) { onSettled(() => { props.handleRef?.({}); return () => props.handleRef?.(null); }); return <div />; }`,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const a = createStoreA(); const b = createStoreB({ value: () => a.value() }); return b; }`,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const a = createMemo(() => ({ onSelect: () => selectTab("index") })); const selectTab = (tab) => tab; return a; }`,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const a = createMemo(() => () => formatId(1)); const formatId = (id) => String(id); return a; }`,
    },
  ],
  invalid: [
    {
      filename: "src/Rows.tsx",
      code: `import {For as Each} from "solid-js";
    const render = () => <Each each={items()} />; export function Items() { return show(render); }`,
      errors: 1,
    },
    {
      filename,
      code: `const STATIC = ["a"], MUTATED = ["b"]; MUTATED.push(row);
    function List({ STATIC }) { return <>
      <For each={STATIC} /><For each={MUTATED} />
      <For keyed={true} each={rows()} /><For keyed={flag()} each={rows()} />
    </> }`,
      errors: 4,
    },
    {
      filename,
      code: `<PickerList><For each={p.r()} /></PickerList>;
    <Wrap><For each={p.r()} /></Wrap>; <div><For each={p.r()} /></div>`,
      errors: 3,
    },
    { filename, code: `const rows = [read()] as const; <For each={rows} />`, errors: 1 },
    { filename, code: `const rows = [1]; rows[0] = next; <For each={rows} />`, errors: 1 },
    {
      filename,
      code: `import {createMemo as memo} from "solid-js"; memo(() => <Badge />)`,
      errors: 1,
    },
    { filename: "src/lib/state.ts", code: `createSignal(null, {ownedWrite: true})`, errors: 1 },
    {
      filename,
      code: `<Keyed>{(x) => <BaseButton style={{color: x().color}} />}</Keyed>`,
      errors: 1,
    },
    {
      filename,
      code: `<For keyed={false} each={rows()}>{() => <Button style={{color}} />}</For>`,
      errors: 1,
    },
    { filename, code: `createMemo(() => active() ? <StatusDot pulse='live' /> : null)`, errors: 1 },
    { filename, code: `createMemo(() => { if (pending()) return <><Badge /></>; })`, errors: 1 },
    { filename, code: `createEffect(() => undefined, () => {})`, errors: 1 },
    { filename, code: `createEffect(() => { return null; }, () => {})`, errors: 1 },
    {
      filename: "src/components/Composer.tsx",
      code: `function Composer(props) { untrack(() => props.handleRef?.({})); return <div />; }`,
      errors: 1,
    },
    {
      filename: "src/components/Composer.tsx",
      code: `const Composer = (props) => { untrack(() => props.handleRef?.({})); return <div />; };`,
      errors: 1,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const stage = createStageSwitch({ settled: () => sidebar.settled() }); const sidebar = createRightSidebar(); return stage; }`,
      errors: 1,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const stage = createStageSwitch({ isPending: (id) => pending.ids().has(id) }); const pending = createPending(); return stage; }`,
      errors: 1,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const stage = createStageSwitch({ isPending: (id) => pendingFor(id) }); const pendingFor = (id) => id === "t"; return stage; }`,
      errors: 1,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const stage = createStageSwitch({ isPending: (id) => untrack(() => pending.has(id)) }); const pending = new Set(["t"]); return stage; }`,
      errors: 1,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const a = createMemo(() => b()); const b = createMemo(() => 1); return a; }`,
      errors: 1,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const a = createMemo(() => b()); const b = () => props.value; return a; }`,
      errors: 1,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const a = createMemo(() => isPending("t")); const isPending = (id) => id === "t"; return a; }`,
      errors: 1,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const a = createMemo(() => untrack(b.ready)); const b = createStoreB(); return a; }`,
      errors: 1,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const a = createMemo(() => [1].map((id) => formatId(id))); const formatId = (id) => String(id); return a; }`,
      errors: 1,
    },
    {
      filename: "src/App.tsx",
      code: `function App() { const a = createMemo(() => (() => formatId(1))()); const formatId = (id) => String(id); return a; }`,
      errors: 1,
    },
    {
      filename,
      code: `import {createEffect as eff} from "solid-js"; eff(() => 0, () => {})`,
      errors: 1,
    },
    {
      filename,
      code: `function f() { let anchor: { grace(): void } | null = null; onSettled(() => { anchor = make(); }); createEffect(() => loaded(), () => { anchor?.grace(); }); }`,
      errors: 1,
    },
    {
      filename,
      code: `function f() { let anchor: { sync(): void } | null = null; const sync = () => anchor?.sync(); onSettled(() => { anchor = make(); }); bindObserver(() => active(), sync); }`,
      errors: 1,
    },
    {
      filename,
      code: `function f() { const once = () => undefined; createEffect(once, () => {}); }`,
      errors: 1,
    },
    {
      filename,
      code: `function f() { function once() { return undefined; } createEffect(once, () => {}); }`,
      errors: 1,
    },
    {
      filename,
      code: `function f() { let anchor: { sync(): void } | null = null; const setup = () => { anchor = make(); }; onSettled(setup); createEffect(() => ready(), () => anchor?.sync()); }`,
      errors: 1,
    },
    {
      filename,
      code: `function f() { let anchor: { sync(): void; dispose(): void } | null = null; onSettled(() => { return (anchor = make()).dispose; }); createEffect(() => ready(), () => anchor?.sync()); }`,
      errors: 1,
    },
  ],
});

function cases(
  name: keyof typeof ren.rules,
  valid: (string | RuleTester.ValidTestCase)[],
  invalid: (string | RuleTester.InvalidTestCase)[],
) {
  tester.run(`ren/${name}`, ren.rules[name], {
    valid: valid.map((item) => ({
      filename,
      ...(typeof item === "string" ? { code: item } : item),
    })),
    invalid: invalid.map((item) => ({
      filename,
      ...(typeof item === "string" ? { code: item, errors: 1 } : item),
    })),
  });
}

function lines(numbers: number[], message: RegExp) {
  return numbers.map((line) => ({ line, message }));
}

it("enforces the configured import boundaries and daemon overrides through oxlint", ({
  onTestFinished,
}) => {
  const root = path.resolve(import.meta.dirname, "..");
  const cwd = mkdtempSync(path.join(os.tmpdir(), "ren-oxlint-"));
  onTestFinished(() => rmSync(cwd, { force: true, recursive: true }));
  copyFileSync(path.join(root, "oxlint.config.ts"), path.join(cwd, "oxlint.config.ts"));
  for (const dir of ["scripts", "node_modules"])
    symlinkSync(path.join(root, dir), path.join(cwd, dir), "dir");
  const internal = 'import { DaemonClient } from "@ren/client/internal/daemon-client";';
  const files = {
    "src/lib/bad.ts": 'import { Foo } from "../components/Foo"; export const x = Foo;',
    "src/lib/dynamic.ts":
      'export const load = () => import(("./folder/../../components/Foo" as const));',
    "src/lib/clean.ts": 'import type { Foo } from "../components/Foo"; export type T = Foo;',
    "src/lib/daemon/client.ts": internal,
    "src/lib/git/runtime.ts": internal,
    "src/lib/git/types.ts": 'import type { Host } from "@ren/client/internal/hosts";',
    "src/lib/git/inline.ts": 'type Host = import("@ren/client/internal/hosts").Host;',
    "src/lib/git/public.ts": 'import type { RenAgent } from "@ren/client";',
    "src/lib/daemon/bareClient.ts":
      'import { createRenApi } from "@ren/client"; export const api = createRenApi;',
    "src/lib/daemon/clientApi.ts":
      'import { createRenApi } from "@ren/client/api"; export const api = createRenApi;',
    "src/components/BadLucideIcons.tsx":
      'import { Check } from "@lucide/solid/icons"; export const x = Check;',
    "src/components/BadLucideIndex.tsx":
      'import { Check } from "@lucide/solid/icons/index"; export const x = Check;',
    "src/components/BadLucideDist.tsx":
      'import Icon from "@lucide/solid/dist/source/Icon"; export const x = Icon;',
    "src/components/GoodLucide.tsx":
      'import Check from "@lucide/solid/icons/check"; export const x = <Check strokeWidth={2} />;',
    "src/components/FakeLazy.tsx":
      'import { LazyBoundary } from "./shared/LazyBoundary"; import Panel from "./Panel"; export const x = <LazyBoundary title="Err"><Panel /></LazyBoundary>;',
    "src/components/lazyLoader.ts":
      'import { lazy } from "solid-js"; export const LazyPanel = lazy(() => import("./Panel"));',
    "src/components/GoodLazyLoader.tsx":
      'import { LazyBoundary } from "./shared/LazyBoundary"; import { LazyPanel } from "./lazyLoader"; export const x = <LazyBoundary title="Err"><LazyPanel /></LazyBoundary>;',
    "packages/daemon/packages/server/src/server/ren/bad.ts":
      "const a = JSON.parse(s) as Foo; const b = x as unknown as T;",
    "packages/daemon/packages/server/src/server/ren/testkit.ts": "const x = y as unknown as Foo;",
    "src/components/ui/Domain.tsx": 'import type { Thread } from "../../lib/daemon/threads";',
    "src/components/ui/CopyIcon.tsx": 'import { copy } from "../../lib/composer/queue";',
    "src/components/ui/Protocol.test.ts": 'import type { Item } from "@ren/protocol";',
    "src/components/ui/Primitive.tsx":
      'import { t } from "../../lib/i18n/runtime"; import { ownedRef } from "../../lib/ownedRef";',
    "src/test/contracts/tooltipHost.test.ts": 'readFileSync("x");',
    "src/lib/unit.test.ts": 'import raw from "./x?raw"; readFileSync(raw);',
    "src/components/BadDialog.tsx":
      '<div data-selectable="true"><time data-tooltip="Date" /></div>',
    "src/components/design/Example.tsx": "const x = y as unknown as T;",
    "server/sample.ts": 'export * from "./x";',
    "server/definite.ts": "function f() { let el!: string; return el; }",
    "src/components/feature/BadEffect.tsx":
      'import { createEffect as fx } from "solid-js"; fx(() => value(), () => {});',
    "src/lib/badResize.ts": "export const ro = new ResizeObserver(() => {});",
    "src/lib/badRootStyle.ts": 'document.documentElement.style.setProperty("--x", "1px");',
    "src/lib/platform/viewport.ts":
      'const vvTarget = document.body; vvTarget.style.setProperty("--vv-height", "100px");',
  };
  for (const [file, code] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), code);
  }
  const result = spawnSync(
    path.join(root, "node_modules/.bin/oxlint"),
    ["--format", "json", "src", "server", "packages/daemon"],
    { cwd, encoding: "utf8", timeout: 30000 },
  );
  expect(result.status, result.stderr).toBe(1);
  const { diagnostics } = JSON.parse(result.stdout) as {
    diagnostics: { filename: string; code: string }[];
  };
  expect(
    diagnostics
      .filter((d) => d.code.startsWith("ren(") || d.code === "eslint(no-restricted-imports)")
      .map((d) => `${d.filename} ${d.code}`)
      .sort(),
  ).toEqual(
    [
      "src/lib/bad.ts eslint(no-restricted-imports)",
      "src/lib/dynamic.ts ren(module-boundaries)",
      "src/lib/git/runtime.ts eslint(no-restricted-imports)",
      "src/lib/git/types.ts eslint(no-restricted-imports)",
      "src/lib/git/inline.ts ren(module-boundaries)",
      "src/lib/daemon/bareClient.ts eslint(no-restricted-imports)",
      "src/components/BadLucideIcons.tsx eslint(no-restricted-imports)",
      "src/components/BadLucideIndex.tsx eslint(no-restricted-imports)",
      "src/components/BadLucideDist.tsx eslint(no-restricted-imports)",
      "src/components/FakeLazy.tsx ren(lazy-boundary-requires-lazy)",
      "packages/daemon/packages/server/src/server/ren/bad.ts ren(no-json-cast)",
      "packages/daemon/packages/server/src/server/ren/bad.ts ren(no-double-cast)",
      "src/lib/unit.test.ts ren(no-test-raw)",
      "src/lib/unit.test.ts ren(no-test-scan)",
      "src/components/ui/Domain.tsx eslint(no-restricted-imports)",
      "src/components/ui/CopyIcon.tsx eslint(no-restricted-imports)",
      "src/components/ui/Protocol.test.ts eslint(no-restricted-imports)",
      "src/components/BadDialog.tsx ren(host-id)",
      "src/components/BadDialog.tsx ren(static-tooltip)",
      "src/components/design/Example.tsx ren(no-double-cast)",
      "server/sample.ts ren(no-barrels)",
      "server/definite.ts ren(no-definite-assignment)",
      "src/components/feature/BadEffect.tsx ren(no-component-effect)",
      "src/lib/badResize.ts ren(no-raw-resize-observer)",
      "src/lib/badRootStyle.ts ren(no-root-style-write)",
    ].sort(),
  );
});

cases(
  "jsx-lists",
  ["const rows = items.map(render);"],
  [
    {
      code: "const rows = items.map(render); const ui = <>{items.map(x => <Row item={x} />)}</>;",
      errors: 1,
      output: null,
    },
  ],
);
cases(
  "no-test-raw",
  ['import x from "./foo";', 'const url = "https://example.com/file?raw=1";'],
  [
    'import x from "./foo?raw";',
    'export const load = () => import("./foo?raw");',
    'export * from "./foo?raw";',
  ],
);
cases(
  "no-test-scan",
  [
    "readFixture()",
    'const label = "readFileSync";',
    "const stub = { readFileSync: () => '' }; void stub;",
  ],
  [
    "readFileSync(file)",
    "readdirSync(dir)",
    "globSync(pattern)",
    'import { readFileSync as rf } from "node:fs"; rf(file);',
    'import * as fs from "node:fs"; fs.readFileSync(file);',
    'import * as fs from "node:fs"; const { readFileSync: read } = fs; read(file);',
    'import fs from "node:fs"; const read = fs.readFileSync; read(file);',
    'const { ["readdirSync"]: ls } = fs; ls(dir);',
    'async function f() { const { globSync: g } = await import("node:fs"); g("*"); }',
  ],
);
cases(
  "no-barrels",
  ['export type { T } from "./c";', 'export { type T } from "./c";'],
  ['export * from "./a";', 'export { x } from "./b";', 'export type * from "./bad";'],
);
cases(
  "no-local-is-record",
  [
    'import {isRecord} from "@ren/protocol/ren/records";',
    'const text = "function isRecord() {}";',
    { code: "export function isRecord(v: unknown) { return Boolean(v); }", options: ["owner"] },
  ],
  [
    "function isRecord() {}",
    "const isRecord = x => !!x;",
    "const isRecord: (v: unknown) => v is Record<string, unknown> = (v): v is Record<string, unknown> => Boolean(v);",
    { code: "export const x = 1;", options: ["owner"], errors: [/stale/] },
  ],
);
cases(
  "no-json-cast",
  ["const x: unknown = JSON.parse(s);"],
  ["const x = JSON.parse(s) as Foo;", 'const y = window.JSON["parse"](s) as Foo;'],
);
cases(
  "no-double-cast",
  ["const x = y as Foo;"],
  [
    "const x = y as unknown as Foo;",
    { filename: "src/angle.ts", code: "const x = <Foo>(<unknown>y);", errors: 1 },
  ],
);
cases(
  "no-definite-assignment",
  ["let anchor: object | null = null; void anchor;", "class Ok { value = ''; optional?: string; }"],
  [
    "function f() { let el!: HTMLDivElement; return el; }",
    "class Bad { value!: string; read() { return this.value.length; } }",
  ],
);
cases(
  "no-raw-resize-observer",
  [
    "observeSize([el], sync);",
    'const example = "new ResizeObserver(sync)";',
    "new other.ResizeObserver(sync);",
    { code: "new ResizeObserver(sync);", options: ["owner"] },
  ],
  [
    "new ResizeObserver(sync);",
    "new window.ResizeObserver(sync);",
    'new globalThis["ResizeObserver"](sync);',
    { code: "observeSize([el], sync);", options: ["owner"], errors: [/stale/] },
  ],
);
cases(
  "no-root-style-write",
  [
    'el.style.setProperty("--x", "1px");',
    'el.style.removeProperty("--x");',
    'document.documentElement.style.getPropertyValue("--x");',
    'document.body.style.getPropertyValue("--vv-height");',
    'const root = document.documentElement; root.style.getPropertyValue("--x");',
    {
      code: 'const vvTarget = document.body; vvTarget.style.setProperty("--vv-height", "100px");',
      options: ["owner"],
    },
  ],
  [
    'document.documentElement.style.setProperty("--x", "1px");',
    'document.documentElement.style.removeProperty("--x");',
    'document.body.style.setProperty("--vv-height", "100px");',
    'document.body.style.removeProperty("--vv-height");',
    'window.document.documentElement.style.setProperty("--x", "1px");',
    'document.documentElement?.style.setProperty("--x", "1px");',
    'const root = document.documentElement; root.style.setProperty("--x", "1px");',
    'const bodyStyle = document.body.style; bodyStyle.removeProperty("--x");',
    'const { documentElement: root } = document; root.style.setProperty("--x", "1px");',
    'document.body.style.overflow = "hidden";',
    { code: 'el.style.setProperty("--x", "1px");', options: ["owner"], errors: [/stale/] },
  ],
);
cases(
  "no-component-effect",
  [
    'import { bindObserver } from "../../lib/interaction/reactive"; bindObserver(() => 1, () => {});',
    'import type { createEffect } from "solid-js"; type E = typeof createEffect;',
  ],
  [
    'import { createEffect } from "solid-js"; createEffect(() => 1, () => {});',
    'import { createEffect as fx } from "solid-js"; fx(() => 1, () => {});',
    'import * as Solid from "solid-js"; Solid.createEffect(() => 1, () => {});',
  ],
);
const motionQuery = 'matchMedia("(prefers-reduced-motion: reduce)")';
cases(
  "no-reduced-motion-query",
  ["prefersReducedMotion()", { code: motionQuery, options: ["owner"] }],
  [motionQuery, { code: "other()", options: ["owner"], errors: [/stale/] }],
);
cases(
  "no-online-listener",
  ["onWake(fn)", 'const hint = "window.ononline = fn";'],
  [
    'window.addEventListener("online", fn);',
    'window.addEventListener("online" as const, fn);',
    "window.ononline = fn;",
    'window["ononline"] = fn;',
  ],
);
cases(
  "no-visibility-listener",
  ["onVisibilityChange(fn)"],
  [
    {
      code: 'document.addEventListener("visibilitychange", fn);\ndocument.onvisibilitychange = fn;',
      errors: lines([1, 2], /visibilitychange/),
    },
  ],
);
cases(
  "component-timers",
  ["const id = requestAnimationFrame(cb); cancelAnimationFrame(id);"],
  [
    "requestAnimationFrame(cb);",
    "const id = window.setTimeout(cb, 1);",
    {
      code: "const id = setTimeout(cb, 1);\nclearTimeout(id);\nsetTimeout(cb, 2);",
      errors: lines([3], /clearTimeout/),
    },
  ],
);
cases(
  "no-edge-literals",
  ['import x from "/api/ok";'],
  [
    {
      code: 'import x from "./api/ok";\nexport const u = "/api/foo";\nexport const r = /\\/local-image/;',
      errors: lines([2, 3], /edgeContract/),
    },
    "const url = `/local-video/${id}`;",
    'const api = "https://host/api/foo";',
  ],
);
cases(
  "no-raw-composition",
  [
    {
      code: "<input onBeforeInput={e => e.isComposing} onInput={e => e.isComposing} />",
      options: ["input-handler", 2],
    },
    { code: "isImeComposing({keyCode, isComposing: e.isComposing})", options: ["ime-adapter", 1] },
  ],
  [
    "export const f = (e: KeyboardEvent) => e.isComposing;",
    'e["isComposing"]',
    { code: "<div/>", options: ["input-handler", 1], errors: [/found 0/] },
    { code: "isImeComposing({isComposing:e.isComposing})", options: ["ime-adapter", 1], errors: 2 },
  ],
);
cases(
  "no-label-selector",
  [
    'node.closest("[data-dialog-breadcrumb]")',
    'el.matches("[aria-label]")',
    'el.querySelector(`[aria-label="${CSS.escape(label)}"]`)',
  ],
  [
    `node?.closest('[aria-label="Breadcrumb"]')`,
    "root.querySelectorAll(`button[aria-label=Close]`)",
    'node.matches("[aria-label^=Open]")',
  ],
);
cases(
  "shared-focusability",
  ["canTakeFocus(el)", { code: "function isFocusableTarget() {}", options: ["handoff"] }],
  [
    {
      code: 'function isFocusableCustom() { return true; }\nconst SEL = "button, textarea, [tabindex]";',
      errors: lines([1, 2], /overlay/),
    },
  ],
);

const hostCasts = `import type { HostId as Peer } from "./lib/daemon/hostRef";
      type LocalPeer = HostId;
      const a = id as HostId;
      const b = id as (HostKey);
      const c = <RawId>id;
      const d = id as hosts.RegistrationId;
      const e = id as Peer | null;
      const f = ids as HostId[];
      const g = ids as readonly HostId[];
      const h = map as Record<string, HostId>;
      const i = row as { hostId: HostId };
      const j = id as (HostId | null) | undefined;
      const k = id as LocalPeer;
      const l = map as { [key: string]: HostId };
      const m = obj as { get(): HostId };
      const fn = f as (id: HostId) => void;
      const ok = "as HostId";
      const input = id as HostIdInput;`;

cases(
  "no-host-cast",
  ["const x = id as HostIdInput;", "const fn = f as (id: HostId) => void;"],
  [
    {
      filename: "src/sample.ts",
      code: hostCasts,
      errors: [
        "HostId",
        "HostKey",
        "RawId",
        "RegistrationId",
        "Peer",
        "HostId",
        "HostId",
        "HostId",
        "HostId",
        "HostId",
        "LocalPeer",
        "HostId",
        "HostId",
      ].map((name, index) => ({
        line: index + 3,
        message: new RegExp(`raw assertion to ${name} `),
      })),
    },
  ],
);
const hostTags = `
      const view = <span data-host-tag="" />;
      const bare = <Badge data-host-tag />;
      const ok = <HostTag />;
      const selector = "[data-host-tag]";
    `;

cases(
  "no-host-tag",
  ["<HostTag />"],
  [{ code: hostTags, errors: lines([2, 3], /raw data-host-tag/) }],
);
const hostHelpers = `import { contentHostAttr, contentHostAttr as resolved, optionalContentHostAttr as optional } from "../../lib/daemon/hostRef";
      import { previewHostAttr } from "../../lib/media/filePreview";
      const preview = previewHostAttr(target);
      function Shadow(contentHostAttr: (host: string) => undefined) {
        return <div data-host-id={contentHostAttr(host)} />;
      }
      const view = <>
        <div data-host-id={contentHostAttr(null)} />
        <div data-host-id={resolved(host)} />
        <div data-host-id={contentHostAttr(undefined)} />
        <div data-host-id={resolved(void 0)} />
        <div data-host-id={resolved(preview ?? "")} />
        <div data-host-id={contentHostAttr(previewHostAttr(target)) ?? ""} />
        <div data-host-id={optional(props.hostId)} />
        <div data-host-id={optional(props.hostId) ?? ""} />
      </>;`;
const hostCases = `
      import { previewHostAttr, previewHostAttr as hostAttr } from "../../lib/media/filePreview";
      export function MemberClean(p: { host?: string }) { return <div data-host-id={p.host ?? ""} />; }
      export function SiblingClean(p: { hostId?: string }) { const host = p.hostId; return <div data-host-id={host ?? ""} />; }
      export function Shadowed() { const previewHostAttr = () => undefined; return <div data-host-id={previewHostAttr()} />; }
      export function ParamFallbackOverride(read: () => string | undefined = () => "") { return <div data-host-id={read()} />; }
      export function SwitchLeak(p: { kind: string; target?: { local: boolean } }) {
        switch (p.kind) {
          case "image":
            const preview = previewHostAttr(p.target);
            const id = preview;
            return <div data-host-id={id ?? ""} />;
          default:
            return null;
        }
      }
      export function ForOfLeak(p: { target?: { local: boolean }; hostId?: string }) {
        const rows = [["preview", previewHostAttr(p.target)]] as const;
        for (const [, id] of rows) {
          return <div data-host-id={id ?? ""} />;
        }
        for (const { fallback = previewHostAttr(p.target), id = fallback } of [{}]) {
          return <div data-host-id={id ?? ""} />;
        }
        const map = { key: previewHostAttr(p.target) };
        for (const key in map) {
          return <div data-host-id={key ?? ""} />;
        }
        return null;
      }
      export function MutableClosureLeak(p: { hostId?: string; target?: { local: boolean } }) {
        let attrs = { id: p.hostId };
        const render = () => {
          const { id } = attrs;
          return <div data-host-id={id ?? ""} />;
        };
        attrs = { id: previewHostAttr(p.target) };
        return render();
      }
      export function AliasWriteLeak(p: { hostId?: string; target?: { local: boolean } }) {
        const attrs = { id: p.hostId };
        const ref = attrs;
        ref.id = previewHostAttr(p.target);
        const { id } = attrs;
        return <div data-host-id={id ?? ""} />;
      }
      export function Sample(p: { hostId?: string; target?: { local: boolean }; remote?: boolean; box?: { id?: string } }) {
        const fnAlias = previewHostAttr;
        const hop1 = fnAlias(p.target);
        const hop2 = hop1;
        const memoHop = createMemo(() => hop2 ?? "");
        const cleanObj = { cleanHost: p.hostId };
        const { cleanHost } = cleanObj;
        const mixed = { destr: hop2, sibling: p.hostId };
        const { destr, sibling } = mixed;
        const paramDefault = (id = previewHostAttr(p.target)) => id ?? "";
        const destrDefault = createMemo(() => { const { id = previewHostAttr(p.target) } = p.box ?? {}; return id ?? ""; });
        let reassigned: string | undefined = "";
        reassigned = hop2;
        const host = previewHostAttr(p.target);
        const earlyUndef = createMemo(() => { if (p.remote) return undefined; return ""; });
        const goodMemo = createMemo(() => (p.remote ? undefined : ""));
        return (
          <>
            <div data-host-id="" />
            <div data-host-id={p.hostId ?? ""} />
            <div data-host-id={cleanHost ?? ""} />
            <div data-host-id={previewHostAttr(p.target)} />
            <div data-host-id={hostAttr(p.target)} />
            <div data-host-id={goodMemo()} />
            <div data-host-id />
            <div data-host-id="srv_gpu" />
            <div data-host-id={p.hostId} />
            <div data-host-id={previewHostAttr(p.target) ?? ""} />
            <div data-host-id={hop2 ?? ""} />
            <div data-host-id={memoHop()} />
            <div data-host-id={destr ?? ""} />
            <div data-host-id={sibling ?? ""} />
            <div data-host-id={paramDefault()} />
            <div data-host-id={destrDefault()} />
            <div data-host-id={reassigned ?? ""} />
            <div data-host-id={host ?? ""} />
            <div data-host-id={earlyUndef()} />
            <div data-host-id={p.target?.local ? undefined : (p.hostId ?? "")} />
          </>
        );
      }
    `;

it("rejects deleted required host surfaces and stale excludeFiles entries", () => {
  const missing = "src/components/f/MissingDialog.tsx";
  const surface = "src/components/f/Surface.tsx";
  expect(
    overrideProblems(
      [
        { files: [missing, surface], rules: { "ren/host-id": ["error", "required"] } },
        {
          files: ["src/**/*.ts"],
          excludeFiles: ["src/components/f/{Surface,Gone}.tsx"],
          rules: {},
        },
      ],
      (file) => file === surface,
    ),
  ).toEqual([
    `override[0]: missing ${missing}`,
    "override[1]: missing exclude src/components/f/Gone.tsx",
  ]);
});

const goodDialog =
  'export const O = (p: { hostId?: string }) => <div data-host-id={p.hostId ?? ""}><Markdown text="hi" /></div>;';
const badDialog = 'export const B = () => <div data-selectable="true">Hi</div>;';
cases(
  "host-id",
  [
    { filename: "src/components/f/OkDialog.tsx", code: goodDialog },
    { filename: "src/components/f/LocalDialog.tsx", code: badDialog, options: ["non-host"] },
    'function host() { return id ?? ""; } <div data-host-id={host()} />',
  ],
  [
    {
      code: hostHelpers,
      options: ["required"],
      errors: lines([5, 10, 11, 12, 13, 14, 15], /data-host-id requires/),
    },
    { code: hostHelpers, errors: lines([5, 10, 11, 12, 13, 15], /data-host-id requires/) },
    {
      code: hostCases,
      errors: [
        ...lines([5, 6, 12, 20, 23, 35, 45], /data-host-id requires/),
        ...lines([71], /has no value/),
        ...lines([72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84], /data-host-id requires/),
      ],
    },
    {
      code: "export const A = () => <div />;",
      options: ["required"],
      errors: lines([1], /Missing data-host-id/),
    },
    {
      filename: "src/components/f/Surface.tsx",
      code: "const view = <main />;",
      options: ["required"],
      errors: lines([1], /Missing data-host-id/),
    },
    {
      filename: "src/components/f/BadDialog.tsx",
      code: badDialog,
      errors: lines([1], /Missing data-host-id/),
    },
    {
      filename: "src/components/f/OkDialog.tsx",
      code: goodDialog,
      options: ["non-host"],
      errors: [/stale/],
    },
    "export const X = (p: any) => <div data-host-id={previewHostAttr(p)} />;",
    'export const M = (p: { hostId?: string; cond?: boolean }) => { const h = createMemo(() => { if (p.cond) return p.hostId; return ""; }); return <div data-host-id={h()} />; };',
    ...["void 0", "undefined as string | undefined", "null!"].map(
      (value) =>
        `const id = createMemo(() => { if (missing()) return ${value}; return ""; }); const view = <div data-host-id={id()} />;`,
    ),
  ],
);

const nested = '<div aria-hidden="true"><span role="status" title="hint" /></div>';
cases(
  "no-native-title",
  ["<span />", '<iframe title="ok" />', '<MessagePane title="ok" />'],
  [
    nested,
    'export const A = () => <><div title="bad" /><iframe title="ok" /></>;',
    '<Button title="Save" />',
    '<BaseButton title="Save" />',
    '<SectionAction title="Add" />',
    '<StopButton title="Stop" />',
  ],
);
cases(
  "no-disabled-tooltip",
  ['<Button disabled data-tooltip="t" />'],
  ['export const A = () => <button disabled data-tooltip="t" />;'],
);
cases("no-raw-kbd", ["<Kbd>K</Kbd>"], ["export const A = () => <kbd>K</kbd>;"]);
cases(
  "lucide-stroke",
  ['import Check from "@lucide/solid/icons/check"; <Check strokeWidth={2} />'],
  [
    {
      code: 'import { Check, Plus } from "@lucide/solid";\nexport const A = () => <><Plus size={16} strokeWidth={2} /><Check strokeWidth={1.85} /><Plus size={16} strokeWidth={1.85} /><Plus size={14} /><Check size={16} /></>;',
      errors: [
        { line: 2, message: /1.85/ },
        { line: 2, message: /Check/ },
        { line: 2, message: /1.85/ },
        { line: 2, message: /Check/ },
      ],
    },
    'import Tick from "@lucide/solid/icons/check"; <Tick strokeWidth={ok ? 2 : 1.85} />',
  ],
);
cases(
  "armed-button",
  ['<Button data-arm role="menuitem" />', { code: "<BaseButton data-arm />", options: ["owner"] }],
  [
    'export const A = () => <><Button data-arm /><Button data-arm role="menuitem" /></>;',
    { code: "<div/>", options: ["owner"], errors: [/stale/] },
  ],
);
cases(
  "instant-menu",
  ['<Popover role="menu" instantOpen />'],
  [
    'export const A = () => <><Popover role="menu" /><Popover role="menu" instantOpen /></>;',
    '<Popover role="menu" instantOpen={false} />',
  ],
);
cases(
  "no-textarea-combobox",
  ["<textarea/>"],
  [
    'export const A = () => <textarea role="combobox" />;',
    '<textarea role={open() ? "combobox" : undefined} />',
  ],
);
cases(
  "menu-label",
  [
    "<MenuPopover when={show()} aria-label={show() ? label : undefined}/>",
    '<div role="menu" aria-labelledby="other"/>',
  ],
  [
    {
      code: 'export const A = () => <><MenuPopover /><div role="menu" /><MenuPopover aria-label="M" /></>;',
      errors: 2,
    },
    '<Popover role="menu" aria-label={visible ? "Open" : ""}/>',
  ],
);
cases(
  "visible-live-region",
  ['<div aria-hidden="true"><span aria-live="off" /></div>'],
  [
    nested,
    'export const A = () => <div aria-hidden="true"><BusyLabel /></div>;',
    '<span aria-hidden aria-live="polite" />',
  ],
);
cases(
  "listbox-content",
  [
    '<div role="listbox"><div role="group" aria-labelledby="h"><div id="h"/><div role="option"/></div></div>',
    '<div role="menu"><div role="dialog"><ErrorBanner /></div></div>',
  ],
  [
    {
      code: 'export const A = () => <><div role="menu"><ErrorBanner /></div><div role="listbox"><div role="group"><div>x</div></div></div><Popover role="listbox"><InlineEmpty /></Popover></>;',
      errors: [/ErrorBanner/, /group/, /inner option/],
    },
    '<MenuPopover><Show when={error()}><div role="alert"/></Show></MenuPopover>',
  ],
);
cases(
  "reactive-roving",
  ['<div role="listbox" ref={el => attachRovingTabIndex(el)} />'],
  [
    "export const A = (p: { r: () => string }) => <div role={p.r()} ref={(el) => attachRovingTabIndex(el)} />;",
    '<div role={ok ? "menu" : "listbox"}><Show when={ok}><div ref={el => attachRovingTabIndex(el)}/></Show></div>',
  ],
);
const toggle = (when: string) => `<Show when={${when}}><CollapseToggle /></Show>`;
cases(
  "collapse-toggle",
  ["shouldCollapseList(rows().length)", "rows().length >= 2", "dormantCount() > 1"].map(toggle),
  ["rows().other.length > 0", "!searching() && dormantCount() > 0"].map(toggle),
);

cases(
  "lazy-boundary-requires-lazy",
  [
    'import { lazy } from "solid-js"; import { LazyBoundary } from "../shared/LazyBoundary"; const View = lazy(() => import("./View")); export const A = () => <LazyBoundary title="Err"><View /></LazyBoundary>;',
    'import { lazy, Show } from "solid-js"; import { LazyBoundary } from "../shared/LazyBoundary"; const View = lazy(() => import("./View")); export const A = () => <LazyBoundary title="Err"><Show when={ok()}>{(v) => <View v={v()} />}</Show></LazyBoundary>;',
    'import { LazyBoundary } from "../shared/LazyBoundary"; import { DialogHeader } from "../ui/DialogHeader"; export const A = (pages: Record<string, { render: any }>) => { const Page = pages.a.render; return <LazyBoundary title="Err" header={<DialogHeader />}><Page /></LazyBoundary>; };',
    'import * as Solid from "solid-js"; import { LazyBoundary } from "../shared/LazyBoundary"; const View = Solid.lazy(() => import("./View")); export const A = () => <LazyBoundary title="Err"><View /></LazyBoundary>;',
  ],
  [
    'import { LazyBoundary } from "../shared/LazyBoundary"; import View from "./View"; export const A = () => <LazyBoundary title="Err"><View /></LazyBoundary>;',
    'import { Show } from "solid-js"; import { LazyBoundary } from "../shared/LazyBoundary"; import { View } from "./View"; export const A = () => <LazyBoundary title="Err"><Show when={ok()}><View /></Show></LazyBoundary>;',
    'import { Show } from "solid-js"; import { LazyBoundary } from "../shared/LazyBoundary"; import View from "./View"; export const A = () => <LazyBoundary title="Err"><Show when={ok()}>{(item) => <View item={item()} />}</Show></LazyBoundary>;',
    'import { LazyBoundary as LB } from "../shared/LazyBoundary"; import View from "./View"; const Alias = View; export const A = () => <LB title="Err"><Alias /></LB>;',
    'import { LazyBoundary } from "../shared/LazyBoundary"; import * as Views from "./Views"; export const A = () => <LazyBoundary title="Err"><Views.Panel /></LazyBoundary>;',
  ],
);

const keyed = `
      import { Match as Case } from "solid-js";
      <><Show when={session()} keyed><Panel /></Show>
        <Case keyed when={file()}><Video /></Case>
        <Show keyed={false} when={label()}><StatusDot pulse='live' /></Show></>
    `;
it("identifies only active keyed resets for the remount inventory", () => {
  const { program } = parseModule(filename, keyed);
  const aliases = importAliases(program);
  const resets: string[] = [];
  walk(program, (node: AstNode) => {
    if (node.type !== "JSXOpeningElement") return;
    const reset = keyedRemount(node, aliases, keyed);
    if (reset) resets.push(reset);
  });
  expect(resets).toEqual(["Show session()", "Match file()"]);
});

const live = [
  "<Shimmer />",
  "<StatusDot pulse='live' />",
  "<FloatingNotice />",
  '<span role={"status"} />',
  '<div aria-live="polite" />',
];
cases(
  "component-motion",
  [
    keyed,
    "<Show keyed when={id()}><StatusDot /></Show>",
    ...live.map((child) => `<Show when={id()}>${child}</Show>`),
    "<div data-arrive={arrival.motion()} onAnimationEnd={arrival.settle} onAnimationCancel={arrival.settle} />",
  ],
  [
    ...live.flatMap((child) => [
      `<Show keyed when={id()}>{() => <>${child}</>}</Show>`,
      `<Match when={id()} keyed={true}>${child}</Match>`,
    ]),
    "<Solid.Show keyed when={id()}><UI.StatusDot pulse='live' /></Solid.Show>",
    {
      code: "<div data-arrive={active()}><span onAnimationEnd={done} onAnimationCancel={done}/></div>",
      errors: 2,
    },
    "<div data-arrive={active()} onAnimationEnd={done} onAnimationCancel={undefined} />",
    "<div data-arrive={active()} onAnimationCancel={done} />",
  ],
);
const chipCases = `
      function AccountTag(props) { return <Pill ref={tooltipFocusRef(active)} data-tooltip={props.tooltip} />; }
      const view = <>
        <AccountTag tooltip="Account" />
        <AccountTag data-tooltip="Account" />
        <FileChip onRemove={remove} removeTooltip="Remove" />
        <FileChip interactive={false} onRemove={remove} data-tooltip="Path" />
        <FileChip interactive data-tooltip="Open" />
        <FileChip onClick={open} data-tooltip="Open" />
        <Pill tabindex={full && short !== full ? 0 : undefined} data-tooltip={full} data-tooltip-overflow={short === full ? "true" : undefined} />
        <Pill tabindex={unrelated ? 0 : undefined} data-tooltip={full} data-tooltip-overflow={short === full ? "true" : undefined} />
        <dd tabindex={info ? 0 : undefined} data-tooltip={info?.text} />
        <dd tabindex={ready ? 0 : undefined} data-tooltip={info?.text} />
      </>;
    `;
const managed = [...focusManagedTags(new Map([[filename, chipCases]]))];
it("recognizes the wrapper that supplies tooltip focus", () => {
  expect(managed).toEqual(["AccountTag"]);
});

const synthetic = [
  "export function Demo() {",
  "  return (",
  "    <div>",
  "      <code>bad_code</code>",
  '      <code translate="no">good_code</code>',
  '      <pre translate="no"><code>inherited_code</code></pre>',
  '      <pre translate="no"><code translate="yes">bad_override</code></pre>',
  "    </div>",
  "  );",
  "}",
].join("\n");

cases(
  "no-hot-handler-layout-read",
  [
    'el.addEventListener("pointermove", () => { requestAnimationFrame(() => { el.getBoundingClientRect(); }); });',
    'el.addEventListener("pointerover", () => { setTimeout(() => { isElementOverflowing(el); }, 420); });',
    'el.addEventListener("click", () => { el.getBoundingClientRect(); const h = el.offsetHeight; void h; });',
    'const onMove = () => { const x = 1; void x; }; el.addEventListener("pointermove", onMove);',
    "<div onScroll={() => { frames.replace(() => { void el.scrollHeight; }); }} />",
    {
      code: 'el.addEventListener("scroll", () => { void el.clientHeight; });',
      options: ["owner"],
    },
  ],
  [
    {
      code: 'el.addEventListener("pointerover", () => { isElementOverflowing(el); });',
      errors: [/hot pointerover/],
    },
    {
      code: 'el.addEventListener("pointermove", () => { el.getBoundingClientRect(); });',
      errors: [/hot pointerover/],
    },
    {
      code: 'el.addEventListener("touchmove", () => { void el.clientHeight; });',
      errors: [/hot pointerover/],
    },
    {
      code: 'el.addEventListener("wheel", () => { window.getComputedStyle(el); });',
      errors: [/hot pointerover/],
    },
    {
      code: 'const sync = () => { el.getClientRects(); }; el.addEventListener("scroll", sync);',
      errors: [/hot pointerover/],
    },
    {
      code: 'const check = () => nodes.some((n) => isElementOverflowing(n)); el.addEventListener("pointerover", check);',
      errors: [/hot pointerover/],
    },
    {
      code: "const onScroll = () => { const { scrollWidth, offsetWidth } = el; return scrollWidth + offsetWidth; }; export const V = () => <div onScroll={onScroll} />;",
      errors: [/hot pointerover/, /hot pointerover/],
    },
    {
      code: 'el.addEventListener("scroll", () => {});',
      options: ["owner"],
      errors: [/stale owner override/],
    },
  ],
);

cases(
  "input-semantics",
  [
    '<input type="text" name="host" enterkeyhint="done" />',
    '<input type="password" name="key" enterkeyhint="done" autocomplete="new-password" />',
    '<input type="checkbox" />',
    "<input type={kind} checked={on} />",
    '<input type="file" />',
  ],
  [
    '<input name="host" enterkeyhint="done" />',
    '<input type="text" enterkeyhint="done" />',
    '<input type="text" name="host" />',
    '<input type="password" name="key" enterkeyhint="done" />',
  ],
);

cases(
  "untranslated-code",
  ['<code translate="no"/>'],
  [{ code: synthetic, errors: lines([4, 7], /translate/) }],
);
const staticTags = [
  "span",
  "div",
  "label",
  "p",
  "dd",
  "dt",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "time",
  "code",
  "li",
  "Pill",
  "AccountTag",
  "HostTag",
  "FileChip",
];
cases(
  "static-tooltip",
  [
    { code: chipCases, options: [4, managed] },
    "const overflow = createMemo(() => active() ? true : undefined); <span data-tooltip={active() ? text : undefined} data-tooltip-overflow={overflow()} />",
  ],
  [
    ...staticTags.map((tag) => {
      const name = tag.endsWith("Tag") ? "tooltip" : "data-tooltip";
      return {
        code: `<>
        <${tag} ${name}="Info" tabindex={-1} />
        <${tag} ${name}="Info" data-tooltip-overflow="true" />
        <${tag} ${name}="Info" tabIndex={0} />
      </>`,
        errors: lines([2], new RegExp(`<${tag} ${name}>`)),
      };
    }),
    {
      code: chipCases,
      options: [0, managed],
      errors: lines([5, 7, 11, 13], /keyboard reachable/),
    },
    { code: chipCases, options: [2, managed], errors: [/found 4/] },
    { code: chipCases, options: [5, managed], errors: [/found 4/] },
    { code: "<div/>", options: [1], errors: [/found 0/] },
    {
      code: 'export const A = () => <><span data-tooltip="b" /><span data-tooltip="o" data-tooltip-overflow="true" /><time data-tooltip="date" /><time tabindex={0} data-tooltip="date" /><h3 data-tooltip="path" /></>;',
      errors: [/<span data-tooltip>/, /<time data-tooltip>/, /<h3 data-tooltip>/],
    },
  ],
);
