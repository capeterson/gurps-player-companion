export type IntCheck = { value: number } | { error: string };

/** A blank field needs its own prompt; never interpret it as a numeric zero. */
export function checkInt(raw: string, min: number, max: number, blank: string): IntCheck {
  const text = raw.trim();
  if (text === '') return { error: blank };
  const n = Number(text);
  if (!Number.isInteger(n)) return { error: 'Enter a whole number.' };
  if (n < min || n > max) return { error: `Must be between ${min} and ${max}.` };
  return { value: n };
}
