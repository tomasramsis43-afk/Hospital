const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('reception inline scripts parse before the screen is served', () => {
  const file = path.resolve(__dirname, '../../web/screens/reception/index.html');
  const html = fs.readFileSync(file, 'utf8');
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1])
    .filter((source) => source.trim());

  assert.ok(scripts.length > 0, 'reception page should contain inline JavaScript');
  for (const [index, source] of scripts.entries()) {
    assert.doesNotThrow(
      () => new vm.Script(source, { filename: `${file}#inline-${index + 1}` }),
      `inline script ${index + 1} should be syntactically valid`
    );
  }
});
