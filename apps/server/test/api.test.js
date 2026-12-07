/**
 * Loader: reconstructs api.test.js body from base64 shards (temporary restore).
 * Shards: api.test.b64.0.txt … api.test.b64.N.txt
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const dir = __dirname;
const parts = [];
for (let i = 0; ; i++) {
  const f = path.join(dir, `api.test.b64.${i}.txt`);
  if (!fs.existsSync(f)) break;
  parts.push(fs.readFileSync(f, 'utf8').trim());
}
if (!parts.length) throw new Error('missing api.test.b64.*.txt shards');
const src = Buffer.from(parts.join(''), 'base64').toString('utf8');
const filename = path.join(dir, 'api.test.generated.js');
fs.writeFileSync(filename, src);
require(filename);
