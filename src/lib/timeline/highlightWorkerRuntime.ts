import { isRecord } from "@ren/protocol/ren/records";
import { exceedsHighlightBudget } from "./highlightBudget";
import {
  createHighlightRuntime,
  isLanguage,
  isScopeNode,
  kindOfScope,
  type HighlightWorkerRequest,
  type Language,
  type ScopeNode,
} from "./highlightEngine";
import { SPAN_LENGTH_MASK, tokenKindCode, type HighlightWorkerResponse } from "./highlightSpans";

function parseHighlightWorkerRequest(data: unknown): HighlightWorkerRequest | null {
  if (
    !isRecord(data) ||
    typeof data.id !== "number" ||
    !Number.isSafeInteger(data.id) ||
    typeof data.language !== "string" ||
    !isLanguage(data.language) ||
    typeof data.code !== "string"
  ) {
    return null;
  }
  return { id: data.id, language: data.language, code: data.code };
}

function flattenToSpans(
  root: ScopeNode,
  language: Language,
  code: string,
): Uint32Array<ArrayBuffer> | null {
  let cap = Math.max(64, code.length >>> 3);
  let buf = new Uint32Array(new ArrayBuffer(cap * 4));
  let count = 0;
  let curKindCode = -1;
  let curLen = 0;
  let cursor = 0;

  const flush = () => {
    if (curLen <= 0 || curKindCode < 0) return;
    let remaining = curLen;
    while (remaining > 0) {
      const chunk = remaining > SPAN_LENGTH_MASK ? SPAN_LENGTH_MASK : remaining;
      if (count === cap) {
        cap *= 2;
        const next = new Uint32Array(new ArrayBuffer(cap * 4));
        next.set(buf);
        buf = next;
      }
      buf[count++] = ((curKindCode << 28) | chunk) >>> 0;
      remaining -= chunk;
    }
    curLen = 0;
  };

  const visit = (node: ScopeNode, parentScope?: string): boolean => {
    const kindCode = tokenKindCode(kindOfScope(node, language, parentScope));
    for (const child of node.children) {
      if (typeof child !== "string") {
        if (isScopeNode(child) && !visit(child, node.scope)) return false;
        continue;
      }
      if (!code.startsWith(child, cursor)) return false;
      cursor += child.length;
      if (child.length === 0) continue;
      if (kindCode === curKindCode) {
        curLen += child.length;
      } else {
        flush();
        curKindCode = kindCode;
        curLen = child.length;
      }
    }
    return true;
  };

  if (!visit(root) || cursor !== code.length) return null;
  flush();
  if (count === cap) return buf;
  const exact = new Uint32Array(new ArrayBuffer(count * 4));
  exact.set(buf.subarray(0, count));
  return exact;
}

export function createHighlightWorkerHandler(
  post: (response: HighlightWorkerResponse, transfer: Transferable[]) => void,
): (data: unknown) => Promise<void> {
  const runtime = createHighlightRuntime();
  return async (data: unknown) => {
    const request = parseHighlightWorkerRequest(data);
    if (!request) return;
    try {
      const loaded = await runtime.loadLanguage(request.language);
      if (!loaded) {
        post({ kind: "error", id: request.id }, []);
        return;
      }
      if (exceedsHighlightBudget(request.code)) {
        post({ kind: "plain", id: request.id }, []);
        return;
      }
      const root = runtime.highlightRoot(request.language, request.code);
      const spans = root ? flattenToSpans(root, request.language, request.code) : null;
      if (!spans) {
        post({ kind: "plain", id: request.id }, []);
        return;
      }
      post(
        {
          kind: "spans",
          id: request.id,
          buffer: spans.buffer,
          length: spans.length,
        },
        [spans.buffer],
      );
    } catch {
      post({ kind: "error", id: request.id }, []);
    }
  };
}
