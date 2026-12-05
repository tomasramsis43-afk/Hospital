/**
 * Idempotent bootstrap seed: users + services + branch.
 * Run after migrations: npm run db:seed
 * Also invoked from docker-compose / Render startCommand.
 */
require('dotenv').config();
const { Client } = require('pg');
const { hashPassword } = require('../apps/server/src/core/auth/password');

const SERVICES = [
  ['CLINIC-GEN', 'كشف عيادة عامة', 'General clinic consultation', 'clinic', 150, 'عام'],
  ['CLINIC-INT', 'كشف باطنة', 'Internal medicine consultation', 'clinic', 200, 'باطنة'],
  ['CLINIC-PED', 'كشف أطفال', 'Pediatrics consultation', 'clinic', 180, 'أطفال'],
  ['CLINIC-ORT', 'كشف عظام', 'Orthopedics consultation', 'clinic', 200, 'عظام'],
  ['CLINIC-GYN', 'كشف نساء وتوليد', 'Gynecology consultation', 'clinic', 220, 'نساء وتوليد'],
  ['CLINIC-SUR', 'كشف جراحة', 'Surgery consultation', 'clinic', 220, 'جراحة'],
  ['CLINIC-DER', 'كشف جلدية', 'Dermatology consultation', 'clinic', 180, 'جلدية'],
  ['EMER-TRI', 'كشف طوارئ', 'Emergency visit', 'emergency', 250, 'طوارئ'],
  ['LAB-CBC', 'صورة دم كاملة', 'Complete blood count (CBC)', 'lab', 80, null],
  ['LAB-CRP', 'بروتين سي التفاعلي', 'C-reactive protein (CRP)', 'lab', 90, null],
  ['LAB-KFT', 'وظائف كلى', 'Kidney function test', 'lab', 140, null],
  ['LAB-LFT', 'وظائف كبد', 'Liver function test', 'lab', 150, null],
  ['LAB-RBS', 'سكر عشوائي', 'Random blood sugar', 'lab', 40, null],
  ['LAB-HB', 'هيموجلوبين', 'Hemoglobin', 'lab', 35, null],
  ['RAD-CXR', 'أشعة سينية على الصدر', 'Chest X-ray', 'radiology', 180, null],
  ['RAD-US', 'أشعة تلفزيونية', 'Ultrasound', 'radiology', 300, null],
  ['RAD-CT', 'أشعة مقطعية', 'CT scan', 'radiology', 1200, null],
  ['RAD-MRI', 'رنين مغناطيسي', 'MRI', 'radiology', 2500, null],
  ['PROC-DR', 'غيار جرح', 'Wound dressing', 'procedure', 60, null],
  ['PROC-INJ', 'حقن عضل', 'IM injection', 'procedure', 40, null]
];

const STAFF = [
  ['admin', process.env.ADMIN_PASSWORD || 'Admin12345678', 'مدير النظام', ['super_admin']],
  ['reception', 'Reception1234', 'موظف استقبال', ['reception']],
  ['cashier', 'Cashier123456', 'موظف خزنة', ['cashier']],
  ['doctor', 'Doctor1234567', 'طبيب باطنة', ['doctor']],
  ['lab', 'LabTech123456', 'فني معمل', ['lab_tech']],
  ['radiology', 'Radio1234567', 'فني أشعة', ['radiology_tech']],
  ['nurse', 'Nurse12345678', 'ممرض', ['nurse']],
  ['pharmacy', 'Pharma1234567', 'صيدلي', ['pharmacist']]
];

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL required');
    process.exit(1);
  }
  const sslDisabled = /[?&]sslmode=disable/.test(url) || process.env.DATABASE_SSL === 'false';
  const client = new Client({
    connectionString: url,
    ssl: sslDisabled ? false : { rejectUnauthorized: false }
  });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO branches (name, code) VALUES ('الفرع الرئيسي', 'MAIN')
       ON CONFLICT (code) DO NOTHING`
    );

    for (const [username, password, fullName, roles] of STAFF) {
      const { rows } = await client.query('SELECT id FROM users WHERE username = $1', [username]);
      if (rows[0]) {
        console.log('User exists', username);
        continue;
      }
      const hash = await hashPassword(password);
      await client.query(
        `INSERT INTO users (username, password_hash, full_name, roles, branch_id)
         VALUES ($1,$2,$3,$4::text[],1)`,
        [username, hash, fullName, roles]
      );
      console.log('Created user', username);
    }

    let inserted = 0;
    let updated = 0;
    for (const [code, nameAr, nameEn, category, price, specialty] of SERVICES) {
      const existing = await client.query(
        `SELECT id, price, is_active FROM services
         WHERE code = $1 AND branch_id = 1
         ORDER BY effective_from DESC LIMIT 1`,
        [code]
      );
      if (existing.rows[0]) {
        await client.query(
          `UPDATE services SET is_active = true, name_ar = $2, name_en = $3, category = $4, specialty = $5
           WHERE id = $1`,
          [existing.rows[0].id, nameAr, nameEn, category, specialty]
        );
        updated += 1;
      } else {
        await client.query(
          `INSERT INTO services (code, name_ar, name_en, category, price, specialty, branch_id, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,1,true)`,
          [code, nameAr, nameEn, category, price, specialty]
        );
        inserted += 1;
      }
    }
    const count = await client.query(
      `SELECT COUNT(*)::int AS n FROM services WHERE branch_id = 1 AND is_active = true`
    );
    console.log(`Services: +${inserted} new, ${updated} refreshed, active total=${count.rows[0].n}`);
    console.log('Seed complete');
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
