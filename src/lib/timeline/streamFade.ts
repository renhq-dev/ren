const BURST_STAGGER_MIN_WORDS = 4;
const BURST_STAGGER_MAX_MS = 240;
const BURST_STAGGER_PER_WORD_MS = 10;
const BURST_STEP_MS = 30;
export const FADE_MS = 800 + BURST_STAGGER_MAX_MS + 40;
export const UNWRAP_DELAY_MS = FADE_MS + 120;

export interface FadePlan {
  fresh: number;
  wrapFrom: number;
  batches: { from: number; at: number }[];
}

interface BlockSummary {
  html: string;
  text: string;
  fades?: Map<number, HTMLElement>;
}

interface BlockPatcher {
  (blocks: readonly string[], hydrating: boolean, streaming?: boolean): Element[];
  dispose: () => void;
}

export const mountedContent = new WeakMap<Node, (next: HTMLElement) => void>();

const CHROME_TAGS = new Set(["LI", "BLOCKQUOTE", "HR", "TR"]);

type BlockTarget =
  | { kind: "text"; node: Text; index: number; end: number; at: number }
  | { kind: "chip"; el: HTMLElement; at: number };

export function burstDelayMs(index: number, freshCount: number): number {
  if (freshCount < BURST_STAGGER_MIN_WORDS) return 0;
  const duration = Math.min(BURST_STAGGER_MAX_MS, freshCount * BURST_STAGGER_PER_WORD_MS);
  const steps = Math.round(duration / BURST_STEP_MS);
  return Math.round((index / (freshCount - 1)) * steps) * BURST_STEP_MS;
}

export function planFade(
  shownText: string,
  nextText: string,
  hydrating: boolean,
  batches: FadePlan["batches"],
  now: number,
): FadePlan {
  const shown = shownText.trimEnd();
  const end = nextText.trimEnd().length;
  if (hydrating || !nextText.startsWith(shown)) return { fresh: end, wrapFrom: end, batches: [] };
  const fresh = shown.length + (shown ? nextText.slice(shown.length).search(/\s|$/) : 0);
  const live = batches.filter((batch) => now - batch.at <= FADE_MS);
  return {
    fresh,
    wrapFrom: live[0]?.from ?? fresh,
    batches: fresh < end ? [...live, { from: fresh, at: now }] : live,
  };
}

function parseBlock(html: string): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
}

function isAtomicChip(node: HTMLElement): boolean {
  if (node.classList.contains("ren-file-link")) return true;
  return node.tagName === "CODE" && node.parentElement?.tagName !== "PRE";
}

function collectBlockTargets(
  targets: BlockTarget[],
  content: DocumentFragment,
  start: number,
  plan: FadePlan,
  previous: BlockSummary["fades"],
): void {
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let offset = start;
  let chip: { el: HTMLElement; fresh: boolean } | null = null;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (chip && !chip.el.contains(node)) chip = null;
    if (node instanceof HTMLElement) {
      if (chip || !isAtomicChip(node)) continue;
      const length = node.textContent.length;
      if (!length || offset + length <= plan.wrapFrom) continue;
      chip = { el: node, fresh: offset >= plan.fresh };
      if (offset >= plan.wrapFrom) targets.push({ kind: "chip", el: node, at: offset });
      continue;
    }
    if (!(node instanceof Text)) continue;
    const base = offset;
    offset += node.length;
    if (chip?.fresh || offset <= plan.wrapFrom || node.parentNode instanceof SVGElement) continue;

    const pattern = /\S+/g;
    pattern.lastIndex = Math.max(0, plan.wrapFrom - base);
    for (const match of node.data.matchAll(pattern)) {
      const at = base + match.index;
      const prior = at < plan.fresh ? previous?.get(at) : undefined;
      const end = match.index + match[0].length;
      if (at >= plan.fresh || (prior && !isAtomicChip(prior))) {
        targets.push({ kind: "text", node, index: match.index, end, at });
      } else {
        const last = targets.at(-1);
        if (last?.kind === "text" && last.node === node) last.end = end;
      }
    }
  }
}

