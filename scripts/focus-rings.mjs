export function installFocusRingGuard() {
  const color = document.createElement("span").style;
  const resolve = (value) => {
    color.color = value.trim();
    return color.color;
  };
  const visible = (value) => value && !/^(transparent|rgba\(.*?, 0\))$| \/ 0\)$/.test(value);
  const strokes = (style) => {
    const paints = [];
    if (style.visibility !== "visible" || style.opacity === "0" || style.display === "none")
      return paints;
    if (
      parseFloat(style.outlineWidth) > 0 &&
      !["none", "hidden"].includes(style.outlineStyle) &&
      visible(style.outlineColor)
    ) {
      paints.push("outline");
    }
    const colors = ["--ring", "--accent"]
      .map((name) => resolve(style.getPropertyValue(name)))
      .filter(visible);
    for (const side of ["Top", "Right", "Bottom", "Left"]) {
      if (
        parseFloat(style[`border${side}Width`]) > 0 &&
        colors.includes(style[`border${side}Color`])
      ) {
        paints.push("border");
        break;
      }
    }
    if (
      style.boxShadow
        .split(/,(?![^()]*\))/)
        .some(
          (layer) =>
            layer.includes("inset") &&
            /\b0px 0px 0px (?!0px)\d*\.?\d+px/.test(layer) &&
            colors.some((value) => layer.includes(value)),
        )
    )
      paints.push("box-shadow");
    return paints;
  };

  function* focusRules(rules) {
    for (const rule of rules) {
      if (rule.media && !matchMedia(rule.media.mediaText).matches) continue;
      if (rule.selectorText?.includes(":focus")) yield rule;
      if (rule.cssRules) yield* focusRules(rule.cssRules);
    }
  }
  const focusActivated = ({ el, pseudo, paints }, rules) => {
    if (el === document.activeElement && !pseudo && paints.includes("outline")) return true;
    return rules.some((rule) => {
      if (
        !paints.some((prop) =>
          Array.from(rule.style).some((name) => name === prop || name.startsWith(prop + "-")),
        )
      )
        return false;
      const selector = pseudo ? rule.selectorText.replaceAll(pseudo, "") : rule.selectorText;
      return (
        (!pseudo || rule.selectorText.includes(pseudo)) &&
        el.matches(selector) &&
        !el.matches(selector.replace(/:focus(?:-visible|-within)?\b/g, ":not(*)"))
      );
    });
  };
  const describe = (el) => [el.localName, ...el.classList].join(".");
  const reported = new WeakSet();
  const check = () => {
    const active = document.activeElement;
    if (!active?.matches(":focus-visible") || reported.has(active)) return;
    const candidates = [];
    for (let el = active; el; el = el.parentElement) {
      for (const pseudo of ["", "::before", "::after"]) {
        const style = getComputedStyle(el, pseudo);
        if (!pseudo && style.opacity === "0") return;
        if (pseudo && ["none", "normal"].includes(style.content)) continue;
        const paints = strokes(style);
        if (paints.length) candidates.push({ el, pseudo, paints });
      }
    }
    if (candidates.length < 2) return;
    const rules = [];
    for (const sheet of document.styleSheets) {
      if (sheet.disabled || (sheet.href && new URL(sheet.href).origin !== location.origin))
        continue;
      rules.push(...focusRules(sheet.cssRules));
    }
    const owners = new Set(candidates.filter((c) => focusActivated(c, rules)).map((c) => c.el));
    if (owners.size < 2) return;
    reported.add(active);
    globalThis.__renReportDoubleRing({
      target: describe(active),
      summary: "Multiple focus rings on " + [...owners].map(describe).join(" and "),
    });
  };
  document.addEventListener("focusin", check, true);
  document.addEventListener("keyup", check, true);
  document.addEventListener(
    "transitionend",
    (event) => {
      if (
        /^(border-|box-shadow|opacity)/.test(event.propertyName) &&
        event.target.contains(document.activeElement)
      )
        check();
    },
    true,
  );
}
