const $ = (id) => document.getElementById(id);
const t = (key, vars) => i18n.t(key, vars);

if (!session.token) session.logout();
i18n.initToggle($('langToggle'));
$('userName').textContent = session.user?.fullName || '';

let currentInvoiceVisit = null;
let pendingCancelInvoice = null;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) {
    node.textContent = text;
    node.dir = 'auto';
  }
  return node;
}

function notify(text, isError = false) {
  $('message').textContent = text;
  $('message').classList.toggle('error', isError);
}

function closeDialog(id) {
  const dialog = $(id);
  if (dialog?.open) dialog.close();
}

function specialtyLabel(specialty) {
  return i18n.has(`specialty.${specialty}`) ? t(`specialty.${specialty}`) : specialty || t('common.unknown');
}

function statusKey(invoice) {
  if (invoice.voidRequested && invoice.status !== 'voided') return 'status.pending_review';
  return `status.${invoice.status}`;
}

function statusClass(invoice) {
  const key = statusKey(invoice);
  if (key === 'status.pending_review') return 'status-void-requested';
  return key.replace('status.', 'status-');
}

function statusPill(invoice) {
  return element('span', `status-pill ${statusClass(invoice)}`, t(statusKey(invoice)));
}

function parseMoney(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text)) return null;
  const number = Number(text);
  return number > 0 ? text : null;
}

function cents(value) {
  return Math.round((Number(value) || 0) * 100);
}

function lineAmount(row) {
  const amount = parseMoney(row.querySelector('[data-field="amount"]').value);
  const quantity = Math.max(parseInt(row.querySelector('[data-field="quantity"]').value, 10) || 0, 0);
  if (!amount || quantity < 1) return 0;
  return cents(amount) * quantity;
}

function updateInvoiceTotals() {
  const subtotalCents = [...$('lineItems').querySelectorAll('.line-item')].reduce((sum, row) => sum + lineAmount(row), 0);
  const type = $('discountType').value;
  let discountCents = 0;
  if (type === 'percent') {
    const percent = Number($('discountValue').value);
    if (Number.isFinite(percent) && percent > 0) discountCents = Math.round(subtotalCents * percent / 100);
  } else if (type === 'amount') {
    discountCents = cents($('discountValue').value);
  }
  discountCents = Math.min(Math.max(discountCents, 0), subtotalCents);
  $('invoiceSubtotal').textContent = formatMoney(subtotalCents / 100);
  $('invoiceDiscount').textContent = formatMoney(discountCents / 100);
  $('invoiceTotal').textContent = formatMoney((subtotalCents - discountCents) / 100);
  return { subtotalCents, discountCents };
}

function addLineItem() {
  const row = element('div', 'line-item');

  const description = document.createElement('input');
  description.dataset.field = 'description';
  description.maxLength = 255;
  description.required = true;
  description.autocomplete = 'off';
  description.placeholder = t('invoice.itemDescription');
  description.setAttribute('aria-label', t('invoice.itemDescription'));

  const amount = document.createElement('input');
  amount.dataset.field = 'amount';
  amount.inputMode = 'decimal';
  amount.autocomplete = 'off';
  amount.required = true;
  amount.placeholder = t('invoice.itemAmount');
  amount.setAttribute('aria-label', t('invoice.itemAmount'));

  const quantity = document.createElement('input');
  quantity.dataset.field = 'quantity';
  quantity.type = 'number';
  quantity.min = '1';
  quantity.max = '1000';
  quantity.value = '1';
  quantity.required = true;
  quantity.setAttribute('aria-label', t('invoice.itemQty'));

  const remove = element('button', 'remove-line', '×');
  remove.type = 'button';
  remove.setAttribute('aria-label', t('invoice.removeItem'));
  remove.title = t('invoice.removeItem');

  row.append(description, amount, quantity, remove);
  remove.addEventListener('click', () => {
    row.remove();
    if (!$('lineItems').children.length) addLineItem();
    updateInvoiceTotals();
  });
  row.addEventListener('input', updateInvoiceTotals);
  $('lineItems').append(row);
  updateInvoiceTotals();
  description.focus();
}

function openInvoice(visit) {
  currentInvoiceVisit = visit;
  $('invoiceForm').reset();
  $('invoiceError').textContent = '';
  $('discountValue').disabled = true;
  $('discountReason').disabled = true;
  $('lineItems').replaceChildren();
  $('invoiceContext').textContent = [
    visit.patientName,
    visit.visitNumber,
    `${t('invoice.queue')}: ${visit.queueNumber || t('common.unknown')}`,
    specialtyLabel(visit.specialty)
  ].filter(Boolean).join(' · ');
  addLineItem();
  updateInvoiceTotals();
  $('invoiceDialog').showModal();
}

