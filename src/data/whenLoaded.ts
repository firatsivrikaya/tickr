const LOAD_RETRY_MS = 5000;

export function whenLoaded<T>(load: () => Promise<T>, start: (module: T) => () => void) {
  let closed = false;
  let stop = () => {};
  let retry: ReturnType<typeof setTimeout> | undefined;
  const attempt = () =>
    void load().then(
      (module) => {
        if (!closed) {
          stop = start(module);
        }
      },
      () => {
        if (!closed) {
          retry = setTimeout(attempt, LOAD_RETRY_MS);
        }
      },
    );
  attempt();
  return () => {
    closed = true;
    clearTimeout(retry);
    stop();
  };
}
