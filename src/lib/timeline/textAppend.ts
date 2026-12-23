export function syncTextNode(node: Pick<Text, "data" | "appendData">, next: string): void {
  const prev = node.data;
  if (prev === next) return;
  if (next.length > prev.length && next.startsWith(prev)) {
    node.appendData(next.slice(prev.length));
  } else {
    node.data = next;
  }
}
