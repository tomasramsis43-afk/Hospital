const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const fieldCrypto = require('../../core/crypto/fieldCrypto');

const branchOf = (user) => user?.branchId || 1;
const CONTRACT_STATUSES = new Set(['draft', 'active', 'expired', 'terminated']);
const DOCUMENT_TYPES = new Set(['employment_contract', 'national_id', 'qualification', 'license', 'certificate', 'other']);
const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

function invalid(message) { throw new AppError(ErrorCodes.VALIDATION_ERROR, message, 400); }
function mapContract(r) {
  return {
    id: r.id, employeeId: r.employee_id, contractNumber: r.contract_number,
    contractType: r.contract_type, startDate: r.start_date, endDate: r.end_date,
    baseSalary: Number(r.base_salary), status: r.status, notes: r.notes,
    createdAt: r.created_at, createdBy: r.created_by
  };
}
function mapDocument(r) {
  return {
    id: r.id, employeeId: r.employee_id, documentType: r.document_type,
    fileName: r.file_name, contentType: r.content_type, sizeBytes: Number(r.size_bytes),
    description: r.description, uploadedAt: r.created_at, uploadedBy: r.uploaded_by
  };
}
async function assertEmployee(client, employeeId, user) {
  const { rows } = await client.query(
    'SELECT id FROM employees WHERE id = $1 AND branch_id = $2', [employeeId, branchOf(user)]
  );
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
}

async function listContracts(employeeId, user) {
  return withUserContext(user, async (client) => {
    await assertEmployee(client, employeeId, user);
    const { rows } = await client.query(
      `SELECT * FROM employee_contracts WHERE employee_id = $1 AND branch_id = $2
       ORDER BY start_date DESC, id DESC`, [employeeId, branchOf(user)]
    );
    return rows.map(mapContract);
  });
}

async function addContract(employeeId, data, user) {
  const contractNumber = String(data.contractNumber || '').trim();
  const contractType = String(data.contractType || '').trim();
  const startDate = data.startDate || null;
  const endDate = data.endDate || null;
  const salary = Number(data.baseSalary);
  const status = data.status || 'active';
  const notes = data.notes == null ? null : String(data.notes).trim().slice(0, 2000);
  if (!contractNumber || contractNumber.length > 80) invalid('رقم العقد مطلوب وبحد أقصى 80 حرفًا');
  if (!contractType || contractType.length > 60) invalid('نوع العقد مطلوب وبحد أقصى 60 حرفًا');
  if (!startDate || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(Date.parse(`${startDate}T00:00:00Z`))) invalid('تاريخ بداية العقد غير صالح');
  if (endDate && (!/^\d{4}-\d{2}-\d{2}$/.test(endDate) || Number.isNaN(Date.parse(`${endDate}T00:00:00Z`)) || endDate < startDate)) invalid('تاريخ نهاية العقد غير صالح');
  if (!Number.isFinite(salary) || salary < 0 || salary > 999999999999) invalid('الراتب التعاقدي غير صالح');
  if (!CONTRACT_STATUSES.has(status)) invalid('حالة العقد غير صالحة');
  return withTransaction(async (client) => {
    await assertEmployee(client, employeeId, user);
    const { rows } = await client.query(
      `INSERT INTO employee_contracts
         (employee_id, branch_id, contract_number, contract_type, start_date, end_date, base_salary, status, notes, created_by)
       VALUES ($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9,$10) RETURNING *`,
      [employeeId, branchOf(user), contractNumber, contractType, startDate, endDate, salary, status, notes, user?.id ?? null]
    );
    await audit.record(client, { user, action: 'hr.contract_add', entity: 'employee_contract', entityId: rows[0].id,
      after: { employeeId, contractNumber, status } });
    return mapContract(rows[0]);
  }, user);
}

async function listDocuments(employeeId, user) {
  return withUserContext(user, async (client) => {
    await assertEmployee(client, employeeId, user);
    const { rows } = await client.query(
      `SELECT id, employee_id, document_type, file_name, content_type, size_bytes,
              description, created_at, uploaded_by
         FROM employee_documents WHERE employee_id = $1 AND branch_id = $2
        ORDER BY created_at DESC, id DESC`, [employeeId, branchOf(user)]
    );
    return rows.map(mapDocument);
  });
}

function validateFile(buffer, contentType) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) invalid('الملف فارغ أو غير صالح');
  if (buffer.length > MAX_DOCUMENT_BYTES) invalid('الحد الأقصى لحجم المستند 5 ميجابايت');
  const signatures = {
    'application/pdf': buffer.subarray(0, 5).toString('ascii') === '%PDF-',
    'image/png': buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    'image/jpeg': buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9
  };
  if (!Object.prototype.hasOwnProperty.call(signatures, contentType) || !signatures[contentType]) {
    invalid('نوع الملف غير مدعوم أو لا يطابق محتواه؛ الصيغ المدعومة PDF وPNG وJPEG');
  }
}

async function addDocument(employeeId, { buffer, fileName, contentType, documentType, description }, user) {
  validateFile(buffer, contentType);
  if (!DOCUMENT_TYPES.has(documentType)) invalid('نوع المستند غير صالح');
  const safeName = String(fileName || 'document').replace(/[\\/\r\n\0]/g, '_').trim().slice(0, 180) || 'document';
  const safeDescription = description == null ? null : String(description).trim().slice(0, 500);
  const encrypted = fieldCrypto.encrypt(buffer.toString('base64'));
  return withTransaction(async (client) => {
    await assertEmployee(client, employeeId, user);
    const { rows } = await client.query(
      `INSERT INTO employee_documents
         (employee_id, branch_id, document_type, file_name, content_type, size_bytes, description, content_encrypted, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, employee_id, document_type, file_name,
         content_type, size_bytes, description, created_at, uploaded_by`,
      [employeeId, branchOf(user), documentType, safeName, contentType, buffer.length, safeDescription, encrypted, user?.id ?? null]
    );
    await audit.record(client, { user, action: 'hr.document_add', entity: 'employee_document', entityId: rows[0].id,
      after: { employeeId, documentType, fileName: safeName, sizeBytes: buffer.length } });
    return mapDocument(rows[0]);
  }, user);
}

async function getDocument(employeeId, documentId, user) {
  return withTransaction(async (client) => {
    await assertEmployee(client, employeeId, user);
    const { rows } = await client.query(
      `SELECT * FROM employee_documents WHERE id = $1 AND employee_id = $2 AND branch_id = $3`,
      [documentId, employeeId, branchOf(user)]
    );
    const row = rows[0];
    if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'المستند غير موجود', 404);
    const bytes = Buffer.from(fieldCrypto.decrypt(row.content_encrypted), 'base64');
    await audit.record(client, { user, action: 'hr.document_download', entity: 'employee_document', entityId: row.id,
      after: { employeeId: row.employee_id, fileName: row.file_name } });
    return { document: mapDocument(row), bytes };
  }, user);
}

module.exports = { listContracts, addContract, listDocuments, addDocument, getDocument, validateFile, MAX_DOCUMENT_BYTES };
