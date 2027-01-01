import { findTextMatches } from "./timelineSearch";

const BLOCK_SELECTOR = "p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, td, th, [data-search-text]";
const MATCH_HIGHLIGHT = "ren-search";
const ACTIVE_HIGHLIGHT = "ren-search-active";

function collectTextBlocks(root: Element): Node[][] {
  const blocks: Node[][] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current: Element | null = null;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const parent = node.parentElement;
    if (!parent || parent.closest("[data-search-skip]")) {
      current = null;
      continue;
    }
    const block = parent.closest(BLOCK_SELECTOR);
    if (block !== current) {
      current = block;
      blocks.push([]);
    }
    blocks[blocks.length - 1]?.push(node);
  }
  return blocks;
}

export function findRowRanges(row: Element, pattern: RegExp): Range[] {
  const ranges: Range[] = [];
  for (const root of row.querySelectorAll("[data-search-text]")) {
    if (root.parentElement?.closest("[data-search-text]")) continue;
    for (const nodes of collectTextBlocks(root)) {
      for (const { start, end } of findTextMatches(
        nodes.map((node) => node.nodeValue ?? ""),
        pattern,
      )) {
        const startNode = nodes[start.chunk];
        const endNode = nodes[end.chunk];
        if (!startNode || !endNode) continue;
        const range = document.createRange();
        range.setStart(startNode, start.offset);
        range.setEnd(endNode, end.offset);
        ranges.push(range);
      }
    }
  }
  return ranges;
}

interface PaintedHighlights {
  highlights: HighlightRegistry;
  ranges: readonly Range[];
  matchHighlight: Highlight;
  activeHighlight: Highlight;
  active: Range | undefined;
  activeInRanges: boolean;
}

let painted: PaintedHighlights | null = null;

function highlightRegistry(): HighlightRegistry | null {
  if (typeof Highlight === "undefined" || typeof CSS === "undefined") return null;
  return (CSS as { highlights?: HighlightRegistry }).highlights ?? null;
}

export function paintSearchHighlights(ranges: readonly Range[], active: Range | undefined): void {
  const highlights = highlightRegistry();
  if (!highlights) return;
  if (
    painted?.highlights === highlights &&
    painted.ranges === ranges &&
    highlights.get(MATCH_HIGHLIGHT) === painted.matchHighlight &&
    highlights.get(ACTIVE_HIGHLIGHT) === painted.activeHighlight
  ) {
    if (painted.active === active) return;
    if (painted.active) {
      painted.activeHighlight.delete(painted.active);
      if (painted.activeInRanges) painted.matchHighlight.add(painted.active);
    }
    let activeInRanges = false;
    if (active) {
      activeInRanges = painted.matchHighlight.delete(active);
      painted.activeHighlight.add(active);
    }
    painted.active = active;
    painted.activeInRanges = activeInRanges;
    return;
  }
  const matchHighlight = new Highlight();
  let activeInRanges = false;
  for (const range of ranges) {
    if (range === active) activeInRanges = true;
    else matchHighlight.add(range);
  }
  const activeHighlight = active ? new Highlight(active) : new Highlight();
  highlights.set(MATCH_HIGHLIGHT, matchHighlight);
  highlights.set(ACTIVE_HIGHLIGHT, activeHighlight);
  painted = {
    highlights,
    ranges,
    matchHighlight,
    activeHighlight,
    active,
    activeInRanges,
  };
}

export function clearSearchHighlights(): void {
  painted = null;
  const highlights = highlightRegistry();
  if (!highlights) return;
  highlights.delete(MATCH_HIGHLIGHT);
  highlights.delete(ACTIVE_HIGHLIGHT);
}
