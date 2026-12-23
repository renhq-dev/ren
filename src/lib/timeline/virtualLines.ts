const VIRTUAL_LINE_THRESHOLD = 1000;
export const VIRTUAL_LINE_SLACK_COLS = 4;
export const LINE_HEIGHT_PX = 20;
export const DIFF_META_HEIGHT_PX = 26;
export const VIRTUAL_OVERSCAN_LINES = 40;

interface VirtualWindow {
  start: number;
  end: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
}

export function shouldVirtualizeLines(totalCount: number): boolean {
  return totalCount > VIRTUAL_LINE_THRESHOLD;
}

export function buildRowOffsets(heights: readonly number[]): Float64Array {
  const offsets = new Float64Array(heights.length + 1);
  for (let i = 0; i < heights.length; i++) {
    offsets[i + 1] = offsets[i] + heights[i];
  }
  return offsets;
}

function findRowAtOffset(offsets: ArrayLike<number>, target: number): number {
  const totalCount = offsets.length - 1;
  if (target <= 0) return 0;
  if (target >= offsets[totalCount]) return totalCount;
  let low = 0;
  let high = totalCount - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (offsets[mid + 1] <= target) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function computeVirtualWindow(input: {
  offsets: ArrayLike<number>;
  scrollTop: number;
  viewportHeight: number;
  overscan?: number;
}): VirtualWindow {
  const { offsets } = input;
  const overscan = input.overscan ?? VIRTUAL_OVERSCAN_LINES;
  const totalCount = offsets.length - 1;
  if (totalCount <= 0) {
    return { start: 0, end: 0, topSpacerPx: 0, bottomSpacerPx: 0, totalHeightPx: 0 };
  }
  const totalHeightPx = offsets[totalCount];
  const clampedScroll = Math.max(0, Math.min(input.scrollTop, totalHeightPx));
  const firstVisible = findRowAtOffset(offsets, clampedScroll);
  const bottomEdge = clampedScroll + Math.max(0, input.viewportHeight);
  let lastVisibleExclusive: number;
  if (firstVisible >= totalCount) {
    lastVisibleExclusive = totalCount;
  } else if (bottomEdge <= clampedScroll) {
    lastVisibleExclusive = firstVisible + 1;
  } else {
    let low = firstVisible + 1;
    let high = totalCount;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (offsets[mid] < bottomEdge) low = mid + 1;
      else high = mid;
    }
    lastVisibleExclusive = low;
  }
  const start = Math.max(0, firstVisible - overscan);
  const end = Math.min(totalCount, lastVisibleExclusive + overscan);
  return {
    start,
    end,
    topSpacerPx: offsets[start],
    bottomSpacerPx: totalHeightPx - offsets[end],
    totalHeightPx,
  };
}

export function computeLineRangeScrollTop(input: {
  startLine: number;
  endLine: number;
  viewportHeight: number;
  rowHeight?: number;
  paddingTop?: number;
}): number {
  const rowHeight = input.rowHeight ?? LINE_HEIGHT_PX;
  const paddingTop = input.paddingTop ?? 0;
  const firstIndex = Math.max(0, input.startLine - 1);
  const lastIndex = Math.max(firstIndex, input.endLine - 1);
  const top = paddingTop + firstIndex * rowHeight;
  const span = (lastIndex - firstIndex + 1) * rowHeight;
  const room = Math.max(0, input.viewportHeight);
  return Math.max(0, span < room * 0.6 ? top - (room - span) / 3 : top - rowHeight * 2);
}

export function lineColumns(text: string, tabSize = 4, startCol = 0): number {
  const width = tabSize > 0 ? tabSize : 4;
  let col = startCol;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 9) col += width - (col % width);
    else if (
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xff60)
    ) {
      col += 2;
    } else {
      col += 1;
    }
  }
  return col;
}
