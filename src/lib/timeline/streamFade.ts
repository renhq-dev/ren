const BURST_STAGGER_MIN_WORDS = 4;
const BURST_STAGGER_MAX_MS = 240;
const BURST_STAGGER_PER_WORD_MS = 10;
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
}

interface ParsedBlock extends BlockSummary {
  content: DocumentFragment;
}

interface BlockPatcher {
  (blocks: readonly string[], hydrating: boolean, streaming?: boolean): void;
  dispose: () => void;
}

interface WordEntry {
  index: number;
  length: number;
  at: number;
}

export const mountedContent = new WeakMap<Node, (next: HTMLElement) => void>();

const CHROME_TAGS = new Set(["LI", "BLOCKQUOTE", "HR", "TR"]);

type BlockTarget =
  | { kind: "text"; node: Text; words: WordEntry[] }
  | { kind: "chip"; el: HTMLElement; at: number; fresh: boolean };

export function burstDelayMs(index: number, freshCount: number): number {
  if (freshCount < BURST_STAGGER_MIN_WORDS) return 0;
  return Math.min(
    BURST_STAGGER_MAX_MS,
    Math.round(
      (index / Math.max(1, freshCount - 1)) *
        Math.min(BURST_STAGGER_MAX_MS, freshCount * BURST_STAGGER_PER_WORD_MS),
    ),
  );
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

function parseBlock(html: string): ParsedBlock {
  const template = document.createElement("template");
  template.innerHTML = html;
  const content = template.content;
  const text = content.textContent;
  return { html, text, content };
}

function isAtomicChip(node: Node): node is HTMLElement {
  if (!(node instanceof HTMLElement)) return false;
  if (node.classList.contains("ren-file-link")) return true;
  return node.tagName === "CODE" && node.parentElement?.tagName !== "PRE";
}

function innerWrapFromFor(chipStart: number, plan: FadePlan): number {
  for (const batch of plan.batches) {
    if (batch.from > chipStart) return batch.from;
  }
  return plan.fresh;
}

function collectBlockTargets(block: ParsedBlock, start: number, plan: FadePlan): BlockTarget[] {
  const walker = document.createTreeWalker(
    block.content,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  const result: BlockTarget[] = [];
  let offset = start;
  let skipInside: HTMLElement | null = null;
  let activeChip: HTMLElement | null = null;
  let activeChipWrapFrom = plan.wrapFrom;

  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node instanceof Text) {
      const { length } = node;
      if (skipInside) {
        if (skipInside.contains(node)) {
          offset += length;
          continue;
        }
        skipInside = null;
      }
      if (activeChip && !activeChip.contains(node)) {
        activeChip = null;
        activeChipWrapFrom = plan.wrapFrom;
      }
      const wrapFrom = activeChip ? Math.max(plan.wrapFrom, activeChipWrapFrom) : plan.wrapFrom;
      if (offset + length > wrapFrom && !(node.parentNode instanceof SVGElement)) {
        const words: WordEntry[] = [];
        const pattern = /\S+/g;
        pattern.lastIndex = Math.max(0, wrapFrom - offset);
        for (const match of node.data.matchAll(pattern)) {
          const at = offset + match.index;
          words.push({ index: match.index, length: match[0].length, at });
        }
        if (words.length > 0) result.push({ kind: "text", node, words });
      }
      offset += length;
      continue;
    }

    if (node instanceof HTMLElement) {
      if (skipInside) {
        if (skipInside.contains(node)) continue;
        skipInside = null;
      }
      if (activeChip && !activeChip.contains(node)) {
        activeChip = null;
        activeChipWrapFrom = plan.wrapFrom;
      }
      if (!activeChip && isAtomicChip(node)) {
        const chipLength = node.textContent.length;
        const chipStart = offset;
        const chipEnd = chipStart + chipLength;
        if (chipLength > 0 && chipEnd > plan.wrapFrom) {
          if (chipStart >= plan.fresh) {
            result.push({ kind: "chip", el: node, at: chipStart, fresh: true });
            skipInside = node;
          } else {
            if (chipStart >= plan.wrapFrom) {
              result.push({ kind: "chip", el: node, at: chipStart, fresh: false });
            }
            activeChip = node;
            activeChipWrapFrom = innerWrapFromFor(chipStart, plan);
          }
        }
      }
    }
  }
  return result;
}

