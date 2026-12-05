/**
 * Shared edit dialog — one place for every "تعديل" button.
 *   Edit.open({ title, fields, values, save })  -> Promise<saved|null>
 *   Edit.patch(path, payload)                   -> PATCH /api{path}
 * field: { key, label, type: text|tel|date|number|select|textarea|checkbox|tags,
 *          options: [[value, label], ...], required, min, max, step, hint }
 */
(function (global) {
  const STYLE_ID = 'edit-dialog-style';
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = `
.ed-back{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:12px}
.ed-box{background:var(--color-surface,#fff);color:var(--color-text,#1f2a24);border:1px solid var(--color-border,#d5ddd1);border-radius:16px;width:min(560px,100%);max-height:92vh;overflow:auto;padding:16px 18px;font-family:inherit}
.ed-box h3{margin:0 0 12px;font-size:1.05rem}
.ed-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
@media(max-width:520px){.ed-grid{grid-template-columns:1fr}}
.ed-f{display:flex;flex-direction:column;gap:4px;min-width:0}
.ed-f.wide{grid-column:1/-1}
.ed-f label{font-size:.82rem;color:var(--color-text-muted,#66756b)}
.ed-f input,.ed-f select,.ed-f textarea{font:inherit;padding:9px 10px;border:1px solid var(--color-border,#d5ddd1);border-radius:10px;background:var(--color-surface,#fff);color:inherit;width:100%}
.ed-f .hint{font-size:.74rem;color:var(--color-text-muted,#66756b)}
.ed-chk{flex-direction:row;align-items:center;gap:8px}
.ed-chk input{width:auto}
.ed-err{color:#a84a43;font-size:.85rem;min-height:1.2em;margin-top:8px}
.ed-act{display:flex;gap:8px;justify-content:flex-start;margin-top:12px}
.ed-act button{font:inherit;padding:9px 18px;border-radius:10px;border:1px solid var(--color-border,#d5ddd1);background:var(--color-surface,#fff);color:inherit;cursor:pointer}
.ed-act .ed-save{background:#2e4a3b;color:#fff;border-color:transparent}
.ed-act button:disabled{opacity:.55;cursor:wait}`;
    document.head.append(st);
  }

  const dateOnly = (v) => (v ? String(v).slice(0, 10) : '');

  function build(field, value) {
    const wrap = document.createElement('div');
    wrap.className = 'ed-f' + (field.type === 'textarea' || field.wide ? ' wide' : '') + (field.type === 'checkbox' ? ' ed-chk' : '');
    const id = `ed-${field.key}`;
    const label = document.createElement('label');
    label.htmlFor = id;
    label.textContent = field.label + (field.required ? ' *' : '');
    let input;
    if (field.type === 'select') {
      input = document.createElement('select');
      (field.options || []).forEach(([v, l]) => input.append(new Option(l, v)));
      input.value = value ?? '';
    } else if (field.type === 'textarea') {
      input = document.createElement('textarea');
      input.rows = 3;
      input.value = value ?? '';
    } else if (field.type === 'checkbox') {
      input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = value === true || value === 'true';
    } else {
      input = document.createElement('input');
      input.type = field.type === 'tags' ? 'text' : (field.type || 'text');
      if (field.type === 'date') input.value = dateOnly(value);
      else if (field.type === 'tags') input.value = Array.isArray(value) ? value.join('، ') : (value ?? '');
      else input.value = value ?? '';
      if (field.type === 'number') {
        if (field.min != null) input.min = field.min;
        if (field.max != null) input.max = field.max;
        input.step = field.step || 'any';
        input.inputMode = 'decimal';
      }
      if (field.maxLength) input.maxLength = field.maxLength;
    }
    input.id = id;
    input.name = field.key;
    if (field.required && field.type !== 'checkbox') input.required = true;
    if (field.type === 'checkbox') wrap.append(input, label);
    else wrap.append(label, input);
    if (field.hint) {
      const h = document.createElement('div');
      h.className = 'hint';
      h.textContent = field.hint;
      wrap.append(h);
    }
    return { wrap, input };
  }

  function read(field, input) {
    switch (field.type) {
      case 'checkbox': return input.checked;
      case 'number': return input.value === '' ? null : Number(input.value);
      case 'tags': return input.value.split(/[,،]/).map((x) => x.trim()).filter(Boolean);
      default: return input.value.trim();
    }
  }

  function open({ title, fields, values = {}, save }) {
    ensureStyle();
    return new Promise((resolve) => {
      const back = document.createElement('div');
      back.className = 'ed-back';
      const box = document.createElement('form');
      box.className = 'ed-box';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      const h = document.createElement('h3');
      h.textContent = title;
      const grid = document.createElement('div');
      grid.className = 'ed-grid';
      const inputs = fields.map((f) => {
        const b = build(f, values[f.key]);
        grid.append(b.wrap);
        return { f, input: b.input, initial: read(f, b.input) };
      });
      const err = document.createElement('div');
      err.className = 'ed-err';
      err.setAttribute('role', 'alert');
      const act = document.createElement('div');
      act.className = 'ed-act';
      const ok = document.createElement('button');
      ok.type = 'submit';
      ok.className = 'ed-save';
      ok.textContent = 'حفظ التعديل';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.textContent = 'إلغاء';
      act.append(ok, cancel);
      box.append(h, grid, err, act);
      back.append(box);
      document.body.append(back);

      const close = (result) => { document.removeEventListener('keydown', onKey); back.remove(); resolve(result); };
      const onKey = (e) => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onKey);
      cancel.addEventListener('click', () => close(null));
      back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
      box.addEventListener('submit', async (e) => {
        e.preventDefault();
        const payload = {};
        for (const { f, input, initial } of inputs) {
          const v = read(f, input);
          if (JSON.stringify(v) !== JSON.stringify(initial)) payload[f.key] = (v === '' ? null : v);
        }
        if (!Object.keys(payload).length) { close(null); return; }
        ok.disabled = true;
        err.textContent = '';
        try {
          close(await save(payload));
        } catch (ex) {
          err.textContent = ex.message || String(ex);
          ok.disabled = false;
        }
      });
      const first = inputs[0] && inputs[0].input;
      if (first) first.focus();
    });
  }

  function patch(path, payload) {
    return global.api(path, payload, { method: 'PATCH' });
  }

  const BLOODS = [['', '—'], ...['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((b) => [b, b])];
  function patient(p) {
    return open({
      title: 'تعديل بيانات المريض',
      values: p,
      fields: [
        { key: 'fullName', label: 'الاسم الكامل', required: true, maxLength: 200 },
        { key: 'phone', label: 'الهاتف', type: 'tel', required: true, maxLength: 20 },
        { key: 'nationalId', label: 'رقم الهوية', maxLength: 20 },
        { key: 'dateOfBirth', label: 'تاريخ الميلاد', type: 'date' },
        { key: 'gender', label: 'النوع', type: 'select', options: [['', '—'], ['male', 'ذكر'], ['female', 'أنثى']] },
        { key: 'bloodType', label: 'فصيلة الدم', type: 'select', options: BLOODS },
        { key: 'address', label: 'العنوان', wide: true, maxLength: 500 },
        { key: 'allergies', label: 'الحساسية (افصل بفاصلة)', type: 'tags', wide: true }
      ],
      save: (payload) => patch(`/patients/${p.id}`, payload)
    });
  }

  global.Edit = { open, patch, patient };
})(window);
