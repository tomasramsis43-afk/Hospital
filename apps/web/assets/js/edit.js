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
.ed-act button:disabled{opacity:.55;cursor:wait}
.ms{position:relative;display:flex;flex-direction:column;gap:6px;min-width:0}
.ms-btn{font:inherit;display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;min-height:40px;padding:6px 10px;border:1px solid var(--color-border-strong,#b8c0cc);border-radius:10px;background:var(--color-surface,#fff);color:inherit;cursor:pointer;text-align:start}
.ms-btn:hover,.ms-btn[aria-expanded=true]{border-color:var(--color-accent,#0a63d1)}
.ms-chips{display:flex;flex-wrap:wrap;gap:4px;flex:1;min-width:0}
.ms-ph{color:var(--color-text-muted,#66756b)}
.ms-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;background:var(--color-accent-soft,#e6f0fd);font-size:.8rem}
.ms-chip b{cursor:pointer;font-weight: 600;opacity:.7}
.ms-chip b:hover{opacity:1}
.ms-panel{border:1px solid var(--color-border-strong,#b8c0cc);border-radius:10px;background:var(--color-surface,#fff);padding:6px}
.ms-panel[hidden]{display:none}
.ms-search{margin-bottom:4px}
.ms-list{max-height:200px;overflow-y:auto;overscroll-behavior:contain}
.ms-opt{display:flex;align-items:center;gap:8px;padding:6px 6px;border-radius:6px;cursor:pointer;font-size:.9rem}
.ms-opt:hover{background:var(--color-surface-soft,#f5f5f7)}
.ms-opt input{width:auto;margin:0}
.ms-empty{padding:8px;color:var(--color-text-muted,#66756b);font-size:.85rem}`;
    document.head.append(st);
  }

  const dateOnly = (v) => (v ? String(v).slice(0, 10) : '');

  /**
   * Dropdown with checkboxes for picking several values from a fixed list.
   *   const ms = Edit.multiSelect({ options: ['a', ['b', 'Label B']], selected: ['a'], placeholder })
   *   ms.el (mount it) · ms.getValue() · ms.setValue([...]) · ms.setOptions([...])
   */
  function multiSelect({ options = [], selected = [], placeholder = 'اختر من القائمة' } = {}) {
    ensureStyle();
    let opts = [];
    const sel = new Set(selected);
    const norm = (o) => (Array.isArray(o) ? [String(o[0]), String(o[1] ?? o[0])] : [String(o), String(o)]);
    const el = document.createElement('div');
    el.className = 'ms';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ms-btn';
    btn.setAttribute('aria-expanded', 'false');
    const chips = document.createElement('span');
    chips.className = 'ms-chips';
    const caret = document.createElement('span');
    caret.textContent = '▾';
    btn.append(chips, caret);
    const panel = document.createElement('div');
    panel.className = 'ms-panel';
    panel.hidden = true;
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'ms-search';
    search.placeholder = 'بحث…';
    const list = document.createElement('div');
    list.className = 'ms-list';
    panel.append(search, list);
    el.append(btn, panel);

    const labelOf = (v) => (opts.find(([x]) => x === v) || [v, v])[1];
    const renderChips = () => {
      chips.replaceChildren();
      const vals = getValue();
      if (!vals.length) {
        const ph = document.createElement('span');
        ph.className = 'ms-ph';
        ph.textContent = placeholder;
        chips.append(ph);
        return;
      }
      for (const v of vals) {
        const c = document.createElement('span');
        c.className = 'ms-chip';
        const t = document.createElement('span');
        t.textContent = labelOf(v);
        const x = document.createElement('b');
        x.textContent = '×';
        x.title = 'إزالة';
        x.addEventListener('click', (ev) => { ev.stopPropagation(); sel.delete(v); renderChips(); renderList(); });
        c.append(t, x);
        chips.append(c);
      }
    };
    const renderList = () => {
      const q = search.value.trim().toLowerCase();
      list.replaceChildren();
      const shown = opts.filter(([, l]) => !q || l.toLowerCase().includes(q));
      if (!shown.length) {
        const e = document.createElement('div');
        e.className = 'ms-empty';
        e.textContent = opts.length ? 'لا نتائج' : 'القائمة فارغة';
        list.append(e);
        return;
      }
      for (const [v, l] of shown) {
        const row = document.createElement('label');
        row.className = 'ms-opt';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = sel.has(v);
        cb.addEventListener('change', () => { if (cb.checked) sel.add(v); else sel.delete(v); renderChips(); });
        const t = document.createElement('span');
        t.textContent = l;
        row.append(cb, t);
        list.append(row);
      }
    };
    function getValue() {
      // list order first, then anything selected that is no longer in the list (kept, never dropped silently)
      const inList = opts.map(([v]) => v).filter((v) => sel.has(v));
      const extra = [...sel].filter((v) => !opts.some(([x]) => x === v));
      return inList.concat(extra);
    }
    const setOpen = (open) => {
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (open) { search.value = ''; renderList(); search.focus(); }
    };
    btn.addEventListener('click', () => setOpen(panel.hidden));
    search.addEventListener('input', renderList);
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panel.hidden) { e.stopPropagation(); setOpen(false); btn.focus(); }
    });
    document.addEventListener('mousedown', (e) => {
      if (!panel.hidden && document.body.contains(el) && !el.contains(e.target)) setOpen(false);
    });
    const api = {
      el,
      getValue,
      setValue(v) { sel.clear(); (v || []).forEach((x) => sel.add(String(x))); renderChips(); renderList(); },
      setOptions(o) { opts = (o || []).map(norm); renderChips(); renderList(); },
      focus() { btn.focus(); }
    };
    api.setOptions(options);
    return api;
  }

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
    } else if (field.type === 'multiselect') {
      const ms = multiSelect({ options: field.options || [], selected: Array.isArray(value) ? value : [], placeholder: field.placeholder });
      input = ms.el;
      input.getValue = ms.getValue;
      input.focus = () => ms.focus();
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
    if (field.type === 'multiselect') wrap.classList.add('wide');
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
      case 'multiselect': return input.getValue();
      case 'tags': return input.value.split(/[,،]/).map((x) => x.trim()).filter(Boolean);
      default: return input.value.trim();
    }
  }

  function open({ title, fields, values = {}, save, sendAll = false }) {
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
      // a select whose options depend on another field of the dialog (field.dependsOn + field.optionsFor(value))
      for (const entry of inputs) {
        const { f, input } = entry;
        if (!f.dependsOn || typeof f.optionsFor !== 'function') continue;
        const src = inputs.find((x) => x.f.key === f.dependsOn);
        if (!src) continue;
        const refill = (keepCurrent) => {
          const cur = input.value || (values[f.key] ?? '');
          const opts = f.optionsFor(read(src.f, src.input)) || [];
          input.replaceChildren(...opts.map(([v, l]) => new Option(l, v)));
          if (keepCurrent && cur && !opts.some(([v]) => v === cur)) input.append(new Option(cur, cur));
          input.value = keepCurrent && cur ? cur : (opts[0] ? opts[0][0] : '');
        };
        refill(true);
        entry.initial = read(f, input);
        src.input.addEventListener('change', () => refill(false));
      }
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
          if (sendAll || JSON.stringify(v) !== JSON.stringify(initial)) payload[f.key] = (v === '' ? null : v);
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

  global.Edit = { open, patch, multiSelect };
})(window);