function openCancel(invoice) {
  pendingCancelInvoice = invoice;
  $('cancelForm').reset();
  $('cancelError').textContent = '';
  $('cancelContext').textContent = [
    invoice.invoiceNumber,
    invoice.patientName,
    formatMoney(invoice.total)
  ].filter(Boolean).join(' · ');
  $('cancelDialog').showModal();
  setTimeout(() => $('cancelReason').focus(), 0);
}

function invoiceCard(invoice) {
  const card = element('div', 'invoice-card');
  const main = element('div', 'invoice-card-main');
  main.append(
    element('div', 'invoice-card-title', invoice.patientName || `#${invoice.id}`),
    element('div', 'invoice-card-meta', [
      invoice.invoiceNumber,
      invoice.visitNumber,
      invoice.queueNumber ? `${t('invoice.queue')}: ${invoice.queueNumber}` : null,
      specialtyLabel(invoice.specialty)
    ].filter(Boolean).join(' · '))
  );

  if (Number(invoice.discountAmount) > 0) {
    main.append(element('div', 'discount-note',
      `${t('invoice.discount')}: ${formatMoney(invoice.discountAmount)}`));
  }

  if (invoice.voidRequested) {
    main.append(element('p', 'notice', t('invoice.pendingVoidNote')));
  } else if (invoice.status === 'voided') {
    main.append(element('p', 'notice danger', t('invoice.voidedNote')));
  } else if (Number(invoice.paidAmount) > 0) {
    main.append(element('p', 'notice info', t('invoice.paidVoidNote')));
  } else {
    const cancel = element('button', 'btn btn-sm btn-danger', t('invoice.cancelRequest'));
    cancel.type = 'button';
    cancel.addEventListener('click', () => openCancel(invoice));
    const actions = element('div', 'button-row');
    actions.append(cancel);
    main.append(actions);
  }

  const side = element('div', 'invoice-card-side');
  const amount = element('div', 'amount', formatMoney(invoice.total));
  side.append(amount, statusPill(invoice));
  card.append(main, side);
  return card;
}

async function loadInvoices() {
  try {
    const invoices = await api('/invoices?limit=50');
    const cards = invoices.map(invoiceCard);
    $('invoices').replaceChildren(...(cards.length ? cards : [element('div', 'empty-state', t('invoice.listEmpty'))]));
  } catch (err) {
    $('invoices').replaceChildren(element('div', 'empty-state', err.message));
  }
}

async function run(button, task) {
  button.disabled = true;
  notify('');
  try {
    await task();
  } catch (err) {
    notify(err.details?.existingMRN ? `${err.message} (${err.details.existingMRN})` : err.message, true);
    if (err.details?.existingMRN) search(err.details.existingMRN);
  } finally {
    button.disabled = false;
  }
}

function patientRow(patient) {
  const row = element('div', 'list-item');
  const info = element('div');
  info.append(element('div', '', patient.fullName), element('div', 'list-meta', `${patient.mrn} · ${patient.phone || ''}`));
  (patient.allergies || []).forEach((a) => info.append(element('span', 'allergy-tag', a)));
  const open = element('button', 'btn', t('visit.open'));
  open.addEventListener('click', () => run(open, async () => {
    const visit = await api('/visits', { patientId: patient.id, specialty: $('specialty').value });
    notify(t('visit.opened', { number: visit.visitNumber }));
    await loadQueue();
  }));
  row.append(info, open);
  return row;
}

let searchSeq = 0;
async function search(q) {
  const seq = ++searchSeq;
  if (!q) return $('searchResults').replaceChildren();
  try {
    const results = await api(`/patients?q=${encodeURIComponent(q)}`);
    if (seq !== searchSeq) return;
    $('searchResults').replaceChildren(...(results.length ? results.map(patientRow) : [element('div', 'list-meta', t('search.empty'))]));
  } catch (err) {
    notify(err.message, true);
  }
}

async function loadQueue() {
  const visits = await api('/visits/open');
  const rows = visits.map((visit) => {
    const row = element('div', 'list-item');
    const info = element('div');
    info.append(
      element('div', '', visit.patientName),
      element('div', 'list-meta', [
        visit.visitNumber,
        visit.queueNumber ? `${t('invoice.queue')}: ${visit.queueNumber}` : null,
        specialtyLabel(visit.specialty)
      ].filter(Boolean).join(' · '))
    );
    const actions = element('div', 'button-row');
    if (can('invoice:create')) {
      const issue = element('button', 'btn btn-sm btn-gold', t('invoice.newForVisit'));
      issue.type = 'button';
      issue.addEventListener('click', () => openInvoice(visit));
      actions.append(issue);
    }
    actions.append(element('span', 'list-meta', t(visit.queueStatus === 'called' ? 'queue.called' : 'queue.waiting')));
    row.append(info, actions);
    return row;
  });
  $('queue').replaceChildren(...(rows.length ? rows : [element('div', 'empty-state', t('queue.empty'))]));
}

