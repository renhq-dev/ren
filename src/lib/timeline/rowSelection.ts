export function captureRowCharOffset(
  rowEl: Element,
  targetNode: Node,
  targetOffset: number,
): number {
  let chars = 0;
  const walk = (node: Node): boolean => {
    if (node.nodeType === 3) {
      const len = (node.nodeValue ?? "").length;
      if (node === targetNode) {
        chars += Math.max(0, Math.min(targetOffset, len));
        return true;
      }
      chars += len;
      return false;
    }
    if (!(node instanceof Element)) return false;
    if (node !== rowEl && node.getAttribute("aria-hidden") === "true") {
      return node === targetNode || node.contains(targetNode);
    }
    const children = node.childNodes;
    if (node === targetNode) {
      const limit = Math.max(0, Math.min(targetOffset, children.length));
      for (let i = 0; i < limit; i++) {
        const child = children[i];
        if (child && walk(child)) return true;
      }
      return true;
    }
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child && walk(child)) return true;
    }
    return false;
  };
  walk(rowEl);
  return chars;
}

export function resolveRowCharOffset(
  rowEl: Element,
  targetChars: number,
): { node: Node; offset: number } {
  const state: {
    remaining: number;
    lastText: Node | null;
    lastTextLen: number;
    fallbackContainer: Element;
  } = {
    remaining: Math.max(0, targetChars),
    lastText: null,
    lastTextLen: 0,
    fallbackContainer: rowEl,
  };

  const walk = (node: Node): { node: Node; offset: number } | null => {
    if (node.nodeType === 3) {
      const len = (node.nodeValue ?? "").length;
      if (state.remaining <= len) return { node, offset: state.remaining };
      state.remaining -= len;
      state.lastText = node;
      state.lastTextLen = len;
      return null;
    }
    if (!(node instanceof Element)) return null;
    if (node !== rowEl && node.getAttribute("aria-hidden") === "true") return null;
    if (node !== rowEl && state.fallbackContainer === rowEl) state.fallbackContainer = node;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      const hit = walk(child);
      if (hit) return hit;
    }
    return null;
  };

  const exact = walk(rowEl);
  if (exact) return exact;
  if (state.lastText) return { node: state.lastText, offset: state.lastTextLen };
  return { node: state.fallbackContainer, offset: state.fallbackContainer.childNodes.length };
}

export function applySelectionEndpoints(
  doc: Document,
  selection: Selection,
  anchor: { node: Node; offset: number },
  focus: { node: Node; offset: number },
): void {
  if (typeof selection.setBaseAndExtent === "function") {
    selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    return;
  }
  let start = anchor;
  let end = focus;
  if (anchor.node === focus.node) {
    if (anchor.offset > focus.offset) {
      start = focus;
      end = anchor;
    }
  } else if (
    (anchor.node.compareDocumentPosition(focus.node) & Node.DOCUMENT_POSITION_PRECEDING) !==
    0
  ) {
    start = focus;
    end = anchor;
  }
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  selection.removeAllRanges();
  selection.addRange(range);
}

type LocalSelectionEndpoint =
  | { readonly kind: "local"; readonly offset: number }
  | { readonly kind: "external"; readonly node: Node; readonly offset: number };

export function preserveRowTextSelection(
  rowEl: Element,
  textEl: Element,
  mutate: () => void,
): void {
  if (!rowEl.isConnected) {
    mutate();
    return;
  }
  const selection = rowEl.ownerDocument.getSelection();
  if (!selection || selection.rangeCount === 0) {
    mutate();
    return;
  }
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (!anchorNode || !focusNode) {
    mutate();
    return;
  }
  const hasAnchor = rowEl.contains(anchorNode);
  const hasFocus = rowEl.contains(focusNode);
  if (!hasAnchor && !hasFocus) {
    mutate();
    return;
  }
  const prevText = textEl.textContent;
  const anchor: LocalSelectionEndpoint = hasAnchor
    ? { kind: "local", offset: captureRowCharOffset(rowEl, anchorNode, anchorOffset) }
    : { kind: "external", node: anchorNode, offset: anchorOffset };
  const focus: LocalSelectionEndpoint = hasFocus
    ? { kind: "local", offset: captureRowCharOffset(rowEl, focusNode, focusOffset) }
    : { kind: "external", node: focusNode, offset: focusOffset };
  mutate();
  if (textEl.textContent !== prevText) return;
  const nextAnchor =
    anchor.kind === "local"
      ? resolveRowCharOffset(rowEl, anchor.offset)
      : anchor.node.isConnected
        ? { node: anchor.node, offset: anchor.offset }
        : null;
  const nextFocus =
    focus.kind === "local"
      ? resolveRowCharOffset(rowEl, focus.offset)
      : focus.node.isConnected
        ? { node: focus.node, offset: focus.offset }
        : null;
  if (nextAnchor && nextFocus) {
    applySelectionEndpoints(rowEl.ownerDocument, selection, nextAnchor, nextFocus);
  }
}
