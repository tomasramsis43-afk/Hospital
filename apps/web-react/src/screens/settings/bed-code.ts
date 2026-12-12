/** "M-09" → "M-10", "ICU-1" → "ICU-2": the next code in the same series, so beds can be added one after another. */
export function nextCode(code: string): string {
  const m = /^(.*?)(\d+)$/.exec(code);
  if (!m) return '';
  return m[1] + String(Number(m[2]) + 1).padStart(m[2].length, '0');
}
