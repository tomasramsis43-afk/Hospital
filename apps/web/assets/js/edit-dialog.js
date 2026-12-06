/**
 * Shared edit dialog: HospitalEdit.open({ title, fields, onSave })
 * field: { name, label, type = 'text' | 'textarea' | 'select' | 'date' | 'time' | 'number' | 'tel', value, options: [[value, label]], required, hint }
 * onSave(values) may throw; the message is shown inside the dialog and it stays open.
 *
 * Replacements for the browser's prompt/confirm/alert (they are unvalidated, unstyled and do not work in Electron):
 *   await HospitalEdit.form({ title, fields })            -> { name: value } or null when cancelled
 *   await HospitalEdit.ask({ title, label, type, ... })   -> the entered string or null when cancelled
 *   await HospitalEdit.confirm(message, { danger })       -> true / false
 *   await HospitalEdit.notice(message)                    -> resolves when closed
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
      if (field.max != null) input.max = field.max;
      if (field.type === 'number') input.inputMode = 'decimal';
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

  function open({ title, fields, onSave, saveLabel = 'حفظ التعديلات' }) {
    const dialog = document.createElement('dialog');
    dialog.className = 'edit-dialog';
    const form = document.createElement('form');
    form.method = 'dialog';
    const head = document.createElement('h2');
    head.textContent = title;
    const body = document.createElement('div');
    body.className = 'edit-dialog-body';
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

  /** Promise wrapper around open(): resolves with the values, or null if the dialog is dismissed. */
  function form({ title, fields, saveLabel = 'تأكيد' }) {
    return new Promise((resolve) => {
      let saved = false;
      const dialog = open({
        title,
        fields,
        saveLabel,
        onSave: async (values) => { saved = true; resolve(values); }
      });
      dialog.addEventListener('close', () => { if (!saved) resolve(null); });
    });
  }

  /** One field. Amounts: { type: 'number', min: 0, step: '0.01' } so the browser validates them. */
  async function ask({ title, label, type = 'text', value = '', required = true, hint, min, max, step, maxLength, saveLabel }) {
    const out = await form({
      title,
      saveLabel,
      fields: [{ name: 'value', label: label || title, type, value, required, hint, min, max, step, maxLength }]
    });
    return out ? out.value : null;
  }

  function messageDialog(message, { title, buttons }) {
    return new Promise((resolve) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'edit-dialog edit-dialog-compact';
      dialog.setAttribute('role', 'alertdialog');
      const box = document.createElement('div');
      if (title) {
        const head = document.createElement('h2');
        head.textContent = title;
        box.append(head);
      }
      const text = document.createElement('p');
      text.className = 'edit-dialog-message';
      text.textContent = message;
      const actions = document.createElement('div');
      actions.className = 'actions';
      let result = buttons[buttons.length - 1].value;
      for (const b of buttons) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = b.className;
        btn.textContent = b.label;
        btn.addEventListener('click', () => { result = b.value; dialog.close(); });
        actions.append(btn);
      }
      box.append(text, actions);
      dialog.append(box);
      dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
      document.body.append(dialog);
      dialog.showModal();
      // Focus the safe choice (the last button is the cancel / close button).
      actions.lastElementChild.focus();
    });
  }

  function confirmDialog(message, { title = 'تأكيد', confirmLabel = 'تأكيد', cancelLabel = 'إلغاء', danger = false } = {}) {
    return messageDialog(message, {
      title,
      buttons: [
        { label: confirmLabel, value: true, className: danger ? 'btn btn-danger' : 'btn btn-primary' },
        { label: cancelLabel, value: false, className: 'btn' }
      ]
    });
  }

  function notice(message, { title, closeLabel = 'إغلاق' } = {}) {
    return messageDialog(String(message), { title, buttons: [{ label: closeLabel, value: undefined, className: 'btn btn-primary' }] });
  }

  global.HospitalEdit = { open, changed, patient, form, ask, confirm: confirmDialog, notice };
})(window);
