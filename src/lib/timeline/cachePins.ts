export function createCachePins() {
  const counts = new Map<string, number>();
  return {
    has: (key: string) => counts.has(key),
    pin: (key: string) => {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return () => {
        const remaining = (counts.get(key) ?? 1) - 1;
        if (remaining) counts.set(key, remaining);
        else counts.delete(key);
      };
    },
  };
}
