const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('management screen inline scripts parse and the screen is in the navigation', () => {
  const file = path.resolve(__dirname, '../../web/screens/management/index.html');
  const html = fs.readFileSync(file, 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).filter((s) => s.trim());
  assert.ok(scripts.length > 0);
  for (const [i, source] of scripts.entries()) {
    assert.doesNotThrow(() => new vm.Script(source, { filename: `${file}#inline-${i + 1}` }));
  }
  // The screen reads server data only through the html tagged template, never string-concatenated markup
  assert.ok(!/innerHTML\s*=\s*[^;]*\+\s*[a-z]/i.test(html), 'no string concatenation into innerHTML');
  const nav = fs.readFileSync(path.resolve(__dirname, '../../web/assets/js/nav.js'), 'utf8');
  assert.match(nav, /\['management',/);
});
