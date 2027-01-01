import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import solidLists from "./solid-lists.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const filename = "src/components/Picker.tsx";
const tester = new RuleTester();
tester.run("ren/solid-reactivity", solidLists.rules["solid-reactivity"], {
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
    { filename: "src/components/Picker.test.tsx", code: `let anchor!: object; void anchor;` },
    { filename: "src/components/Picker.fixtures.tsx", code: `let anchor!: object; void anchor;` },
    { filename: "src/components/design/Examples.tsx", code: `let anchor!: object; void anchor;` },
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
      filename: "packages/daemon/packages/server/src/server/ren/foo.ts",
      code: `let release!: () => void; void release;`,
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
    { filename, code: `createMemo(() => active() ? <LiveDot /> : null)`, errors: 1 },
    { filename, code: `createMemo(() => { if (pending()) return <><Badge /></>; })`, errors: 1 },
    { filename, code: `function f() { let el!: HTMLDivElement; return el; }`, errors: 1 },
    {
      filename: "src/lib/state.ts",
      code: `function f() { let anchor!: object; return anchor; }`,
      errors: 1,
    },
    { filename, code: `createEffect(() => undefined, () => {})`, errors: 1 },
    { filename, code: `createEffect(() => { return null; }, () => {})`, errors: 1 },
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
