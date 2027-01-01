export function browserStorage(): Storage | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

export function readStoredItem(
  key: string,
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

type WritableStorage = Pick<Storage, "setItem"> & Partial<Pick<Storage, "getItem">>;
type RemovableStorage = WritableStorage & Pick<Storage, "removeItem">;

function hasSameStoredValue(storage: WritableStorage, key: string, value: string): boolean {
  if (typeof storage.getItem !== "function") return false;
  try {
    return storage.getItem(key) === value;
  } catch {
    return false;
  }
}

export function writeStoredItem(
  key: string,
  value: string | null,
  storage: RemovableStorage | null = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    if (value === null) storage.removeItem(key);
    else if (!hasSameStoredValue(storage, key, value)) storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function readStoredJson(
  key: string,
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): unknown {
  try {
    return JSON.parse(storage?.getItem(key) || "null");
  } catch {
    return null;
  }
}

export function writeStoredJson(
  key: string,
  value: unknown,
  storage: WritableStorage | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    const serialized: unknown = JSON.stringify(value);
    if (typeof serialized !== "string" || hasSameStoredValue(storage, key, serialized)) return;
    storage.setItem(key, serialized);
  } catch {
    return;
  }
}