function applyTargets(targets: BlockTarget[], fresh: number, fadeClass: string): void {
  let freshCount = 0;
  for (const target of targets) {
    if (target.at >= fresh) freshCount++;
  }
  let index = 0;
  const runs: (BlockTarget & { delay: number })[] = [];
  for (const target of targets) {
    const delay = target.at >= fresh ? burstDelayMs(index++, freshCount) : -1;
    const last = runs.at(-1);
    if (
      target.kind === "text" &&
      last?.kind === "text" &&
      last.node === target.node &&
      delay >= 0 &&
      last.delay === delay
    ) {
      last.end = target.end;
    } else {
      runs.push({ ...target, delay });
    }
  }
  for (const run of runs.reverse()) {
    const el = run.kind === "chip" ? run.el : document.createElement("span");
    el.dataset.word = String(run.at);
    if (run.delay >= 0) {
      if (run.kind === "chip") el.classList.add(fadeClass);
      else el.className = fadeClass;
    }
    if (run.delay > 0) el.style.animationDelay = `${run.delay}ms`;
    if (run.kind === "text") {
      const word = run.node.splitText(run.index);
      word.splitText(run.end - run.index);
      word.replaceWith(el);
      el.append(word);
    }
  }
}

function stripFadeClasses(el: HTMLElement, fadeClass: string, chromeClass: string): string {
  const kept: string[] = [];
  for (const token of el.classList) {
    if (token !== fadeClass && token !== chromeClass) kept.push(token);
  }
  return kept.join(" ");
}

function stripFadeStyle(el: HTMLElement): string {
  const raw = el.getAttribute("style");
  if (!raw) return "";
  if (el.dataset.word === undefined) return raw;
  return raw
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part && !/^animation-delay\s*:/i.test(part))
    .join("; ");
}

type IgnoredAttrsFor = (el: HTMLElement) => ReadonlySet<string> | undefined;

function sameBaseElement(
  live: HTMLElement,
  next: HTMLElement,
  fadeClass: string,
  chromeClass: string,
  ignoredAttrs?: ReadonlySet<string>,
): boolean {
  if (live.tagName !== next.tagName) return false;
  if (
    stripFadeClasses(live, fadeClass, chromeClass) !==
    stripFadeClasses(next, fadeClass, chromeClass)
  ) {
    return false;
  }
  if (!ignoredAttrs?.has("style") && stripFadeStyle(live) !== stripFadeStyle(next)) return false;
  const names = new Set([...live.getAttributeNames(), ...next.getAttributeNames()]);
  for (const name of names) {
    if (name === "class" || name === "style" || name === "data-word" || ignoredAttrs?.has(name))
      continue;
    if (live.getAttribute(name) !== next.getAttribute(name)) return false;
  }
  return true;
}

function hasFadeAnnotation(el: HTMLElement, fadeClass: string, chromeClass: string): boolean {
  return (
    el.dataset.word !== undefined ||
    (fadeClass !== "" && el.classList.contains(fadeClass)) ||
    (chromeClass !== "" && el.classList.contains(chromeClass))
  );
}

function canReuse(
  live: Node,
  next: Node,
  fadeClass: string,
  chromeClass: string,
  ignoredAttrsFor?: IgnoredAttrsFor,
): boolean {
  if (live instanceof Text) return next instanceof Text;
  if (live instanceof HTMLElement && next instanceof HTMLElement) {
    const word = live.dataset.word;
    const nextWord = next.dataset.word;
    if (live.tagName === "SPAN" && (word !== undefined || nextWord !== undefined)) {
      return next.tagName === "SPAN" && word === nextWord;
    }
    if (fadeClass && next.classList.contains(fadeClass)) return false;
    if (word !== undefined && nextWord !== undefined && word !== nextWord) return false;
    const ignoredAttrs = ignoredAttrsFor?.(live);
    if (
      !ignoredAttrs &&
      !hasFadeAnnotation(live, fadeClass, chromeClass) &&
      !hasFadeAnnotation(next, fadeClass, chromeClass)
    ) {
      return live.cloneNode(false).isEqualNode(next.cloneNode(false));
    }
    return sameBaseElement(live, next, fadeClass, chromeClass, ignoredAttrs);
  }
  return live.cloneNode(false).isEqualNode(next.cloneNode(false));
}

function markChrome(node: Node, chromeClass: string): void {
  if (!chromeClass || !(node instanceof HTMLElement)) return;
  if (CHROME_TAGS.has(node.tagName)) node.classList.add(chromeClass);
  for (const el of node.querySelectorAll("li, blockquote, hr, tr")) {
    el.classList.add(chromeClass);
  }
}

