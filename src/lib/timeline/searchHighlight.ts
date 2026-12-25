import { findTextMatches } from "./timelineSearch";

const BLOCK_SELECTOR = "p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, td, th, [data-search-text]";
const MATCH_HIGHLIGHT = "ren-search";
const ACTIVE_HIGHLIGHT = "ren-search-active";

function collectTextBlocks(root: Element): Text[][] {
  const blocks: Text[][] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current: Element | null = null;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (!parent || parent.closest("[data-search-skip]")) continue;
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
        nodes.map((node) => node.data),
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

function highlightRegistry(): HighlightRegistry | null {
  if (typeof Highlight === "undefined" || typeof CSS === "undefined") return null;
  return (CSS as { highlights?: HighlightRegistry }).highlights ?? null;
}

export function paintSearchHighlights(ranges: readonly Range[], active: Range | undefined): void {
  const highlights = highlightRegistry();
  if (!highlights) return;
  highlights.set(MATCH_HIGHLIGHT, new Highlight(...ranges.filter((range) => range !== active)));
  highlights.set(ACTIVE_HIGHLIGHT, active ? new Highlight(active) : new Highlight());
}

export function clearSearchHighlights(): void {
  const highlights = highlightRegistry();
  if (!highlights) return;
  highlights.delete(MATCH_HIGHLIGHT);
  highlights.delete(ACTIVE_HIGHLIGHT);
}
