/**
 * يستورد بيانات المستشفى الحقيقية (الخدمات والأسعار، الأطباء، المرضى) من ملفات CSV
 * المجهّزة في data/import/ (ناتجة عن ملفات Excel) ويستبدل أي بيانات قديمة.
 *
 *   data/import/services.csv   code,name_ar,category,price,specialty,visit_kind
 *   data/import/doctors.csv    username,full_name,specialty,active,phone,gender
 *   data/import/patients.csv   full_name,phone,nid
 *
 * التشغيل:
 *   RESET_CONFIRM=DELETE_ALL_DATA node scripts/import-excel.js --replace
 *     (يمسح كل البيانات التشغيلية والقديمة ثم يستورد، كله في transaction واحدة)
 *   node scripts/import-excel.js
 *     (بدون --replace: يرفض لو فيه بيانات قديمة موجودة)
 *
 * بيانات المرضى حساسة: مجلد data/import مُستثنى من git، لا تعمل commit للملفات.
 * كلمات سر الأطباء تتولد عشوائيًا وتُحفظ في data/import/doctor-credentials.csv.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const { hashPassword } = require('../apps/server/src/core/auth/password');
const { encrypt, blindIndex } = require('../apps/server/src/core/crypto/fieldCrypto');
const { resetAll } = require('./reset-data');

const dirArg = process.argv.find((a) => a.startsWith('--dir='));
const DIR = dirArg ? dirArg.slice(6) : path.join(__dirname, '../data/import');
const REPLACE = process.argv.includes('--replace');
const CATEGORIES = new Set(['clinic', 'emergency', 'lab', 'radiology', 'pharmacy', 'inpatient',
  'intermediate', 'icu', 'nursery', 'dialysis', 'procedure', 'other', 'room', 'nursing']);

function parseCsv(file) {
  const text = fs.readFileSync(path.join(DIR, file), 'utf8').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const head = rows.shift();
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

function randomPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let out = '';
  for (const b of crypto.randomBytes(14)) out += alphabet[b % alphabet.length];
  return out;
}

async function insertChunks(client, items, size, build) {
  for (let i = 0; i < items.length; i += size) {
    const { text, params } = build(items.slice(i, i + size));
    await client.query(text, params);
  }
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL required'); process.exit(1); }
  if (REPLACE && process.env.RESET_CONFIRM !== 'DELETE_ALL_DATA') {
    console.error('--replace يمسح كل البيانات. أضف RESET_CONFIRM=DELETE_ALL_DATA للتأكيد.');
    process.exit(1);
  }

  const services = parseCsv('services.csv');
  const doctors = parseCsv('doctors.csv');
  const patients = parseCsv('patients.csv');
  for (const s of services) {
    if (!CATEGORIES.has(s.category)) throw new Error(`تصنيف غير معروف: ${s.category} (${s.name_ar})`);
    if (!(Number(s.price) >= 0)) throw new Error(`سعر غير صالح: ${s.name_ar}`);
  }
  console.log(`Loaded: services=${services.length} doctors=${doctors.length} patients=${patients.length}`);

  const sslDisabled = /[?&]sslmode=disable/.test(url) || process.env.DATABASE_SSL === 'false';
  const client = new Client({ connectionString: url, ssl: sslDisabled ? false : { rejectUnauthorized: false } });
  await client.connect();
  const credentials = [];
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO branches (name, code) VALUES ('الفرع الرئيسي', 'MAIN') ON CONFLICT (code) DO NOTHING`);
    const branch = (await client.query(`SELECT id FROM branches WHERE code = 'MAIN'`)).rows[0].id;

    if (REPLACE) {
      const r = await resetAll(client);
      console.log(`Reset: ${r.tables.length} tables, ${r.deletedUsers} users removed`);
    } else {
      const c = await client.query(
        `SELECT (SELECT COUNT(*) FROM patients)::int p, (SELECT COUNT(*) FROM services)::int s,
                (SELECT COUNT(*) FROM users WHERE username <> 'admin')::int u`);
      const { p, s, u } = c.rows[0];
      if (p || s || u) throw new Error(`فيه بيانات قديمة (مرضى=${p}, خدمات=${s}, مستخدمين=${u}). شغّل مع --replace.`);
    }

    // ---- services ----
    await insertChunks(client, services, 200, (chunk) => {
      const params = [];
      const values = chunk.map((s, i) => {
        const b = i * 6;
        params.push(s.code, s.name_ar, s.category, Number(s.price), s.specialty || null, s.visit_kind || null);
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},${branch},true,$${b + 6})`;
      });
      return { text: `INSERT INTO services (code,name_ar,category,price,specialty,branch_id,is_active,visit_kind) VALUES ${values.join(',')}`, params };
    });
    await client.query(
      `INSERT INTO service_price_history (service_id, branch_id, old_price, new_price, reason)
       SELECT id, branch_id, NULL, price, 'استيراد من Excel' FROM services`);
    console.log(`Services inserted: ${services.length}`);

    // ---- doctors (users with role "doctor") ----
    for (const d of doctors) {
      const password = randomPassword();
      await client.query(
        `INSERT INTO users (username, password_hash, full_name, roles, branch_id, is_active, specialties)
         VALUES ($1,$2,$3,ARRAY['doctor']::text[],$4,$5,$6::text[])`,
        [d.username, await hashPassword(password), d.full_name, branch, d.active === 'true',
          d.specialty ? [d.specialty] : []]);
      credentials.push({ username: d.username, full_name: d.full_name, specialty: d.specialty, active: d.active, password });
    }
    console.log(`Doctors inserted: ${doctors.length}`);

    // ---- patients ----
    let done = 0;
    await insertChunks(client, patients, 2000, (chunk) => ({
      text: `INSERT INTO patients (mrn, full_name, phone, national_id_enc, national_id_bidx, branch_id)
             SELECT 'MRN' || lpad(nextval('mrn_seq')::text, 8, '0'), t.full_name,
                    NULLIF(t.phone,''), NULLIF(t.enc,''), NULLIF(t.bidx,''), ${branch}
               FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])
                    WITH ORDINALITY AS t(full_name, phone, enc, bidx, ord)
              ORDER BY t.ord`,
      params: [
        chunk.map((p) => p.full_name),
        chunk.map((p) => p.phone),
        chunk.map((p) => (p.nid ? encrypt(p.nid) : '')),
        chunk.map((p) => (p.nid ? blindIndex(p.nid) : ''))
      ]
    }));
    done = patients.length;
    console.log(`Patients inserted: ${done}`);

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }

  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = ['username,full_name,specialty,active,password',
    ...credentials.map((c) => [c.username, c.full_name, c.specialty, c.active, c.password].map(esc).join(','))];
  fs.writeFileSync(path.join(DIR, 'doctor-credentials.csv'), '\uFEFF' + lines.join('\n') + '\n');
  console.log('Doctor credentials saved to', path.join(DIR, 'doctor-credentials.csv'));
  console.log('Import complete.');
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
