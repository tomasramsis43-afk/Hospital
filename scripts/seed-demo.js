/**
 * Local-only demo fixtures: users + services + beds + stock.
 * Run after migrations with ENABLE_DEMO_SEED=true in a non-production environment.
 * Never run this script in production.
 */
require('dotenv').config();
if (process.env.NODE_ENV === 'production') {
  // Render may still have a legacy start command that invokes this script.
  // Never seed demo data in production, but exit successfully so the API can start.
  console.log('Skipping demo seed in production.');
  process.exit(0);
}
if (process.env.ENABLE_DEMO_SEED !== 'true') {
  console.error('Demo seed is disabled. Set ENABLE_DEMO_SEED=true in a non-production environment only.');
  process.exit(1);
}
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
    await client.query("UPDATE services SET visit_kind = 'exam' WHERE category = 'clinic' AND visit_kind IS NULL");
    const count = await client.query(
      `SELECT COUNT(*)::int AS n FROM services WHERE branch_id = 1 AND is_active = true`
    );
    console.log(`Services: +${inserted} new, ${updated} refreshed, active total=${count.rows[0].n}`);


    // Inpatient beds + pharmacy stock (best-effort; never crash deploy)
    try {
      const bedDefs = [
        ['M-01', 'الباطنة', 'المبنى الرئيسي', 'الدور 1', 'غرفة 101', 'inpatient'],
        ['M-02', 'الباطنة', 'المبنى الرئيسي', 'الدور 1', 'غرفة 101', 'inpatient'],
        ['M-03', 'الباطنة', 'المبنى الرئيسي', 'الدور 1', 'غرفة 102', 'inpatient'],
        ['M-04', 'الباطنة', 'المبنى الرئيسي', 'الدور 1', 'غرفة 102', 'inpatient'],
        ['S-01', 'الجراحة', 'المبنى الرئيسي', 'الدور 2', 'غرفة 201', 'inpatient'],
        ['S-02', 'الجراحة', 'المبنى الرئيسي', 'الدور 2', 'غرفة 201', 'inpatient'],
        ['S-03', 'الجراحة', 'المبنى الرئيسي', 'الدور 2', 'غرفة 202', 'inpatient'],
        ['S-04', 'الجراحة', 'المبنى الرئيسي', 'الدور 2', 'غرفة 202', 'inpatient'],
        ['ICU-01', 'العناية المركزة', 'المبنى الرئيسي', 'الدور 3', 'ICU', 'icu'],
        ['ICU-02', 'العناية المركزة', 'المبنى الرئيسي', 'الدور 3', 'ICU', 'icu'],
        ['P-01', 'الأطفال', 'المبنى الرئيسي', 'الدور 1', 'غرفة 110', 'inpatient'],
        ['P-02', 'الأطفال', 'المبنى الرئيسي', 'الدور 1', 'غرفة 110', 'inpatient']
      ];
      let bedsNew = 0;
      for (const [code, ward, building, floor, room, unitType] of bedDefs) {
        const ex = await client.query(
          'SELECT id FROM beds WHERE code = $1::text AND branch_id = 1', [code]);
        if (ex.rows[0]) {
          await client.query(
            `UPDATE beds SET
               ward = $2::text,
               building_name = $3::text,
               floor_name = $4::text,
               room_name = $5::text,
               unit_type = $6::text
             WHERE id = $1::int`,
            [ex.rows[0].id, ward, building, floor, room, unitType]);
        } else {
          await client.query(
            `INSERT INTO beds (code, ward, status, branch_id, building_name, floor_name, room_name, unit_type)
             VALUES ($1::text, $2::text, 'available', 1, $3::text, $4::text, $5::text, $6::text)`,
            [code, ward, building, floor, room, unitType]);
          bedsNew += 1;
        }
      }
      console.log(`Beds seeded (new=${bedsNew})`);
    } catch (err) {
      console.warn('Beds seed skipped:', err.message);
    }

    try {
      const drugs = [
        ['PARA500', 'باراسيتامول 500 مجم', 'paracetamol', 100, 5, 2.5, 8, '6224001001001'],
        ['IBU400', 'إيبوبروفين 400 مجم', 'ibuprofen', 80, 5, 3.0, 12, '6224001001002'],
        ['AMOX500', 'أموكسيسيلين 500 مجم', 'amoxicillin', 60, 5, 4.5, 18, '6224001001003'],
        ['OMEP20', 'أوميبرازول 20 مجم', 'omeprazole', 50, 5, 6.0, 22, '6224001001004'],
        ['ORS', 'محلول معالجة الجفاف', 'ors', 120, 10, 1.5, 6, '6224001001005']
      ];
      let drugNew = 0;
      for (const [sku, name, generic, qty, minStock, cost, sell, barcode] of drugs) {
        const ex = await client.query(
          `SELECT id FROM inventory_items WHERE branch_id = 1 AND sku = $1::text`, [sku]);
        if (ex.rows[0]) {
          await client.query(
            `UPDATE inventory_items SET
               is_active = true,
               name = $2::text,
               quantity = GREATEST(quantity, $3::numeric),
               sell_price = $4::numeric,
               unit_cost = $5::numeric,
               barcode = $6::text,
               category = 'drug'
             WHERE id = $1::bigint`,
            [ex.rows[0].id, name, qty, sell, cost, barcode]);
          continue;
        }
        const ins = await client.query(
          `INSERT INTO inventory_items
             (sku, name, generic_name, category, unit, quantity, min_stock, unit_cost, sell_price, barcode, branch_id, is_active)
           VALUES ($1::text, $2::text, $3::text, 'drug', 'شريط', $4::numeric, $5::numeric, $6::numeric, $7::numeric, $8::text, 1, true)
           RETURNING id`,
          [sku, name, generic, qty, minStock, cost, sell, barcode]);
        const itemId = ins.rows[0].id;
        await client.query(
          `INSERT INTO inventory_lots (item_id, lot_number, expiry_date, received_quantity, quantity, unit_cost)
           SELECT $1::bigint, $2::text, (CURRENT_DATE + INTERVAL '18 months')::date, $3::numeric, $3::numeric, $4::numeric
           WHERE NOT EXISTS (
             SELECT 1 FROM inventory_lots WHERE item_id = $1::bigint AND lot_number = $2::text
           )`,
          [itemId, `LOT-${sku}`, qty, cost]);
        drugNew += 1;
      }
      console.log(`Pharmacy drugs seeded (new=${drugNew})`);
    } catch (err) {
      console.warn('Pharmacy seed skipped:', err.message);
    }


    try {
      for (const code of ['OR-1', 'OR-2', 'OR-3']) {
        await client.query(
          `INSERT INTO operating_rooms (code, status, branch_id)
           VALUES ($1::text, 'available', 1)
           ON CONFLICT (code, branch_id) DO NOTHING`, [code]);
      }
      console.log('Operating rooms ensured');
    } catch (err) {
      console.warn('OR rooms seed skipped:', err.message);
    }

    try {
      const trays = [
        ['TRAY-GEN-1', 'طقم جراحة عامة 1'],
        ['TRAY-GEN-2', 'طقم جراحة عامة 2'],
        ['TRAY-ORTHO-1', 'طقم عظام 1']
      ];
      for (const [code, name] of trays) {
        await client.query(
          `INSERT INTO sterile_trays (code, name, branch_id)
           VALUES ($1::text, $2::text, 1)
           ON CONFLICT DO NOTHING`, [code, name]).catch(async () => {
            await client.query(
              `INSERT INTO sterile_trays (code, name, branch_id)
               SELECT $1::text, $2::text, 1
               WHERE NOT EXISTS (SELECT 1 FROM sterile_trays WHERE code = $1::text AND branch_id = 1)`,
              [code, name]);
          });
      }
      console.log('CSSD trays ensured');
    } catch (err) {
      console.warn('CSSD trays seed skipped:', err.message);
    }


    try {
      const staffEmp = [
        ['EMP-REC-01', 'موظف استقبال', 'الاستقبال', 'موظف استقبال'],
        ['EMP-CASH-01', 'موظف خزنة', 'المالية', 'أمين خزنة'],
        ['EMP-NUR-01', 'ممرض/ة', 'التمريض', 'تمريض']
      ];
      for (const [code, name, dept, title] of staffEmp) {
        await client.query(
          `INSERT INTO employees (employee_code, full_name, department, job_title, branch_id, is_active)
           VALUES ($1::text, $2::text, $3::text, $4::text, 1, true)
           ON CONFLICT (branch_id, employee_code) DO UPDATE SET full_name = EXCLUDED.full_name, is_active = true`,
          [code, name, dept, title]);
      }
      console.log('HR employees ensured');
    } catch (err) {
      console.warn('HR seed skipped:', err.message);
    }

    console.log('Seed complete');
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
