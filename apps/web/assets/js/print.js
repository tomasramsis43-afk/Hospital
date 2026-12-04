/**
 * Shared print helpers — invoices, receipts, patient cards
 */
(function (global) {
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => (
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
    ));
  }

  function money(v) {
    const n = Number(v || 0);
    return Number.isFinite(n) ? n.toFixed(2) : '0.00';
  }

  function openPrintWindow(title, bodyHtml) {
    const win = window.open('', '_blank', 'noopener,noreferrer,width=800,height=900');
    if (!win) throw new Error('المتصفح منع النافذة المنبثقة — اسمح بالنوافذ للطباعة');
    win.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: 'IBM Plex Sans Arabic', Tahoma, sans-serif; color: #1a1a1a; background: #fff; margin: 0; padding: 16px; }
  .sheet { max-width: 180mm; margin: 0 auto; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #2E4A3B; padding-bottom: 12px; margin-bottom: 16px; }
  .brand { font-size: 1.25rem; font-weight: 700; color: #2E4A3B; }
  .sub { color: #555; font-size: 0.9rem; margin-top: 4px; }
  .meta { text-align: left; font-size: 0.85rem; color: #444; }
  h2 { font-size: 1.05rem; margin: 0 0 10px; color: #2E4A3B; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; }
  th, td { border-bottom: 1px solid #ddd; padding: 8px 6px; text-align: right; font-size: 0.9rem; }
  th { background: #EDF1E9; color: #2E4A3B; font-weight: 600; }
  .totals { margin-top: 12px; width: 100%; max-width: 280px; margin-inline-start: auto; }
  .totals tr td { border: none; padding: 4px 0; }
  .totals tr td:last-child { text-align: left; font-weight: 600; }
  .badge { display: inline-block; padding: 2px 10px; border-radius: 999px; background: #EDF1E9; font-size: 0.8rem; }
  .foot { margin-top: 28px; font-size: 0.8rem; color: #666; border-top: 1px dashed #ccc; padding-top: 10px; }
  .actions-print { margin: 16px 0; text-align: center; }
  .actions-print button { font: inherit; padding: 8px 18px; margin: 0 4px; cursor: pointer; }
  @media print {
    .actions-print { display: none !important; }
    body { padding: 0; }
  }
</style></head><body>
<div class="actions-print">
  <button onclick="window.print()">طباعة</button>
  <button onclick="window.close()">إغلاق</button>
</div>
<div class="sheet">${bodyHtml}</div>
<script>window.onload=function(){setTimeout(function(){window.print()},250)}<\/script>
</body></html>`);
    win.document.close();
    return win;
  }

  function statusAr(s) {
    const map = {
      sent: 'مُرسلة', approved: 'معتمدة', partial: 'مدفوعة جزئياً', paid: 'مدفوعة',
      returned: 'مُرجعة', voided: 'ملغاة', pending: 'معلقة'
    };
    return map[s] || s || '—';
  }

  /**
   * @param {object} inv — invoice from API (with items, patientName, …)
   * @param {object} [opts]
   */
  function printInvoice(inv, opts = {}) {
    const items = inv.items || [];
    const rows = items.map((it) => {
      const line = Number(it.lineTotal ?? it.line_total ?? (Number(it.amount) * Number(it.quantity || 1)));
      return `<tr>
        <td>${esc(it.description || it.name || '')}</td>
        <td>${esc(it.quantity ?? 1)}</td>
        <td>${money(it.amount)}</td>
        <td>${money(line)}</td>
      </tr>`;
    }).join('') || `<tr><td colspan="4">لا بنود</td></tr>`;

    const company = inv.companyShare != null && Number(inv.companyShare) > 0
      ? `<tr><td>حصة جهة التعاقد</td><td>${money(inv.companyShare)} ج.م</td></tr>
         <tr><td>حصة المريض</td><td>${money(inv.patientShare != null ? inv.patientShare : inv.total)} ج.م</td></tr>`
      : '';

    const body = `
      <div class="head">
        <div>
          <div class="brand">${esc(opts.hospitalName || 'المستشفى التخصصي')}</div>
          <div class="sub">فاتورة خدمات طبية</div>
        </div>
        <div class="meta">
          <div><strong>${esc(inv.invoiceNumber || '')}</strong></div>
          <div>${esc(statusAr(inv.status))}</div>
          <div>${esc((inv.createdAt || inv.created_at || '').toString().slice(0, 19).replace('T', ' '))}</div>
        </div>
      </div>
      <h2>بيانات المريض</h2>
      <table>
        <tr><th>الاسم</th><td>${esc(inv.patientName || '')}</td><th>الرقم الطبي</th><td>${esc(inv.patientMrn || '')}</td></tr>
        <tr><th>رقم الزيارة</th><td>${esc(inv.visitId || '—')}</td><th>الحالة</th><td><span class="badge">${esc(statusAr(inv.status))}</span></td></tr>
      </table>
      <h2>البنود</h2>
      <table>
        <thead><tr><th>الوصف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <table class="totals">
        <tr><td>المجموع الفرعي</td><td>${money(inv.subtotal ?? inv.total)} ج.م</td></tr>
        ${Number(inv.discount) > 0 ? `<tr><td>خصم ${esc(inv.discountPercent || '')}%</td><td>- ${money(inv.discount)} ج.م</td></tr>` : ''}
        <tr><td>الإجمالي</td><td>${money(inv.total)} ج.م</td></tr>
        <tr><td>المدفوع</td><td>${money(inv.paidAmount)} ج.م</td></tr>
        <tr><td>المتبقي</td><td>${money(inv.remaining != null ? inv.remaining : (Number(inv.total) - Number(inv.paidAmount || 0)))} ج.م</td></tr>
        ${company}
      </table>
      <div class="foot">
        وثيقة صادرة من نظام إدارة المستشفى — ${new Date().toLocaleString('ar-EG')}
        ${opts.footerNote ? '<br>' + esc(opts.footerNote) : ''}
      </div>`;
    return openPrintWindow(inv.invoiceNumber || 'فاتورة', body);
  }

  function printPaymentReceipt(inv, payment) {
    const body = `
      <div class="head">
        <div>
          <div class="brand">المستشفى التخصصي</div>
          <div class="sub">إيصال سداد</div>
        </div>
        <div class="meta">
          <div><strong>${esc(payment.receiptNumber || payment.id || '')}</strong></div>
          <div>${esc((payment.createdAt || '').toString().slice(0, 19).replace('T', ' '))}</div>
        </div>
      </div>
      <table>
        <tr><th>الفاتورة</th><td>${esc(inv.invoiceNumber || '')}</td></tr>
        <tr><th>المريض</th><td>${esc(inv.patientName || '')} — ${esc(inv.patientMrn || '')}</td></tr>
        <tr><th>المبلغ</th><td><strong>${money(payment.amount)} ج.م</strong></td></tr>
        <tr><th>الطريقة</th><td>${esc({ cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل' }[payment.method] || payment.method || '')}</td></tr>
        <tr><th>المتبقي على الفاتورة</th><td>${money(inv.remaining)} ج.م</td></tr>
      </table>
      <div class="foot">شكراً لزيارتكم</div>`;
    return openPrintWindow(payment.receiptNumber || 'إيصال', body);
  }

  global.HospitalPrint = { printInvoice, printPaymentReceipt, openPrintWindow, money, esc };
})(typeof window !== 'undefined' ? window : globalThis);
