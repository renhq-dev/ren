const MAX_ATTEMPTS = 5;

export function createWakeRetry(isDisposed: () => boolean) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function cancel(id: string) {
    clearTimeout(timers.get(id));
    timers.delete(id);
  }

  function send(
    id: string,
    deliver: () => Promise<void>,
    log: (error: unknown) => void,
    eligible: () => boolean = () => true,
  ) {
    async function attempt(index: number): Promise<void> {
      timers.delete(id);
      if (isDisposed() || !eligible()) return;
      try {
        await deliver();
      } catch (error) {
        if (isDisposed()) return;
        log(error);
        if (index + 1 < MAX_ATTEMPTS && eligible()) {
          timers.set(
            id,
            setTimeout(() => void attempt(index + 1), 15_000 * 2 ** index),
          );
        }
      }
    }
    return attempt(0);
  }

  function dispose() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  return { send, cancel, dispose };
}
