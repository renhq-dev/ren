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

interface ParsedBlock extends BlockSummary {
  content: DocumentFragment;
}

interface BlockPatcher {
  (blocks: readonly string[], hydrating: boolean, streaming?: boolean): Element[];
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

function parseBlock(html: string): ParsedBlock {
  const template = document.createElement("template");
  template.innerHTML = html;
  const content = template.content;
  const text = content.textContent;
  return { html, text, content };
}

function isAtomicChip(node: HTMLElement): boolean {
  if (node.classList.contains("ren-file-link")) return true;
  return node.tagName === "CODE" && node.parentElement?.tagName !== "PRE";
}

function collectBlockTargets(
  block: ParsedBlock,
  start: number,
  plan: FadePlan,
  previous: BlockSummary["fades"],
): BlockTarget[] {
  const walker = document.createTreeWalker(
    block.content,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  const result: BlockTarget[] = [];
  let offset = start;
  let skipInside: HTMLElement | null = null;
  let activeChip: HTMLElement | null = null;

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
      const { wrapFrom } = plan;
      if (offset + length > wrapFrom && !(node.parentNode instanceof SVGElement)) {
        const words: WordEntry[] = [];
        const pattern = /\S+/g;
        pattern.lastIndex = Math.max(0, wrapFrom - offset);
        for (const match of node.data.matchAll(pattern)) {
          const at = offset + match.index;
          if (at < plan.fresh) {
            const prior = previous?.get(at);
            if (!prior || isAtomicChip(prior)) {
              const last = words.at(-1);
              if (last) last.length = match.index + match[0].length - last.index;
              continue;
            }
          }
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
    const runs: (WordEntry & { delay: number })[] = [];
    for (const word of words) {
      const delay = word.at >= plan.fresh ? burstDelayMs(nextFreshIndex(), freshCount) : -1;
      const last = runs.at(-1);
      if (last && delay >= 0 && last.delay === delay) {
        last.length = word.index + word.length - last.index;
      } else {
        runs.push({ ...word, delay });
      }
    }
    for (const run of runs.reverse()) {
      const word = node.splitText(run.index);
      word.splitText(run.length);
      const span = document.createElement("span");
      span.dataset.word = String(run.at);
      if (run.delay >= 0) {
        span.className = fadeClass;
        if (run.delay > 0) span.style.animationDelay = `${run.delay}ms`;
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
  initialBlocks?: readonly string[],
): BlockPatcher {
  let shown: BlockSummary[] = initialBlocks
    ? initialBlocks.map((html) => ({ html, text: parseBlock(html).text }))
    : [];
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
      if (selectionIntersectsNode(root, root.ownerDocument)) {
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
    const animateChrome =
      Boolean(chromeClass) &&
      !hydrating &&
      normalizeTextPrefix(nextText).startsWith(normalizeTextPrefix(shownText));
    const changed: Element[] = [];
    const images: HTMLImageElement[] = [];
    const pending: {
      block: ParsedBlock;
      el: Element;
      summary: BlockSummary;
      targets: BlockTarget[];
    }[] = [];
    let freshCount = 0;
    let start = 0;
    for (const [i, summary] of next.entries()) {
      const freshBlock = parsed[i];
      const previous = shown[i]?.fades;
      let blockPlan = plan;
      const oldest = previous?.size ? previous.keys().next().value : undefined;
      if (previous && oldest !== undefined && oldest < plan.wrapFrom) {
        if (selectionIntersectsNode(root.children[i] ?? root, root.ownerDocument)) {
          blockPlan = { ...plan, wrapFrom: oldest };
        } else {
          releaseFades(previous, plan.wrapFrom, fadeClass);
        }
      }
      if (freshBlock) {
        const el = root.children[i] ?? root.appendChild(document.createElement("div"));
        changed.push(el);
        images.push(...el.querySelectorAll("img"));
        el.className = blockClass;
        if (blockPlan.wrapFrom < start + freshBlock.text.trimEnd().length) {
          const targets = collectBlockTargets(freshBlock, start, blockPlan, previous);
          for (const target of targets) {
            if (target.kind === "chip") {
              if (target.fresh) freshCount++;
            } else {
              for (const word of target.words) {
                if (word.at >= plan.fresh) freshCount++;
              }
            }
          }
          pending.push({ block: freshBlock, el, summary, targets });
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
    let freshIndex = 0;
    const nextFreshIndex = () => freshIndex++;
    for (const { block, el, summary, targets } of pending) {
      applyTargets(targets, plan, fadeClass, freshCount, nextFreshIndex);
      patchChildren(el, block.content, fadeClass, chromeClass, animateChrome, ignoredAttrsFor);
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
