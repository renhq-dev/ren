import { flush, onSettled } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { catalog as enCatalog } from "../../lib/i18n/generated/catalogs/en.ts";
import { catalog as esCatalog } from "../../lib/i18n/generated/catalogs/es.ts";
import { catalog as jaCatalog } from "../../lib/i18n/generated/catalogs/ja.ts";
import { SUPPORTED_LOCALES } from "../../lib/i18n/locales.ts";
import { createTranslator } from "../../lib/i18n/messages.ts";
import { createI18nRuntime } from "../../lib/i18n/runtime";
import { Localized, type LocalizedProps, type RichSlotRenderer } from "./Localized";

let dispose: (() => void) | null = null;
let container: HTMLDivElement | null = null;

function mount(view: () => ReturnType<typeof Localized>) {
  container = document.createElement("div");
  document.body.appendChild(container);
  dispose = render(view, container);
  return container;
}

afterEach(() => {
  dispose?.();
  dispose = null;
  container?.remove();
  container = null;
});

describe("Localized", () => {
  it("renders named slots and interpolates params safely as text nodes without HTML injection", () => {
    const en = createTranslator({ locale: "en", catalog: enCatalog });
    const host = mount(() => (
      <Localized
        id="common.help.learnMore"
        translator={en}
        params={{ topic: "<img src=x onerror=alert(1)><docs>injected</docs>" }}
        slots={{
          docs: (children) => (
            <a href="https://renhq.dev/docs" data-slot="docs">
              {children}
            </a>
          ),
        }}
      />
    ));

    const links = host.querySelectorAll("a[data-slot='docs']");
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toBe("documentation");
    expect(host.querySelectorAll("img")).toHaveLength(0);
    expect(host.textContent).toBe(
      "Read the documentation for <img src=x onerror=alert(1)><docs>injected</docs>.",
    );
  });

  it("updates translated word order reactively without remounting parent rows", async () => {
    const runtime = createI18nRuntime({
      initialCatalog: enCatalog,
      enabledLocales: SUPPORTED_LOCALES,
      document: null,
      storage: null,
      loadCatalog: async (locale) => {
        if (locale === "ja") return { catalog: jaCatalog };
        if (locale === "es") return { catalog: esCatalog };
        return { catalog: enCatalog };
      },
    });

    let parentMounts = 0;

    function ParentRow() {
      onSettled(() => {
        parentMounts++;
      });
      return (
        <div data-row="help">
          <Localized
            id="common.help.learnMore"
            translator={runtime.i18n()}
            params={{ topic: "Worktrees" }}
            slots={{
              docs: (children) => <a href="https://renhq.dev/docs">{children}</a>,
            }}
          />
        </div>
      );
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    dispose = render(() => <ParentRow />, container);
    flush();

    const initialRow = container.querySelector<HTMLDivElement>("[data-row='help']");
    expect(initialRow).not.toBeNull();
    expect(parentMounts).toBe(1);
    expect(initialRow?.textContent).toBe("Read the documentation for Worktrees.");
    expect(initialRow?.querySelector("a")?.textContent).toBe("documentation");

    await runtime.setLocale("ja");
    expect(container.querySelector("[data-row='help']")).toBe(initialRow);
    expect(parentMounts).toBe(1);
    expect(initialRow?.textContent).toBe("Worktreesのドキュメントを読む。");
    expect(initialRow?.querySelector("a")?.textContent).toBe("ドキュメント");

    await runtime.setLocale("es");
    expect(container.querySelector("[data-row='help']")).toBe(initialRow);
    expect(parentMounts).toBe(1);
    expect(initialRow?.textContent).toBe("Consulta la documentación de Worktrees.");
    expect(initialRow?.querySelector("a")?.textContent).toBe("documentación");
  });

  it("enforces rich key, slot, and parameter types on LocalizedProps", () => {
    const slotRenderer: RichSlotRenderer = (children) => children;
    const validWithParams: LocalizedProps<"common.help.learnMore"> = {
      id: "common.help.learnMore",
      params: { topic: "Worktrees" },
      slots: { docs: slotRenderer },
    };
    const validNoParams: LocalizedProps<"common.help.docsOnly"> = {
      id: "common.help.docsOnly",
      slots: { docs: slotRenderer },
    };
    expect(validWithParams.id).toBe("common.help.learnMore");
    expect(validNoParams.id).toBe("common.help.docsOnly");

    const verifyTypeRejections = () => {
      // @ts-expect-error plain key must not be accepted by Localized
      const _badLocalizedPlain: LocalizedProps<"common.actions.cancel"> = {
        id: "common.actions.cancel",
        slots: {},
      };
      const _badLocalizedMissingSlot: LocalizedProps<"common.help.docsOnly"> = {
        id: "common.help.docsOnly",
        // @ts-expect-error missing required slot must fail typecheck
        slots: {},
      };
      // @ts-expect-error missing required params on rich key must fail typecheck
      const _badLocalizedMissingParams: LocalizedProps<"common.help.learnMore"> = {
        id: "common.help.learnMore",
        slots: { docs: slotRenderer },
      };
      return [_badLocalizedPlain, _badLocalizedMissingSlot, _badLocalizedMissingParams];
    };

    expect(typeof verifyTypeRejections).toBe("function");
  });
});
