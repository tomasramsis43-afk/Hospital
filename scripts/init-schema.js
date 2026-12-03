/**
 * Initialize core hospital schema on Neon
 */
require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 20000
});

// Safety net: never hang a build
setTimeout(() => { console.error('init-schema timed out'); process.exit(1); }, 90000).unref();

const schema = `
CREATE TABLE IF NOT EXISTS branches (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  code VARCHAR(20) UNIQUE,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  full_name VARCHAR(150) NOT NULL,
  roles TEXT[] DEFAULT '{}',
  branch_id INT REFERENCES branches(id),
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS patients (
  id SERIAL PRIMARY KEY,
  mrn VARCHAR(20) UNIQUE NOT NULL,
  full_name VARCHAR(200) NOT NULL,
  phone VARCHAR(20),
  national_id VARCHAR(20),
  date_of_birth DATE,
  gender VARCHAR(10),
  address TEXT,
  blood_type VARCHAR(5),
  allergies TEXT[] DEFAULT '{}',
  branch_id INT REFERENCES branches(id),
  is_active BOOLEAN DEFAULT true,
  created_by INT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_patients_phone ON patients(phone);
CREATE INDEX IF NOT EXISTS idx_patients_name ON patients(full_name);
CREATE INDEX IF NOT EXISTS idx_patients_mrn ON patients(mrn);

CREATE TABLE IF NOT EXISTS visits (
  id SERIAL PRIMARY KEY,
  visit_number VARCHAR(20) UNIQUE NOT NULL,
  patient_id INT NOT NULL REFERENCES patients(id),
  specialty VARCHAR(50),
  doctor_id INT,
  visit_type VARCHAR(20) DEFAULT 'clinic',
  status VARCHAR(20) DEFAULT 'open',
  queue_status VARCHAR(20) DEFAULT 'waiting',
  notes TEXT,
  branch_id INT,
  opened_at TIMESTAMPTZ DEFAULT NOW(),
  opened_by INT,
  closed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_visits_patient ON visits(patient_id);
CREATE INDEX IF NOT EXISTS idx_visits_status ON visits(status);

CREATE TABLE IF NOT EXISTS invoices (
  id SERIAL PRIMARY KEY,
  invoice_number VARCHAR(20) UNIQUE NOT NULL,
  visit_id INT REFERENCES visits(id),
  patient_id INT NOT NULL REFERENCES patients(id),
  total NUMERIC(14,2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  status VARCHAR(20) DEFAULT 'pending',
  branch_id INT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  created_by INT,
  voided_at TIMESTAMPTZ,
  void_reason TEXT
);

CREATE TABLE IF NOT EXISTS invoice_items (
  id SERIAL PRIMARY KEY,
  invoice_id INT NOT NULL REFERENCES invoices(id),
  description VARCHAR(255) NOT NULL,
  amount NUMERIC(14,2) NOT NULL,
  quantity INT DEFAULT 1
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id SERIAL PRIMARY KEY,
  reference_type VARCHAR(30) NOT NULL,
  reference_id INT NOT NULL,
  debit_account VARCHAR(50) NOT NULL,
  credit_account VARCHAR(50) NOT NULL,
  amount NUMERIC(14,2) NOT NULL,
  description TEXT,
  branch_id INT,
  created_by INT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS outbox (
  id SERIAL PRIMARY KEY,
  event_name VARCHAR(100) NOT NULL,
  payload JSONB NOT NULL,
  status VARCHAR(20) DEFAULT 'pending',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status);
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS last_error TEXT;

CREATE TABLE IF NOT EXISTS shifts (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL,
  branch_id INT,
  status VARCHAR(20) DEFAULT 'open',
  opening_balance NUMERIC(14,2) DEFAULT 0,
  closing_balance NUMERIC(14,2),
  opened_at TIMESTAMPTZ DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  closed_by INT
);

CREATE TABLE IF NOT EXISTS beds (
  id SERIAL PRIMARY KEY,
  code VARCHAR(20) UNIQUE NOT NULL,
  ward VARCHAR(50) NOT NULL,
  status VARCHAR(20) DEFAULT 'available',
  current_admission_id INT,
  branch_id INT DEFAULT 1
);

CREATE TABLE IF NOT EXISTS admissions (
  id SERIAL PRIMARY KEY,
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT,
  bed_id INT REFERENCES beds(id),
  ward VARCHAR(50),
  diagnosis TEXT,
  status VARCHAR(20) DEFAULT 'active',
  admitted_at TIMESTAMPTZ DEFAULT NOW(),
  admitted_by INT,
  discharged_at TIMESTAMPTZ,
  discharge_approved_by INT,
  branch_id INT
);

CREATE TABLE IF NOT EXISTS emr_notes (
  id SERIAL PRIMARY KEY,
  visit_id INT NOT NULL,
  patient_id INT NOT NULL REFERENCES patients(id),
  chief_complaint TEXT,
  history TEXT,
  examination TEXT,
  diagnosis TEXT[],
  plan TEXT,
  specialty VARCHAR(50),
  doctor_id INT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  is_active BOOLEAN DEFAULT true
);

CREATE TABLE IF NOT EXISTS clinical_orders (
  id SERIAL PRIMARY KEY,
  visit_id INT NOT NULL,
  patient_id INT NOT NULL REFERENCES patients(id),
  order_type VARCHAR(30) NOT NULL,
  items JSONB NOT NULL,
  priority VARCHAR(20) DEFAULT 'normal',
  status VARCHAR(20) DEFAULT 'pending',
  notes TEXT,
  ordered_by INT,
  ordered_at TIMESTAMPTZ DEFAULT NOW(),
  branch_id INT
);

CREATE SEQUENCE IF NOT EXISTS mrn_seq START 1001;
CREATE SEQUENCE IF NOT EXISTS visit_seq START 5001;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS called_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_visits_queue ON visits(status, queue_status, specialty, opened_at);

INSERT INTO branches (name, code) VALUES ('الفرع الرئيسي', 'MAIN')
ON CONFLICT (code) DO NOTHING;
`;

async function run() {
  const client = await pool.connect();
  try {
    console.log('Creating schema on Neon...');
    await client.query(schema);
    console.log('Schema created successfully');

    const tables = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name"
    );
    console.log('\nTables:');
    tables.rows.forEach(r => console.log(' -', r.table_name));
  } catch (err) {
    console.error('Error:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

run();