function applyTargets(
  targets: readonly BlockTarget[],
  plan: FadePlan,
  fadeClass: string,
  freshCount: number,
  nextFreshIndex: () => number,
): void {
  for (const target of targets) {
    if (target.kind === "chip") {
      target.el.dataset.word = String(target.at);
      if (target.fresh) {
        target.el.classList.add(fadeClass);
        const delayMs = burstDelayMs(nextFreshIndex(), freshCount);
        if (delayMs > 0) target.el.style.animationDelay = `${delayMs}ms`;
      }
      continue;
    }
    const { node, words } = target;
    const delays = words.map((w) =>
      w.at >= plan.fresh ? burstDelayMs(nextFreshIndex(), freshCount) : -1,
    );
    for (let j = words.length - 1; j >= 0; j--) {
      const w = words[j];
      if (!w) continue;
      const word = node.splitText(w.index);
      word.splitText(w.length);
      const span = document.createElement("span");
      span.dataset.word = String(w.at);
      if (w.at >= plan.fresh) {
        span.className = fadeClass;
        const delayMs = delays[j] ?? 0;
        if (delayMs > 0) span.style.animationDelay = `${delayMs}ms`;
      }
      word.replaceWith(span);
      span.append(word);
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
  const names = new Set<string>();
  for (const attr of live.attributes) {
    if (
      attr.name !== "class" &&
      attr.name !== "style" &&
      attr.name !== "data-word" &&
      !ignoredAttrs?.has(attr.name)
    ) {
      names.add(attr.name);
    }
  }
  for (const attr of next.attributes) {
    if (
      attr.name !== "class" &&
      attr.name !== "style" &&
      attr.name !== "data-word" &&
      !ignoredAttrs?.has(attr.name)
    ) {
      names.add(attr.name);
    }
  }
  for (const name of names) {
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
    if (
      live.tagName === "SPAN" &&
      (live.dataset.word !== undefined || next.dataset.word !== undefined)
    ) {
      return (
        next.tagName === "SPAN" &&
        live.dataset.word !== undefined &&
        live.dataset.word === next.dataset.word
      );
    }
    if (fadeClass !== "" && next.classList.contains(fadeClass)) return false;
    if (
      live.dataset.word !== undefined &&
      next.dataset.word !== undefined &&
      live.dataset.word !== next.dataset.word
    ) {
      return false;
    }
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
  removeUntil(from, null);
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

function selectionIntersectsNode(node: Node, doc: Document): boolean {
  const view = doc.defaultView ?? (typeof window !== "undefined" ? window : null);
  const selection = view?.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i);
    if (!range.collapsed && range.intersectsNode(node)) return true;
  }
  return false;
}

export function unwrapWordSpans(root: HTMLElement): number {
  const spans = root.querySelectorAll<HTMLSpanElement>("span[data-word]");
  if (spans.length === 0 || selectionIntersectsNode(root, root.ownerDocument)) return 0;
  const dirtyParents = new Set<Node>();
  for (const span of spans) {
    const parent = span.parentNode;
    if (!parent) continue;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
    dirtyParents.add(parent);
  }
  for (const parent of dirtyParents) {
    if (parent.isConnected) parent.normalize();
  }
  return spans.length;
}

export function createBlockPatcher(
  root: HTMLElement,
  blockClass: string,
  fadeClass: string,
  chromeClass = "",
  ignoredAttrsFor?: IgnoredAttrsFor,
  initialBlocks?: readonly string[],
): BlockPatcher {
  let shown: BlockSummary[] = initialBlocks
    ? initialBlocks.map((html) => ({ html, text: parseBlock(html).text }))
    : [];
  let shownText = shown.map((block) => block.text).join("");
  let batches: FadePlan["batches"] = [];
  let hasWordSpans = false;
  let wrapFloor: number | null = null;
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
    if (disposed || !hasWordSpans) return;
    unwrapTimer = setTimeout(() => {
      unwrapTimer = null;
      if (disposed || !root.isConnected) return;
      if (selectionIntersectsNode(root, root.ownerDocument)) {
        scheduleUnwrap();
        return;
      }
      unwrapWordSpans(root);
      if (!root.querySelector("span[data-word]")) {
        hasWordSpans = false;
      }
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
  ): void => {
    const parsed: (ParsedBlock | null)[] = [];
    const next: BlockSummary[] = [];
    for (const [i, html] of blocks.entries()) {
      const existing = shown.at(i);
      if (existing?.html === html) {
        parsed.push(null);
        next.push(existing);
      } else {
        const block = parseBlock(html);
        parsed.push(block);
        next.push({ html: block.html, text: block.text });
      }
    }
    const nextText = next.map((block) => block.text).join("");
    const now = performance.now();
    const plan = planFade(shownText, nextText, hydrating, batches, now);
    if (
      wrapFloor !== null &&
      wrapFloor < plan.wrapFrom &&
      !hydrating &&
      selectionIntersectsNode(root, root.ownerDocument) &&
      nextText.startsWith(shownText.trimEnd())
    ) {
      plan.wrapFrom = wrapFloor;
    }
    const animateChrome =
      Boolean(chromeClass) &&
      !hydrating &&
      normalizeTextPrefix(nextText).startsWith(normalizeTextPrefix(shownText));
    const images = Array.from(root.querySelectorAll("img"));
    const pendingBlocks: { block: ParsedBlock; el: Element; start: number }[] = [];
    let start = 0;
    for (const [i, summary] of next.entries()) {
      const freshBlock = parsed[i];
      if (freshBlock) {
        const el = root.children[i] ?? root.appendChild(document.createElement("div"));
        el.className = blockClass;
        if (plan.wrapFrom < start + freshBlock.text.trimEnd().length) {
          pendingBlocks.push({ block: freshBlock, el, start });
        } else {
          patchChildren(
            el,
            freshBlock.content,
            fadeClass,
            chromeClass,
            animateChrome,
            ignoredAttrsFor,
          );
        }
      }
      start += summary.text.length;
    }
    let addedWordSpans = false;
    if (pendingBlocks.length > 0) {
      let freshCount = 0;
      const prepared: Array<
        (typeof pendingBlocks)[number] & { targets: ReturnType<typeof collectBlockTargets> }
      > = [];
      for (const entry of pendingBlocks) {
        const targets = collectBlockTargets(entry.block, entry.start, plan);
        for (const target of targets) {
          if (target.kind === "chip") {
            if (target.fresh) freshCount++;
          } else {
            addedWordSpans = true;
            for (const w of target.words) {
              if (w.at >= plan.fresh) freshCount++;
            }
          }
        }
        prepared.push({ ...entry, targets });
      }
      let freshIndex = 0;
      const nextFreshIndex = () => freshIndex++;
      for (const { block, el, targets } of prepared) {
        applyTargets(targets, plan, fadeClass, freshCount, nextFreshIndex);
        patchChildren(el, block.content, fadeClass, chromeClass, animateChrome, ignoredAttrsFor);
      }
      const latest = plan.batches.at(-1);
      if (latest?.from === plan.fresh) latest.at = performance.now();
    }
    removeUntil(root.children[next.length] ?? null, null);
    for (const image of images.filter((img) => !root.contains(img))) {
      const copies = Array.from(root.querySelectorAll("img"));
      copies.find((img) => !images.includes(img) && img.isEqualNode(image))?.replaceWith(image);
    }

    shown = next;
    shownText = nextText;
    batches = plan.batches;
    if (!streaming || hydrating) wrapFloor = null;
    else if (parsed.some(Boolean)) wrapFloor = addedWordSpans ? plan.wrapFrom : null;
    if (addedWordSpans) hasWordSpans = true;
    if (streaming) {
      clearTimer();
    } else if (hasWordSpans && (addedWordSpans || unwrapTimer === null)) {
      scheduleUnwrap();
    }
  };
  patch.dispose = dispose;
  return patch;
}
