import { createSignal } from "solid-js";
import { readStoredItem, writeStoredItem } from "../platform/browserStorage";

const key = "ren.gitIgnoreWhitespace.v1";
const [ignoreWhitespace, setPreference] = createSignal(readStoredItem(key) === "true");

export { ignoreWhitespace };

export function setIgnoreWhitespace(value: boolean): void {
  setPreference(value);
  writeStoredItem(key, value ? "true" : null);
}