$('searchQ').addEventListener('input', (event) => {
  clearTimeout(search._timer);
  search._timer = setTimeout(() => search(event.target.value.trim()), 300);
});

$('patientForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target;
  run(form.querySelector('[type="submit"]'), async () => {
    const data = Object.fromEntries(new FormData(form));
    data.allergies = data.allergies.split(/[,،]/).map((a) => a.trim()).filter(Boolean);
    const patient = await api('/patients', data);
    form.reset();
    notify(t('patient.registered', { mrn: patient.mrn }));
    $('searchQ').value = patient.mrn;
    await search(patient.mrn);
  });
});

$('callNext').addEventListener('click', (event) => run(event.target, async () => {
  let visit;
  try {
    visit = await api('/visits/queue/call-next', { specialty: $('specialty').value });
  } catch (err) {
    if (err.status === 404) return notify(t('queue.empty'), true);
    throw err;
  }
  notify(t('queue.calledVisit', { number: visit.visitNumber }));
  await loadQueue();
}));

$('addLine').addEventListener('click', () => addLineItem());

$('discountType').addEventListener('change', () => {
  const enabled = $('discountType').value !== 'none';
  $('discountValue').disabled = !enabled;
  $('discountReason').disabled = !enabled;
  if (!enabled) {
    $('discountValue').value = '';
    $('discountReason').value = '';
  }
  updateInvoiceTotals();
});
$('discountValue').addEventListener('input', updateInvoiceTotals);

$('invoiceForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('invoiceError').textContent = '';
  const submit = $('issueInvoice');
  const items = [];
  for (const row of $('lineItems').querySelectorAll('.line-item')) {
    const description = row.querySelector('[data-field="description"]').value.trim();
    const amount = parseMoney(row.querySelector('[data-field="amount"]').value);
    const quantity = parseInt(row.querySelector('[data-field="quantity"]').value, 10);
    if (description && amount && quantity >= 1 && quantity <= 1000) {
      items.push({ description, amount, quantity });
    }
  }
  if (!items.length) {
    $('invoiceError').textContent = t('invoice.noItems');
    return;
  }

  const type = $('discountType').value;
  let discount = null;
  if (type !== 'none') {
    const value = parseMoney($('discountValue').value);
    const reason = $('discountReason').value.trim();
    if (!value) {
      $('invoiceError').textContent = t('invoice.discountValue');
      return;
    }
    if (type === 'percent' && Number(value) > 100) {
      $('invoiceError').textContent = t('error.VALIDATION_ERROR');
      return;
    }
    if (!reason) {
      $('invoiceError').textContent = t('invoice.discountReason');
      return;
    }
    discount = { type, value, reason };
  }
  const totals = updateInvoiceTotals();
  if (discount && totals.discountCents >= totals.subtotalCents) {
    $('invoiceError').textContent = t('invoice.discountTooBig');
    return;
  }

  submit.disabled = true;
  try {
    const invoice = await api('/invoices', {
      visitId: currentInvoiceVisit.id,
      items,
      ...(discount ? { discount } : {})
    }, { idempotencyKey: newIdempotencyKey() });
    closeDialog('invoiceDialog');
    notify(t('invoice.issued', { number: invoice.invoiceNumber }));
    await Promise.all([loadQueue(), loadInvoices()]);
  } catch (err) {
    $('invoiceError').textContent = err.message;
  } finally {
    submit.disabled = false;
  }
});

$('cancelForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('cancelError').textContent = '';
  const reason = $('cancelReason').value.trim();
  if (!reason) {
    $('cancelError').textContent = t('invoice.cancelReason');
    return;
  }
  const submit = $('sendCancel');
  submit.disabled = true;
  try {
    await api(`/invoices/${pendingCancelInvoice.id}/void-requests`, { reason },
      { idempotencyKey: newIdempotencyKey() });
    closeDialog('cancelDialog');
    notify(t('invoice.cancelSent'));
    await loadInvoices();
  } catch (err) {
    $('cancelError').textContent = err.message;
  } finally {
    submit.disabled = false;
  }
});

document.querySelectorAll('[data-close]').forEach((button) => {
  button.addEventListener('click', () => closeDialog(button.dataset.close));
});

i18n.ready
  .then(() => {
    initTheme($('themeToggle'));
    if (!document.querySelector('.app-nav')) {
      document.body.append(Object.assign(document.createElement('script'), { src: '../../assets/js/nav.js' }));
    }
    return Promise.all([loadQueue(), loadInvoices()]);
  })
  .catch((err) => notify(err.message, true));
