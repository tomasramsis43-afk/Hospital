-- 0112: the attending doctor of an admission is an HR physician (employees.is_doctor), like the
-- doctor of a clinic visit, a booking or an ER ticket (0041, 0042). Doctors added from HR or the
-- Excel import have no login account, so a list built from users showed none of them on the ward.
-- attending_doctor_id (users) stays for admissions recorded before this change and is still filled
-- when the chosen physician has a linked account.
ALTER TABLE admissions ADD COLUMN IF NOT EXISTS doctor_employee_id INT REFERENCES employees(id);

UPDATE admissions a
   SET doctor_employee_id = e.id
  FROM employees e
 WHERE a.doctor_employee_id IS NULL
   AND a.attending_doctor_id IS NOT NULL
   AND e.user_id = a.attending_doctor_id
   AND e.is_doctor = true;

CREATE INDEX IF NOT EXISTS idx_admissions_doctor_employee
  ON admissions(doctor_employee_id) WHERE doctor_employee_id IS NOT NULL;
