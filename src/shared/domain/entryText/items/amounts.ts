/** Numbers as an equipment table prints them. */
export const AMOUNT = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)?(?:\\.\\d+)?';

export const amountOf = (text: string) => Number(text.replaceAll(',', ''));
export function amountText(value: number): string {
  const [whole = '', part] = String(value).split('.');
  const grouped = whole.replace(/\B(?=(?:\d{3})+$)/g, ',');
  return part === undefined ? grouped : `${grouped}.${part}`;
}
