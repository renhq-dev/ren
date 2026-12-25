import { afterEach, beforeEach, expect, it, vi } from "vitest";
import list from "../ui/SettingsList.module.css";
import { stubMatchMedia } from "../../test/domStubs";
import { glideSettingsRows } from "./settingsGlide";

let host: HTMLDivElement;

beforeEach(() => {
  stubMatchMedia((query) => query === "(any-hover: hover)");
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 200, 48),
  );
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  host.remove();
  vi.restoreAllMocks();
});

let at = 0;
const move = (el: Element) =>
  el.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      clientX: ++at,
      clientY: at,
      pointerType: "mouse",
    }),
  );

it("glides over settings button and link rows and skips disabled rows", () => {
  const card = document.createElement("div");
  card.className = list.groupCard ?? "";

  const btn = document.createElement("button");
  btn.className = list.row ?? "";

  const link = document.createElement("a");
  link.className = list.row ?? "";
  link.href = "https://example.com";

  const disabledBtn = document.createElement("button");
  disabledBtn.className = list.row ?? "";
  disabledBtn.disabled = true;

  const ariaDisabledBtn = document.createElement("button");
  ariaDisabledBtn.className = list.row ?? "";
  ariaDisabledBtn.setAttribute("aria-disabled", "true");

  const staticRow = document.createElement("div");
  staticRow.className = list.row ?? "";

  card.append(btn, link, disabledBtn, ariaDisabledBtn, staticRow);
  host.append(card);
  glideSettingsRows(card);

  const plane = () => card.querySelector("[data-hover-glide-plane]");
  expect(card.hasAttribute("data-hover-glide")).toBe(true);

  move(btn);
  expect(plane()?.hasAttribute("data-shown")).toBe(true);
  expect(btn.hasAttribute("data-hover-glide-row")).toBe(true);

  move(link);
  expect(plane()?.hasAttribute("data-shown")).toBe(true);
  expect(link.hasAttribute("data-hover-glide-row")).toBe(true);
  expect(btn.hasAttribute("data-hover-glide-row")).toBe(false);

  move(disabledBtn);
  expect(disabledBtn.hasAttribute("data-hover-glide-row")).toBe(false);

  move(ariaDisabledBtn);
  expect(ariaDisabledBtn.hasAttribute("data-hover-glide-row")).toBe(false);

  move(staticRow);
  expect(staticRow.hasAttribute("data-hover-glide-row")).toBe(false);
});
