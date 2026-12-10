/**
 * Shared edit dialog: HospitalEdit.open({ title, fields, onSave })
 * field: { name, label, type = 'text' | 'textarea' | 'select' | 'date' | 'time' | 'number' | 'tel', value, options: [[value, label]], required, hint }
 * onSave(values) may throw; the message is shown inside the dialog and it stays open.
 */
(function (global) {
  function build(field) {
    const wrap = document.createElement('div');
    wrap.className = 'field';
    const id = `ed-${field.name}`;
    const label = document.createElement('label');
    label.htmlFor = id;
    label.textContent = field.label + (field.required ? ' *' : '');
    let input;
    if (field.type === 'select') {
      input = document.createElement('select');
      for (const [value, text] of field.options || []) input.append(new Option(text, value));
    } else if (field.type === 'textarea') {
      input = document.createElement('textarea');
      input.rows = 3;
    } else {
      input = document.createElement('input');
      input.type = field.type || 'text';
      if (field.type === 'number') input.step = field.step || 'any';
      if (field.min != null) input.min = field.min;
    }
    input.id = id;
    input.name = field.name;
    input.dir = 'auto';
    input.required = !!field.required;
    if (field.maxLength) input.maxLength = field.maxLength;
    input.value = field.value ?? '';
    wrap.append(label, input);
    if (field.hint) {
      const hint = document.createElement('small');
      hint.className = 'muted';
      hint.textContent = field.hint;
      wrap.append(hint);
    }
    return wrap;
  }

  function open({ title, fields, onSave, saveLabel = 'حفظ التعديلات', message }) {
    const dialog = document.createElement('dialog');
    dialog.className = 'edit-dialog';
    const form = document.createElement('form');
    form.method = 'dialog';
    const head = document.createElement('h2');
    head.textContent = title;
    const body = document.createElement('div');
    body.className = 'edit-dialog-body';
    if (message) {
      const note = document.createElement('p');
      note.className = 'edit-dialog-message';
      note.textContent = message;
      body.append(note);
    }
    fields.forEach((f) => body.append(build(f)));
    const error = document.createElement('p');
    error.className = 'edit-dialog-error';
    error.setAttribute('role', 'alert');
    const actions = document.createElement('div');
    actions.className = 'actions';
    const save = document.createElement('button');
    save.className = 'btn btn-primary';
    save.type = 'submit';
    save.textContent = saveLabel;
    const cancel = document.createElement('button');
    cancel.className = 'btn';
    cancel.type = 'button';
    cancel.textContent = 'إلغاء';
    cancel.addEventListener('click', () => dialog.close());
    actions.append(save, cancel);
    form.append(head, body, error, actions);
    dialog.append(form);
    dialog.addEventListener('close', () => dialog.remove());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!form.reportValidity()) return;
      const values = {};
      for (const f of fields) values[f.name] = form.elements[f.name].value.trim();
      save.disabled = true;
      error.textContent = '';
      try {
        await onSave(values);
        dialog.close();
      } catch (err) {
        error.textContent = err.message || String(err);
      } finally {
        save.disabled = false;
      }
    });
    document.body.append(dialog);
    dialog.showModal();
    const first = body.querySelector('input, select, textarea');
    if (first) first.focus();
    return dialog;
  }

  /** Only the fields whose value differs from the original; '' clears a value. */
  function changed(values, original) {
    const out = {};
    for (const [k, v] of Object.entries(values)) {
      if (String(original[k] ?? '') !== v) out[k] = v;
    }
    return out;
  }

  const GENDERS = [['', '—'], ['male', 'ذكر'], ['female', 'أنثى']];
  const BLOOD = [['', '—'], ...['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((b) => [b, b])];

  /** Patient data form, shared by reception and the patient file. Needs api() from api.js. */
  async function patient(id, onSaved) {
    const full = await api(`/patients/${id}`);
    const original = { ...full, allergies: (full.allergies || []).join('، '), dateOfBirth: (full.dateOfBirth || '').slice(0, 10) };
    return open({
      title: `تعديل بيانات ${full.fullName} · ${full.mrn}`,
      fields: [
        { name: 'fullName', label: 'الاسم الكامل', required: true, maxLength: 200, value: original.fullName },
        { name: 'phone', label: 'الهاتف', type: 'tel', required: true, maxLength: 20, value: original.phone },
        { name: 'nationalId', label: 'الرقم القومي', maxLength: 20, value: original.nationalId },
        { name: 'dateOfBirth', label: 'تاريخ الميلاد', type: 'date', value: original.dateOfBirth },
        { name: 'gender', label: 'النوع', type: 'select', options: GENDERS, value: original.gender },
        { name: 'bloodType', label: 'فصيلة الدم', type: 'select', options: BLOOD, value: original.bloodType },
        { name: 'address', label: 'العنوان', maxLength: 500, value: original.address },
        { name: 'allergies', label: 'الحساسية', type: 'textarea', value: original.allergies, hint: 'افصل بين كل حساسية والأخرى بفاصلة' }
      ],
      onSave: async (values) => {
        const body = changed(values, original);
        if (!Object.keys(body).length) return;
        if ('allergies' in body) body.allergies = body.allergies.split(/[,،\n]/).map((a) => a.trim()).filter(Boolean);
        onSaved(await api(`/patients/${id}`, body, { method: 'PATCH' }));
      }
    });
  }

  /** Resolves with the typed values, or null when the person cancels. Replaces window.prompt. */
  function ask({ title, fields, saveLabel = 'تأكيد', message }) {
    return new Promise((resolve) => {
      let result = null;
      const dialog = open({ title, fields, saveLabel, message, onSave: async (values) => { result = values; } });
      dialog.addEventListener('close', () => resolve(result));
    });
  }

  /** Resolves true or false. Replaces window.confirm. */
  async function confirm({ title, message, confirmLabel = 'تأكيد' }) {
    window.sound?.play('confirm');
    return !!(await ask({ title, message, fields: [], saveLabel: confirmLabel }));
  }

  /** Read-only information box. Replaces window.alert. */
  async function notice({ title, message }) {
    await ask({ title, message, fields: [], saveLabel: 'إغلاق' });
  }

  const reasonField = (label = 'السبب') => ({ name: 'reason', label, type: 'textarea', required: true, maxLength: 500 });
  const amountField = (label, value) => ({ name: 'amount', label, type: 'number', step: '0.01', min: 0, required: true, value });

  global.HospitalEdit = { open, changed, patient, ask, confirm, notice, reasonField, amountField };
})(window);
