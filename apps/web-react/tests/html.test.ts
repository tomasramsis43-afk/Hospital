import { describe, expect, it } from 'vitest';
import { escapeHtml, html, raw } from '../src/lib/html';

describe('html helpers', () => {
  it('escapes special characters', () => {
    expect(escapeHtml(`a&b<c>"d"'`)).toBe('a&amp;b&lt;c&gt;&quot;d&quot;&#39;');
  });

  it('html`` escapes interpolations by default', () => {
    const name = '<script>x</script>';
    expect(html`<td>${name}</td>`).toBe('<td>&lt;script&gt;x&lt;/script&gt;</td>');
  });

  it('raw() bypasses escaping', () => {
    expect(html`<td>${raw('<b>ok</b>')}</td>`).toBe('<td><b>ok</b></td>');
  });
});