function removeUntil(start: ChildNode | null, stop: ChildNode | null): void {
  let node = start;
  while (node && node !== stop) {
    const after: ChildNode | null = node.nextSibling;
    node.remove();
    node = after;
  }
}

function patchChildren(
  live: Node,
  next: Node,
  fadeClass: string,
  chromeClass: string,
  animateChrome: boolean,
  ignoredAttrsFor?: IgnoredAttrsFor,
): void {
  let from = live.firstChild;
  if (from instanceof SVGElement && from.dataset.renLinkIcon === "start") from = from.nextSibling;
  for (const to of Array.from(next.childNodes)) {
    let match = from;
    while (match && !canReuse(match, to, fadeClass, chromeClass, ignoredAttrsFor)) {
      match = to instanceof Text || mountedContent.has(match) ? null : match.nextSibling;
    }
    if (!match) {
      if (animateChrome) markChrome(to, chromeClass);
      live.insertBefore(to, from);
      continue;
    }
    removeUntil(from, match);
    const updateMounted = mountedContent.get(match);
    if (updateMounted && to instanceof HTMLElement) {
      updateMounted(to);
    } else if (match instanceof Text && to instanceof Text) {
      if (match.data !== to.data) {
        if (to.data.startsWith(match.data)) match.appendData(to.data.slice(match.length));
        else match.data = to.data;
      }
    } else {
      patchChildren(match, to, fadeClass, chromeClass, animateChrome, ignoredAttrsFor);
    }
    from = match.nextSibling;
  }
  const last = live.lastChild;
  removeUntil(from, last instanceof SVGElement && last.dataset.renLinkIcon === "end" ? last : null);
}

export function resolveMarkdownStreamed(
  alreadyStreamed: boolean,
  hydrating: boolean,
  streaming: boolean,
  liveArrival: boolean,
): boolean {
  return alreadyStreamed || (!hydrating && (streaming || liveArrival));
}

