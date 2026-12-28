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

export function writeStoredItem(
  key: string,
  value: string | null,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = browserStorage(),
): boolean {
  if (!storage) return false;
  try {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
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
  storage: Pick<Storage, "setItem"> | null = browserStorage(),
): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    return;
  }
}
