import type { Runtime } from './runtime.ts';

export interface Builtin {
  params: string[];
  defaults?: unknown[];
  required?: number;
  variadic?: boolean;
  pure?: (a: unknown[], rt: Runtime) => unknown;
  create?: () => object;
  call?: (a: unknown[], rt: Runtime, state: never) => unknown;
}

export interface BuiltinValue {
  value?: unknown;
  get?: (rt: Runtime) => unknown;
  create?: () => object;
  call?: (rt: Runtime, state: never) => unknown;
  source?: string;
}

export const fn = (params: string[], pure: (a: unknown[], rt: Runtime) => unknown, extra: Partial<Builtin> = {}): Builtin => ({
  params,
  pure,
  ...extra,
});

export function site<S extends object>(
  params: string[],
  create: () => S,
  call: (a: unknown[], rt: Runtime, state: S) => unknown,
  extra: Partial<Builtin> = {},
): Builtin {
  return { params, create, call: call as Builtin['call'], ...extra };
}
