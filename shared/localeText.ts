// toLocaleString with options builds a formatter on every call, which takes about 40 times as long as using one again.
const numbers = new Map<string, Intl.NumberFormat>();
const dates = new Map<string, Intl.DateTimeFormat>();

function kept<F>(held: Map<string, F>, locale: string | undefined, options: object | undefined, make: () => F): F {
  const key = `${locale ?? ''}${options ? JSON.stringify(options) : ''}`;
  let format = held.get(key);
  if (!format) {
    format = make();
    held.set(key, format);
  }
  return format;
}

export const numberText = (v: number, locale?: string, options?: Intl.NumberFormatOptions) =>
  kept(numbers, locale, options, () => new Intl.NumberFormat(locale, options)).format(v);

export const dateText = (t: number | Date, locale: string | undefined, options: Intl.DateTimeFormatOptions) =>
  Number.isFinite(+t) ? kept(dates, locale, options, () => new Intl.DateTimeFormat(locale, options)).format(t) : 'Invalid Date';
