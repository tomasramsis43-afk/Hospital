/**
 * Safe HTML helpers — mirrors escapeHtml / raw / html from apps/web/assets/js/api.js.
 * Useful when a migrated screen still builds small markup strings.
 */

export type SafeMarkup = { markup: string };

export function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );
}

/** Mark a string as already-safe markup (will not be escaped inside html``). */
export function raw(markup: string): SafeMarkup {
  return { markup };
}

/**
 * Tagged template: every interpolated value is escaped unless wrapped in raw().
 * Example: html`<td>${name}</td>` / html`<td>${raw('<b>x</b>')}</td>`
 */
export function html(strings: TemplateStringsArray, ...values: unknown[]): string {
  return strings.reduce((out, part, i) => {
    if (i === 0) return part;
    const value = values[i - 1];
    const piece =
      value && typeof value === 'object' && value !== null && 'markup' in value
        ? String((value as SafeMarkup).markup)
        : escapeHtml(value);
    return out + piece + part;
  }, '');
}
