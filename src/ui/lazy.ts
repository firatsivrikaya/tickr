// A part of the app loaded on first use. A failed load (offline, or a newer deploy replaced the file) is reported and
// retried on the next use.
export function lazy<T>(load: () => Promise<T>, onError: (error: unknown) => void) {
  let value: T | undefined;
  let pending: Promise<T> | undefined;
  return {
    get current() {
      return value;
    },
    async use<R>(fn: (v: T) => R): Promise<Awaited<R> | undefined> {
      try {
        pending ??= load().then((v) => (value = v));
        await pending;
      } catch (error) {
        pending = undefined;
        onError(error);
        return undefined;
      }
      return await fn(value!);
    },
  };
}
