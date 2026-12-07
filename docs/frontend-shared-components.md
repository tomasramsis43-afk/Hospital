# Shared UI Components (Vanilla JS)

Reusable helpers under `apps/web/assets/` to reduce copy-paste across screens.

## Include on any screen

```html
<link rel="stylesheet" href="../../assets/css/components.css" />
<script src="../../assets/js/api.js"></script>
<script src="../../assets/js/toast.js"></script>
<script src="../../assets/js/loading.js"></script>
<script src="../../assets/js/ui.js"></script>
```

(`api.js` should load first if you use `escapeHtml` / `translate` from it.)

## Toast

```js
toast.success('تم الحفظ');
toast.error(err.message);
toast.info('جاري المزامنة...');
toast.warning('رصيد منخفض');
```

## Loading

```js
const stop = buttonLoading(submitBtn);
try {
  await api('/patients', body);
  toast.success('تم');
} finally {
  stop();
}

// Or one-liner wrapper:
form.addEventListener('submit', withLoading(btn, async () => {
  await api('/invoices', data);
}, { successMessage: 'تم إنشاء الفاتورة' }));

pageLoading(true);
await loadData();
pageLoading(false);
```

## Empty state and table

```js
ui.emptyState(listEl, { title: 'لا مرضى', hint: 'سجل مريضا جديدا من الاستقبال' });

ui.renderTable(tableHost, [
  { key: 'mrn', label: 'الرقم الطبي' },
  { key: 'fullName', label: 'الاسم' },
  { key: 'status', label: 'الحالة', render: (r) => r.status || '—' }
], rows, { emptyTitle: 'لا نتائج' });
```

## Form field errors

```js
ui.clearFormErrors(form);
ui.setFieldError(usernameInput, 'مطلوب');
```

### Rejected fields from the API

The server answers validation errors with `details.fields` (names of the invalid body fields).
When the form inputs carry those `name`s, one call marks them all, focuses the first, and clears
each mark as soon as the user edits that input:

```js
ui.clearFormErrors(form);
try { await api('/patients', Object.fromEntries(new FormData(form))); }
catch (err) { ui.applyApiErrors(form, err); throw err; }   // the toast still shows err.message
```

## Adoption status

| Screen | toast | loading | empty state / table | field errors |
|---|---|---|---|---|
| reception | yes | yes | yes | new-patient form (others: inputs have no `name` yet) |
| cashier | yes | yes | yes + `ui.renderTable` | no form to wire |
| all other screens | not yet | not yet | not yet | not yet |

Wire a screen in this order, one PR per screen, no logic change: scripts + `components.css`, then
`notify`/`run`, then empty states, then field errors.

## Reference

Login screen (`screens/login/index.html`) uses toast + withLoading as the first integration example.
