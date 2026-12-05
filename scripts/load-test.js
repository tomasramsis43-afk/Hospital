/**
 * Concurrent workflow load test. Usage: DATABASE_URL=... node scripts/load-test.js [users=20] [rounds=5]
 * Each virtual user: search patients -> create patient -> invoice -> approve -> collect (2 payments).
 * Reports latency percentiles, error rate, and verifies money integrity (collected == paid, no overpay).
 */
const crypto = require('crypto');
process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const { initDb, getPool } = require('../apps/server/src/core/db/pool');
const { createApp } = require('../apps/server/src/app');

const USERS = Number(process.argv[2] || 20);
const ROUNDS = Number(process.argv[3] || 5);
const password = 'Load-test-1234567';
let base; const lat = {}; const errors = []; const statuses = {};

async function call(name, path, { method = 'POST', body, token } = {}) {
  const t0 = process.hrtime.bigint();
  let status = 0; let data = {};
  try {
    const res = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID(),
        ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    status = res.status; data = await res.json().catch(() => ({}));
  } catch (e) { errors.push(`${name}: ${e.message}`); }
  statuses[`${name}:${status}`] = (statuses[`${name}:${status}`] || 0) + 1;
  (lat[name] ||= []).push(Number(process.hrtime.bigint() - t0) / 1e6);
  if (status >= 500 || status === 0) errors.push(`${name}: HTTP ${status}`);
  return { status, data };
}
const pct = (a, p) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];

(async () => {
  await initDb({});
  const pool = getPool();
  const auth = require('../apps/server/src/modules/auth/auth.service');
  for (const [u, r] of [['lt_reception', 'reception'], ['lt_cashier', 'cashier']]) {
    try { await auth.createUser({ username: u, password, fullName: u, roles: [r] }); } catch (_) {}
  }
  const server = createApp().listen(0); base = `http://127.0.0.1:${server.address().port}`;
  const rTok = (await call('login', '/api/auth/login', { body: { username: 'lt_reception', password } })).data.token;
  const cTok = (await call('login', '/api/auth/login', { body: { username: 'lt_cashier', password } })).data.token;
  await call('shift', '/api/shifts/open', { body: { openingBalance: 0 }, token: cTok });
  const svc = (await pool.query('SELECT id, price FROM services WHERE branch_id = 1 AND is_active ORDER BY id LIMIT 1')).rows[0];
  const before = await pool.query("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE kind = 'payment'");
  let invoices = 0; let expected = 0; let seq = Math.floor(Math.random() * 9e6);

  const t0 = Date.now();
  await Promise.all(Array.from({ length: USERS }, async (_, u) => {
    for (let r = 0; r < ROUNDS; r++) {
      await call('search', '/api/patients?q=' + encodeURIComponent('مريض'), { method: 'GET', token: rTok });
      const p = await call('patient.create', '/api/patients', { body: { fullName: `مريض حمل ${u}-${r}`, phone: `01${String(900000000 + (++seq))}` }, token: rTok });
      if (!p.data.id) continue;
      const inv = await call('invoice.create', '/api/invoices', { body: { patientId: p.data.id, items: [{ serviceId: svc.id, quantity: 1 }] }, token: rTok });
      if (!inv.data.id) continue;
      invoices++;
      await call('invoice.approve', `/api/invoices/${inv.data.id}/approve`, { body: {}, token: cTok });
      const total = Number(inv.data.total); const first = Math.floor(total / 2 * 100) / 100;
      const a = await call('pay.partial', `/api/invoices/${inv.data.id}/pay`, { body: { amount: first, method: 'cash' }, token: cTok });
      const b = await call('pay.final', `/api/invoices/${inv.data.id}/pay`, { body: { amount: Number((total - first).toFixed(2)), method: 'cash' }, token: cTok });
      if (a.status < 300 && b.status < 300) expected += total;
    }
  }));
  const secs = (Date.now() - t0) / 1000;
  const after = await pool.query("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE kind = 'payment'");
  const collected = Number(after.rows[0].s) - Number(before.rows[0].s);
  const bad = await pool.query(`SELECT COUNT(*)::int AS n FROM invoices WHERE paid_amount > total`);
  const tb = await pool.query(`SELECT COALESCE(SUM(debit),0) AS d, COALESCE(SUM(credit),0) AS c FROM journal_lines`);
  const total = Object.values(lat).reduce((s, a) => s + a.length, 0);
  console.log(`\nUSERS=${USERS} ROUNDS=${ROUNDS} requests=${total} time=${secs.toFixed(1)}s throughput=${(total / secs).toFixed(0)} req/s`);
  console.log('endpoint'.padEnd(16), 'n'.padStart(5), 'p50'.padStart(8), 'p95'.padStart(8), 'max'.padStart(8));
  for (const [k, a] of Object.entries(lat)) console.log(k.padEnd(16), String(a.length).padStart(5), pct(a, .5).toFixed(0).padStart(8), pct(a, .95).toFixed(0).padStart(8), Math.max(...a).toFixed(0).padStart(8));
  const non2xx = Object.entries(statuses).filter(([k]) => !/:2\d\d$/.test(k) && k !== "shift:409");
  console.log(`non-2xx responses: ${non2xx.length ? non2xx.map(([k, n]) => `${k}×${n}`).join(', ') : 'none'}`);
  console.log(`5xx/network errors: ${errors.length}${errors.length ? ' e.g. ' + [...new Set(errors)].slice(0, 3).join(' | ') : ''}`);
  console.log(`invoices=${invoices} collected=${collected.toFixed(2)} expected=${expected.toFixed(2)} overpaid=${bad.rows[0].n} journal D=${tb.rows[0].d} C=${tb.rows[0].c}`);
  const ok = errors.length === 0 && non2xx.length === 0 && Math.abs(collected - expected) < 0.01 && bad.rows[0].n === 0 && tb.rows[0].d === tb.rows[0].c;
  console.log(ok ? 'RESULT: PASS' : 'RESULT: FAIL');
  server.close(); await pool.end(); process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
