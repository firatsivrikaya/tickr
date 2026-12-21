export interface Lazy<T> {
  get(): T | null;
  load(): Promise<boolean>;
}

export function lazy<T>(fetchLib: () => Promise<T>): Lazy<T> {
  let lib: T | null = null;
  let loading: Promise<boolean> | null = null;
  return {
    get: () => lib,
    load: () =>
      (loading ??= fetchLib().then(
        (loaded) => {
          lib = loaded;
          return true;
        },
        () => {
          loading = null;
          return false;
        },
      )),
  };
}
