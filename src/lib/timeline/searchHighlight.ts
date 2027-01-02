import { findTextMatches } from "./timelineSearch";

const BLOCK_TAGS = new Set([
  "P",
  "LI",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "PRE",
  "BLOCKQUOTE",
  "TD",
  "TH",
]);
const MATCH_HIGHLIGHT = "ren-search";
const ACTIVE_HIGHLIGHT = "ren-search-active";

interface TextBlock {
  nodes: Node[];
  chunks: string[];
}

function hasTextNode(root: Element): boolean {
  return document.createTreeWalker(root, NodeFilter.SHOW_TEXT).nextNode() !== null;
}

function collectTextBlocks(root: Element): TextBlock[] {
  if (root.closest("[data-search-skip]")) return [];
  const blocks: TextBlock[] = [];
  let current: Element | null = null;
  let active: TextBlock | null = null;

  const pushText = (node: Node, activeBlock: Element) => {
    if (activeBlock !== current || active === null) {
      current = activeBlock;
      active = { nodes: [], chunks: [] };
      blocks.push(active);
    }
    active.nodes.push(node);
    active.chunks.push(node.nodeValue ?? "");
  };

  const walk = (parent: Element, activeBlock: Element) => {
    for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
      if (child.nodeType === 3) {
        pushText(child, activeBlock);
        continue;
      }
      if (!(child instanceof Element)) continue;
      if (child.hasAttribute("data-search-skip")) {
        if (current !== null && hasTextNode(child)) {
          current = null;
          active = null;
        }
        continue;
      }
      const nextBlock =
        BLOCK_TAGS.has(child.tagName) || child.hasAttribute("data-search-text")
          ? child
          : activeBlock;
      walk(child, nextBlock);
    }
  };

  walk(root, root);
  return blocks;
}

export function findRowRanges(row: Element, pattern: RegExp): Range[] {
  const ranges: Range[] = [];
  for (const root of row.querySelectorAll("[data-search-text]")) {
    if (root.parentElement?.closest("[data-search-text]")) continue;
    for (const { nodes, chunks } of collectTextBlocks(root)) {
      for (const { start, end } of findTextMatches(chunks, pattern)) {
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
