const $ = (id) => document.getElementById(id);
const t = (key, vars) => i18n.t(key, vars);

if (!session.token) session.logout();
i18n.initToggle($('langToggle'));

let shift = null;
let openShifts = [];
let invoiceCache = [];
let selectedInvoiceId = null;
let selectedInvoice = null;
let pendingReview = null;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) {
    node.textContent = String(text);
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

function methodLabel(method) {
  const key = `method.${method}`;
  return i18n.has(key) ? t(key) : method || t('common.unknown');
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

function parseMoney(value, allowZero = false) {
  const text = String(value ?? '').trim();
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(text)) return null;
  const number = Number(text);
  if (number < 0 || (!allowZero && number === 0)) return null;
  return text;
}

function formatDate(value) {
  if (!value) return t('common.unknown');
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return t('common.unknown');
  return date.toLocaleString(i18n.lang === 'ar' ? 'ar-EG' : 'en-EG', {
    dateStyle: 'short',
    timeStyle: 'short'
  });
}

function detailRow(label, value) {
  const row = element('div', 'detail-row');
  row.append(element('dt', '', label), element('dd', '', value || t('common.unknown')));
  return row;
}

function invoiceCard(invoice) {
  const card = element('button', 'invoice-card');
  card.type = 'button';
  card.setAttribute('aria-selected', String(invoice.id === selectedInvoiceId));
  card.addEventListener('click', () => selectInvoice(invoice.id));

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
  if (invoice.voidRequested) main.append(element('div', 'list-meta', t('treasury.voidPending')));

  const side = element('div', 'invoice-card-side');
  side.append(element('div', 'amount', formatMoney(invoice.total)), statusPill(invoice));
  card.append(main, side);
  return card;
}

function renderInvoiceList() {
  const cards = invoiceCache.map(invoiceCard);
  $('invoiceList').replaceChildren(...(cards.length ? cards : [element('div', 'empty-state', t('treasury.invoicesEmpty'))]));
}

async function loadInvoices() {
  try {
    const invoices = await api('/invoices?limit=100');
    invoiceCache = invoices.filter((invoice) => ['pending', 'partial'].includes(invoice.status));
    renderInvoiceList();
  } catch (err) {
    $('invoiceList').replaceChildren(element('div', 'empty-state', err.message));
  }
}

async function selectInvoice(id) {
  selectedInvoiceId = id;
  renderInvoiceList();
  await loadDetail(id);
}

async function loadDetail(id) {
  try {
    const invoice = await api(`/invoices/${id}`);
    selectedInvoice = invoice;
    selectedInvoiceId = id;
    renderDetail(invoice);
  } catch (err) {
    selectedInvoice = null;
    notify(err.message, true);
    $('invoiceDetail').className = 'detail-empty';
    $('invoiceDetail').replaceChildren(element('span', '', err.message));
  }
}

function itemsTable(items) {
  const table = element('table', 'items-table');
  const head = document.createElement('thead');
  const headRow = document.createElement('tr');
  [t('invoice.itemDescription'), t('invoice.itemQty'), t('invoice.itemAmount')].forEach((label) => {
    headRow.append(element('th', '', label));
  });
  head.append(headRow);

  const body = document.createElement('tbody');
  items.forEach((item) => {
    const row = document.createElement('tr');
    row.append(
      element('td', '', item.description),
      element('td', 'money', item.quantity),
      element('td', 'money', formatMoney(item.lineTotal ?? item.amount))
    );
    body.append(row);
  });
  table.append(head, body);
  return table;
}

function totalsBlock(invoice) {
  const totals = element('div', 'totals');
  const add = (label, value, grand = false) => {
    const line = element('div', `total-line${grand ? ' grand' : ''}`);
    line.append(element('span', '', label), element('strong', 'money', value));
    totals.append(line);
  };
  add(t('invoice.subtotal'), formatMoney(invoice.subtotal));
  if (Number(invoice.discountAmount) > 0) {
    add(t('invoice.discount'), `− ${formatMoney(invoice.discountAmount)}`);
  }
  add(t('invoice.total'), formatMoney(invoice.total), true);
  add(t('invoice.paid'), formatMoney(invoice.paidAmount));
  add(t('invoice.remaining'), formatMoney(invoice.remaining));
  return totals;
}

function renderPaymentBox(invoice) {
  if (!can('invoice:pay') || !['pending', 'partial'].includes(invoice.status)) return null;

  if (invoice.voidRequested) {
    return element('p', 'notice danger', t('treasury.voidPending'));
  }

  const box = element('div', 'pay-box');
  box.append(element('div', 'subsection-title', t('treasury.collect')));

  if (!shift) {
    box.append(element('p', 'notice', t('treasury.shiftRequired')));
  }

  const amountField = element('div', 'field');
  const amountLabel = element('label', '', t('treasury.amount'));
  amountLabel.htmlFor = 'payAmount';
  const amount = document.createElement('input');
  amount.id = 'payAmount';
  amount.inputMode = 'decimal';
  amount.autocomplete = 'off';
  amount.className = 'pay-amount';
  amount.value = invoice.remaining;
  amountField.append(amountLabel, amount);

  const methodField = element('div', 'field');
  const methodLabelNode = element('label', '', t('treasury.method'));
  methodLabelNode.htmlFor = 'payMethod';
  const method = document.createElement('select');
  method.id = 'payMethod';
  ['cash', 'card', 'transfer'].forEach((value) => {
    const option = element('option', '', methodLabel(value));
    option.value = value;
    method.append(option);
  });
  methodField.append(methodLabelNode, method);

  const error = element('p', 'form-error');
  error.id = 'payError';

  const payButton = element('button', 'btn btn-primary btn-block', t('treasury.confirmCollect'));
  payButton.type = 'button';
  payButton.disabled = !shift;
  payButton.addEventListener('click', () => collectPayment(invoice.id, amount, method, payButton, error));

  box.append(amountField, methodField, payButton, error);
  return box;
}

function renderDetail(invoice) {
  const box = $('invoiceDetail');
  box.className = 'detail-block';
  box.replaceChildren();

  const heading = element('div', 'detail-heading');
  const title = element('div');
  title.append(
    element('h3', '', invoice.patientName || `#${invoice.id}`),
    element('div', 'list-meta', [invoice.patientMrn, invoice.visitNumber].filter(Boolean).join(' · '))
  );
  heading.append(title, statusPill(invoice));

  const dl = element('dl', 'detail-grid');
  dl.append(
    detailRow(t('invoice.number'), invoice.invoiceNumber),
    detailRow(t('invoice.visit'), invoice.visitNumber),
    detailRow(t('invoice.queue'), invoice.queueNumber),
    detailRow(t('invoice.specialty'), specialtyLabel(invoice.specialty)),
    detailRow(t('invoice.paid'), formatMoney(invoice.paidAmount)),
    detailRow(t('invoice.remaining'), formatMoney(invoice.remaining))
  );

  box.append(heading, dl, element('p', 'notice info', t('treasury.noEdit')));

  const items = element('div', 'subsection');
  items.append(element('div', 'subsection-title', t('invoice.items')), itemsTable(invoice.items || []));
  box.append(items, totalsBlock(invoice));

  if (invoice.status === 'voided') {
    box.append(element('p', 'notice danger', t('invoice.voidedNote')));
  }

  const paymentBox = renderPaymentBox(invoice);
  if (paymentBox) box.append(paymentBox);

  if (Number(invoice.paidAmount) > 0) {
    const note = invoice.status === 'paid' ? t('treasury.paidReceipt') : t('treasury.partialReceipt', {
      amount: formatMoney(invoice.remaining)
    });
    box.append(element('p', 'notice', note));
    const print = element('button', 'btn btn-gold btn-block', t('treasury.printReceipt'));
    print.type = 'button';
    print.addEventListener('click', () => printWaitingReceipt(invoice.id));
    box.append(print, element('p', 'list-meta', t('treasury.printHint')));
  }
}

async function collectPayment(invoiceId, amountInput, methodInput, button, error) {
  error.textContent = '';
  const amount = parseMoney(amountInput.value);
  if (!amount) {
    error.textContent = t('treasury.amount');
    amountInput.focus();
    return;
  }
  button.disabled = true;
  try {
    const result = await api(`/invoices/${invoiceId}/pay`, {
      amount,
      method: methodInput.value
    }, { idempotencyKey: newIdempotencyKey() });
    notify(t('treasury.collected', {
      amount: formatMoney(result.payment.amount),
      receipt: result.payment.receiptNumber
    }));
    await loadInvoices();
    await loadDetail(invoiceId);
  } catch (err) {
    error.textContent = err.message;
    notify(err.message, true);
  } finally {
    button.disabled = false;
  }
}

function shiftLine(label, value) {
  const line = element('div', 'shift-line');
  line.append(element('span', '', label), element('span', '', value));
  return line;
}

function closeShiftForm(openShift) {
  const form = element('form');
  const field = element('div', 'field');
  const label = element('label', '', t('treasury.closingBalance'));
  label.htmlFor = `closing-${openShift.id}`;
  const input = document.createElement('input');
  input.id = `closing-${openShift.id}`;
  input.inputMode = 'decimal';
  input.value = openShift.expectedBalance;
  field.append(label, input);
  const button = element('button', 'btn btn-block', t('treasury.closeShift'));
  button.type = 'submit';
  form.append(field, button);
  form.addEventListener('submit', (event) => closeShift(event, openShift, input, button));
  return form;
}

function renderOpenShifts() {
  if (!can('shift:close')) return null;
  const wrap = element('div', 'subsection');
  wrap.append(element('div', 'subsection-title', t('treasury.openShifts')));
  if (!openShifts.length) {
    wrap.append(element('div', 'empty-state', t('treasury.noOpenShifts')));
    return wrap;
  }
  openShifts.forEach((openShift) => {
    const card = element('div', 'shift-card');
    card.append(
      shiftLine(t('treasury.shiftOwner'), openShift.userName || t('common.unknown')),
      shiftLine(t('treasury.openingBalance'), formatMoney(openShift.openingBalance)),
      shiftLine(t('treasury.expectedBalance'), formatMoney(openShift.expectedBalance)),
      shiftLine(t('treasury.openedAt'), formatDate(openShift.openedAt))
    );
    if (openShift.userId === session.user?.id) {
      card.append(element('p', 'list-meta', t('treasury.ownShiftCloseHint')));
    } else {
      card.append(closeShiftForm(openShift));
    }
    wrap.append(card);
  });
  return wrap;
}

function renderShift() {
  $('shiftOwner').textContent = shift ? (session.user?.fullName || '') : '';
  const body = $('shiftBody');
  if (!shift) {
    const wrap = element('div', 'shift-card closed');
    wrap.append(element('p', 'notice', t('treasury.shiftRequired')));
    const form = element('form');
    const field = element('div', 'field');
    const label = element('label', '', t('treasury.openingBalance'));
    label.htmlFor = 'openingBalance';
    const input = document.createElement('input');
    input.id = 'openingBalance';
    input.inputMode = 'decimal';
    input.value = '0';
    field.append(label, input);
    const button = element('button', 'btn btn-primary btn-block', t('treasury.openShift'));
    button.type = 'submit';
    form.append(field, button);
    form.addEventListener('submit', (event) => openShift(event, input, button));
    wrap.append(form);
    const extra = renderOpenShifts();
    body.replaceChildren(...(extra ? [wrap, extra] : [wrap]));
    return;
  }

  const card = element('div', 'shift-card');
  card.append(
    shiftLine(t('treasury.shift'), t('treasury.shiftOpen')),
    shiftLine(t('treasury.openingBalance'), formatMoney(shift.openingBalance)),
    shiftLine(t('treasury.expectedBalance'), formatMoney(shift.expectedBalance))
  );
  const extra = renderOpenShifts();
  body.replaceChildren(...(extra ? [card, extra] : [card]));
}

async function loadShift() {
  try {
    shift = (await api('/shifts/current')).shift;
    if (can('shift:close')) {
      try {
        openShifts = await api('/shifts/open');
      } catch (err) {
        openShifts = [];
      }
    } else {
      openShifts = [];
    }
    const badge = $('shiftBadge');
    badge.textContent = shift ? t('treasury.shiftOpen') : t('treasury.shiftClosed');
    badge.className = `status-pill ${shift ? 'status-paid' : 'status-voided'}`;
    renderShift();
  } catch (err) {
    notify(err.message, true);
  }
}

async function openShift(event, input, button) {
  event.preventDefault();
  const openingBalance = parseMoney(input.value, true);
  if (openingBalance === null) {
    notify(t('treasury.openingBalance'), true);
    input.focus();
    return;
  }
  button.disabled = true;
  try {
    await api('/shifts/open', { openingBalance }, { idempotencyKey: newIdempotencyKey() });
    notify(t('treasury.shiftOpened', { amount: formatMoney(openingBalance) }));
    await loadShift();
    if (selectedInvoiceId) await loadDetail(selectedInvoiceId);
  } catch (err) {
    notify(err.message, true);
  } finally {
    button.disabled = false;
  }
}

async function closeShift(event, openShift, input, button) {
  event.preventDefault();
  const closingBalance = parseMoney(input.value, true);
  if (closingBalance === null) {
    notify(t('treasury.closingBalance'), true);
    input.focus();
    return;
  }
  button.disabled = true;
  try {
    const closed = await api(`/shifts/${openShift.id}/close`, { closingBalance },
      { idempotencyKey: newIdempotencyKey() });
    notify(t('treasury.shiftClosedMsg', { variance: formatMoney(closed.variance) }));
    await loadShift();
    if (selectedInvoiceId) await loadDetail(selectedInvoiceId);
  } catch (err) {
    notify(err.message, true);
  } finally {
    button.disabled = false;
  }
}

function requestCard(request) {
  const card = element('div', 'invoice-card');
  card.tabIndex = 0;
  const main = element('div', 'invoice-card-main');
  main.append(
    element('div', 'invoice-card-title', request.patientName || `#${request.invoiceId}`),
    element('div', 'invoice-card-meta', [
      request.invoiceNumber,
      request.requestedByName,
      formatDate(request.requestedAt)
    ].filter(Boolean).join(' · ')),
    element('p', 'notice info', `${t('treasury.requestReason')}: ${request.reason}`)
  );
  if (Number(request.paidAmount) > 0) {
    main.append(element('p', 'notice danger', t('treasury.paidNoApprove')));
  }

  if (can('invoice:review_void')) {
    const actions = element('div', 'button-row');
    const approve = element('button', 'btn btn-sm btn-danger', t('treasury.approve'));
    approve.type = 'button';
    approve.disabled = Number(request.paidAmount) > 0;
    approve.addEventListener('click', () => openReview(request, 'approve'));
    const reject = element('button', 'btn btn-sm', t('treasury.reject'));
    reject.type = 'button';
    reject.addEventListener('click', () => openReview(request, 'reject'));
    actions.append(approve, reject);
    main.append(actions);
  }

  const side = element('div', 'invoice-card-side');
  side.append(
    element('div', 'amount', formatMoney(request.total)),
    element('span', 'status-pill status-void-requested', t('status.pending_review'))
  );
  card.append(main, side);
  return card;
}

async function loadVoidRequests() {
  try {
    const requests = await api('/invoices/void-requests?status=pending&limit=50');
    $('voidRequestList').replaceChildren(...(requests.length
      ? requests.map(requestCard)
      : [element('div', 'empty-state', t('treasury.cancellationsEmpty'))]));
  } catch (err) {
    $('voidRequestList').replaceChildren(element('div', 'empty-state', err.message));
  }
}

function openReview(request, decision) {
  pendingReview = { request, decision };
  $('reviewError').textContent = '';
  $('reviewReason').value = '';
  $('reviewContext').textContent = [
    request.invoiceNumber,
    request.patientName,
    formatMoney(request.total),
    `${t('treasury.requestReason')}: ${request.reason}`
  ].filter(Boolean).join(' · ');
  const blocked = decision === 'approve' && Number(request.paidAmount) > 0;
  $('reviewPaidWarning').hidden = !blocked;
  const confirm = $('confirmReview');
  confirm.disabled = blocked;
  confirm.textContent = decision === 'approve' ? t('treasury.approve') : t('treasury.reject');
  confirm.className = `btn ${decision === 'approve' ? 'btn-danger' : 'btn-primary'}`;
  $('reviewDialog').showModal();
}

async function submitReview(event) {
  event.preventDefault();
  if (!pendingReview) return;
  const { request, decision } = pendingReview;
  const confirm = $('confirmReview');
  confirm.disabled = true;
  $('reviewError').textContent = '';
  try {
    await api(`/invoices/void-requests/${request.id}/review`, {
      decision,
      reason: $('reviewReason').value.trim() || undefined
    }, { idempotencyKey: newIdempotencyKey() });
    closeDialog('reviewDialog');
    notify(decision === 'approve'
      ? t('treasury.approved', { number: request.invoiceNumber })
      : t('treasury.rejected', { number: request.invoiceNumber }));
    await Promise.all([loadInvoices(), loadVoidRequests()]);
    if (selectedInvoiceId === request.invoiceId) await loadDetail(request.invoiceId);
  } catch (err) {
    $('reviewError').textContent = err.message;
    notify(err.message, true);
  } finally {
    confirm.disabled = false;
  }
}

function receiptRow(label, value) {
  const row = element('div', 'receipt-row');
  row.append(element('span', '', label), element('strong', '', value || t('common.unknown')));
  return row;
}

async function printWaitingReceipt(invoiceId) {
  try {
    const receipt = await api(`/invoices/${invoiceId}/waiting-receipt`);
    $('receiptBranch').textContent = receipt.branchName || t('app.name');
    $('receiptSubtitle').textContent = t('app.name');
    $('receiptTitle').textContent = t('receipt.title');
    $('receiptQueueLabel').textContent = t('receipt.queue');
    $('receiptQueue').textContent = receipt.queueNumber || t('common.unknown');
    $('receiptTotal').textContent = formatMoney(receipt.total);

    const rows = [
      receiptRow(t('receipt.patient'), receipt.patientName),
      receiptRow(t('receipt.mrn'), receipt.patientMrn),
      receiptRow(t('receipt.visit'), receipt.visitNumber),
      receiptRow(t('receipt.specialty'), specialtyLabel(receipt.specialty)),
      receiptRow(t('receipt.doctor'), receipt.doctorName),
      receiptRow(t('receipt.invoice'), receipt.invoiceNumber),
      receiptRow(t('receipt.receiptNo'), receipt.receiptNumber),
      receiptRow(t('receipt.date'), formatDate(receipt.printedAt))
    ];
    $('receiptRows').replaceChildren(...rows);

    const paymentRows = [];
    if (Number(receipt.discountAmount) > 0) {
      paymentRows.push(receiptRow(t('receipt.discount'), formatMoney(receipt.discountAmount)));
    }
    paymentRows.push(
      receiptRow(t('receipt.paid'), formatMoney(receipt.paidAmount)),
      receiptRow(t('receipt.remaining'), formatMoney(receipt.remaining))
    );
    $('receiptPaymentRows').replaceChildren(...paymentRows);
    $('receiptWaitingHint').textContent = t('receipt.waitingHint');
    $('receiptThanks').textContent = t('receipt.thanks');
    $('receiptPrintedAt').textContent = formatDate(receipt.printedAt);
    $('receiptPrint').setAttribute('aria-hidden', 'false');

    window.setTimeout(() => window.print(), 50);
  } catch (err) {
    notify(err.message, true);
  }
}

document.querySelectorAll('[data-close]').forEach((button) => {
  button.addEventListener('click', () => closeDialog(button.dataset.close));
});

$('reviewForm').addEventListener('submit', submitReview);

i18n.ready
  .then(async () => {
    initTheme($('themeToggle'));
    if (!document.querySelector('.app-nav')) {
      document.body.append(Object.assign(document.createElement('script'), { src: '../../assets/js/nav.js' }));
    }
    await Promise.all([loadShift(), loadInvoices(), loadVoidRequests()]);
  })
  .catch((err) => notify(err.message, true));