function normalizeTextPrefix(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function activeSelectionRanges(doc: Document): Range[] {
  const view = doc.defaultView ?? (typeof window !== "undefined" ? window : null);
  const selection = view?.getSelection();
  if (!selection) return [];
  const count = selection.rangeCount;
  if (count === 0) return [];
  const ranges: Range[] = [];
  for (let i = 0; i < count; i++) {
    const range = selection.getRangeAt(i);
    if (!range.collapsed) ranges.push(range);
  }
  return ranges;
}

function rangesIntersectNode(ranges: readonly Range[], node: Node): boolean {
  for (const range of ranges) {
    if (range.intersectsNode(node)) return true;
  }
  return false;
}

function releaseFades(fades: Map<number, HTMLElement>, before: number, fadeClass: string): void {
  for (const [at, el] of fades) {
    if (at >= before) break;
    fades.delete(at);
    if (isAtomicChip(el)) {
      el.classList.remove(fadeClass);
      el.style.removeProperty("animation-delay");
      if (!el.className) el.removeAttribute("class");
      if (!el.style.length) el.removeAttribute("style");
      delete el.dataset.word;
    } else {
      const beforeWord = el.previousSibling;
      const afterWord = el.nextSibling;
      const text = beforeWord instanceof Text ? beforeWord : document.createTextNode("");
      text.appendData(el.textContent);
      if (afterWord instanceof Text) {
        text.appendData(afterWord.data);
        afterWord.remove();
      }
      if (text === beforeWord) el.remove();
      else el.replaceWith(text);
    }
  }
}

export function createBlockPatcher(
  root: HTMLElement,
  blockClass: string,
  fadeClass: string,
  chromeClass = "",
  ignoredAttrsFor?: IgnoredAttrsFor,
  initialBlocks: readonly string[] = [],
): BlockPatcher {
  let shown: BlockSummary[] = initialBlocks.map((html) => ({
    html,
    text: parseBlock(html).textContent,
  }));
  let shownText = shown.map((block) => block.text).join("");
  let batches: FadePlan["batches"] = [];
  let unwrapTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearTimer = () => {
    if (unwrapTimer !== null) {
      clearTimeout(unwrapTimer);
      unwrapTimer = null;
    }
  };

  const scheduleUnwrap = () => {
    clearTimer();
    if (disposed || !shown.some((block) => block.fades?.size)) return;
    unwrapTimer = setTimeout(() => {
      unwrapTimer = null;
      if (disposed || !root.isConnected) return;
      if (rangesIntersectNode(activeSelectionRanges(root.ownerDocument), root)) {
        scheduleUnwrap();
        return;
      }
      for (const block of shown) {
        if (block.fades?.size) releaseFades(block.fades, Infinity, fadeClass);
      }
      batches = [];
    }, UNWRAP_DELAY_MS);
  };

  const dispose = () => {
    disposed = true;
    clearTimer();
  };

  const patch: BlockPatcher = (
    blocks: readonly string[],
    hydrating: boolean,
    streaming = false,
  ): Element[] => {
    const parsed = new Map<BlockSummary, DocumentFragment>();
    const next = blocks.map((html, i) => {
      const existing = shown[i];
      if (existing?.html === html) return existing;
      const content = parseBlock(html);
      const summary = { html, text: content.textContent };
      parsed.set(summary, content);
      return summary;
    });
    const nextText = next.map((block) => block.text).join("");
    const now = performance.now();
    const plan = planFade(shownText, nextText, hydrating, batches, now);
    const animateChrome =
      Boolean(chromeClass) &&
      !hydrating &&
      normalizeTextPrefix(nextText).startsWith(normalizeTextPrefix(shownText));
    const changed: Element[] = [];
    const images: HTMLImageElement[] = [];
    const pending: { el: Element; summary: BlockSummary; content: DocumentFragment }[] = [];
    const targets: BlockTarget[] = [];
    const update = (el: Element, content: DocumentFragment) =>
      patchChildren(el, content, fadeClass, chromeClass, animateChrome, ignoredAttrsFor);
    const hasExpiredFades = next.some((_, i) => {
      const previous = shown[i]?.fades;
      const oldest = previous?.keys().next().value;
      return oldest !== undefined && oldest < plan.wrapFrom;
    });
    const selectedRanges = hasExpiredFades ? activeSelectionRanges(root.ownerDocument) : [];
    let offset = 0;
    for (const [i, summary] of next.entries()) {
      const start = offset;
      offset += summary.text.length;
      const previous = shown[i]?.fades;
      let blockPlan = plan;
      const oldest = previous?.keys().next().value;
      if (previous && oldest !== undefined && oldest < plan.wrapFrom) {
        if (rangesIntersectNode(selectedRanges, root.children[i] ?? root)) {
          blockPlan = { ...plan, wrapFrom: oldest };
        } else {
          releaseFades(previous, plan.wrapFrom, fadeClass);
        }
      }
      const content = parsed.get(summary);
      if (!content) continue;
      const el = root.children[i] ?? root.appendChild(document.createElement("div"));
      changed.push(el);
      images.push(...el.querySelectorAll("img"));
      el.className = blockClass;
      if (blockPlan.wrapFrom >= start + summary.text.trimEnd().length) {
        update(el, content);
        continue;
      }
      collectBlockTargets(targets, content, start, blockPlan, previous);
      pending.push({ el, summary, content });
    }
    applyTargets(targets, plan.fresh, fadeClass);
    for (const { el, summary, content } of pending) {
      update(el, content);
      const fades = new Map<number, HTMLElement>();
      for (const word of el.querySelectorAll<HTMLElement>("[data-word]")) {
        fades.set(Number(word.dataset.word), word);
      }
      summary.fades = fades;
    }
    const latest = plan.batches.at(-1);
    if (latest?.from === plan.fresh) latest.at = performance.now();
    while (root.children.length > next.length && root.lastElementChild) {
      images.push(...root.lastElementChild.querySelectorAll("img"));
      root.lastElementChild.remove();
    }
    for (const image of images.filter((img) => !root.contains(img))) {
      const copies = changed.flatMap((el) => Array.from(el.querySelectorAll("img")));
      copies.find((img) => !images.includes(img) && img.isEqualNode(image))?.replaceWith(image);
    }

    shown = next;
    shownText = nextText;
    batches = plan.batches;
    if (streaming) clearTimer();
    else if (pending.length || unwrapTimer === null) scheduleUnwrap();
    return changed;
  };
  patch.dispose = dispose;
  return patch;
}
