/**
 * Temporary loader: rebuilds api.test.js from base64 shards.
 */
const fs = require('fs');
const path = require('path');
const dir = __dirname;
const parts = [];
for (let i = 0; ; i++) {
  const f = path.join(dir, `api.test.b64.${i}.txt`);
  if (!fs.existsSync(f)) break;
  parts.push(fs.readFileSync(f, 'utf8').replace(/\s+/g, ''));
}
if (!parts.length) throw new Error('missing api.test.b64.*.txt');
const src = Buffer.from(parts.join(''), 'base64').toString('utf8');
const out = path.join(dir, 'api.test.generated.js');
fs.writeFileSync(out, src);
require(out);
