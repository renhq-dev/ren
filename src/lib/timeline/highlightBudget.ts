const MAX_HIGHLIGHT_CHARS = 200_000;
const MAX_LINE_CHARS = 4096;

export function exceedsHighlightBudget(code: string): boolean {
  if (code.length > MAX_HIGHLIGHT_CHARS) return true;
  let start = 0;
  while (code.length - start > MAX_LINE_CHARS) {
    const end = code.indexOf("\n", start);
    if (end === -1 || end - start > MAX_LINE_CHARS) return true;
    start = end + 1;
  }
  return false;
}
