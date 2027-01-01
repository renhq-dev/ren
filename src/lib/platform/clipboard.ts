import { hasNativeClipboard, readNativeClipboard, writeNativeClipboard } from "./platform";

export async function copyText(text: string): Promise<boolean> {
  if (hasNativeClipboard() && (await writeNativeClipboard(text))) return true;
  const clipboard: Clipboard | undefined =
    typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (typeof clipboard?.writeText !== "function") return copySelection(text);
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return copySelection(text);
  }
}

function copySelection(text: string): boolean {
  const prev: (Element & Partial<Pick<HTMLElement, "focus">>) | null = document.activeElement;
  let ta: HTMLTextAreaElement | null = null;
  try {
    ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta?.remove();
    prev?.focus?.({ preventScroll: true });
  }
}

export async function copyPendingText(text: Promise<string>): Promise<boolean> {
  const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (!hasNativeClipboard() && clipboard?.write && typeof ClipboardItem !== "undefined") {
    try {
      const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
      blob.catch(() => {});
      await clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return true;
    } catch {
      return copyText(await text);
    }
  }
  return copyText(await text);
}

export function readBrowserClipboard(
  clipboard: Partial<Pick<Clipboard, "readText">> | undefined,
): Promise<string | null> {
  try {
    const read = clipboard?.readText?.();
    return read ? read.catch(() => null) : Promise.resolve(null);
  } catch {
    return Promise.resolve(null);
  }
}

export async function readClipboardText(): Promise<string | null> {
  const native = await readNativeClipboard();
  if (native !== null) return native;
  return readBrowserClipboard(typeof navigator !== "undefined" ? navigator.clipboard : undefined);
}
