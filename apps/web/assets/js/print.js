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

  // Prints through a hidden iframe: works after an async fetch (no popup blocker)
  // and on mobile. Falls back to a popup only if the iframe cannot print.
  function openPrintWindow(title, bodyHtml, { slip = false } = {}) {
    const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<style>
  @page { size: ${slip ? '80mm auto' : 'A4'}; margin: ${slip ? '0' : '12mm'}; }
  * { box-sizing: border-box; }
  body { font-family: 'IBM Plex Sans Arabic', -apple-system, Tahoma, sans-serif; color: #1a1a1a; background: #fff; margin: 0; padding: 16px; }
  .sheet { max-width: ${slip ? '72mm' : '180mm'}; margin: 0 auto; }
  .big { font-size: 2.6rem; font-weight: 700; text-align: center; margin: 8px 0; }
  .center { text-align: center; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0A63D1; padding-bottom: 12px; margin-bottom: 16px; }
  .brand { font-size: 1.25rem; font-weight: 700; color: #0A63D1; }
  .sub { color: #555; font-size: 0.9rem; margin-top: 4px; }
  .meta { text-align: left; font-size: 0.85rem; color: #444; }
  h2 { font-size: 1.05rem; margin: 0 0 10px; color: #0A63D1; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; }
  th, td { border-bottom: 1px solid #ddd; padding: 8px 6px; text-align: right; font-size: 0.9rem; }
  th { background: #E6F0FD; color: #0A63D1; font-weight: 600; }
  .totals { margin-top: 12px; width: 100%; max-width: 280px; margin-inline-start: auto; }
  .totals tr td { border: none; padding: 4px 0; }
  .totals tr td:last-child { text-align: left; font-weight: 600; }
  .badge { display: inline-block; padding: 2px 10px; border-radius: 999px; background: #E6F0FD; font-size: 0.8rem; }
  .foot { margin-top: 28px; font-size: 0.8rem; color: #666; border-top: 1px dashed #ccc; padding-top: 10px; }
  .actions-print { margin: 16px 0; text-align: center; }
  .actions-print button { font: inherit; padding: 8px 18px; margin: 0 4px; cursor: pointer; }
  @media print {
    .actions-print { display: none !important; }
    body { padding: 0; }
  }
  body.slip { padding: 2mm 3mm; font-size: 11px; line-height: 1.35; }
  .slip .sheet { width: 74mm; max-width: 74mm; }
  .slip .brand { font-size: 13px; }
  .slip .sub { font-size: 10px; margin-top: 1px; }
  .slip .big { font-size: 26px; margin: 2px 0; }
  .slip table { margin: 3px 0; border-top: 1px dashed #999; }
  .slip th, .slip td { padding: 1.5px 0; font-size: 10.5px; border-bottom: 0; background: none; color: #111; vertical-align: top; }
  .slip th { font-weight: 600; padding-inline-end: 6px; }
  .slip td { text-align: left; font-variant-numeric: tabular-nums; }
  .slip .items th, .slip .items td { text-align: right; }
  .slip .items td.num, .slip .items th.num { text-align: left; }
  .slip .strong td, .slip .strong th { font-weight: 700; font-size: 12px; }
  .slip .foot { margin-top: 4px; padding-top: 3px; font-size: 9.5px; }
</style></head><body${slip ? ' class="slip"' : ''}>
<div class="sheet">${bodyHtml}</div>
</body></html>`;
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;inset-inline-end:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(frame);
    const w = frame.contentWindow;
    const cleanup = () => setTimeout(() => frame.remove(), 60000);
    const fallback = () => {
      const win = window.open('', '_blank', 'width=800,height=900');
      if (!win) throw new Error('تعذرت الطباعة — اسمح بالنوافذ المنبثقة ثم أعد المحاولة');
      win.document.write(html);
      win.document.close();
      setTimeout(() => { try { win.focus(); win.print(); } catch (_) { /* user can print manually */ } }, 300);
    };
    try {
      w.document.open();
      w.document.write(html);
      w.document.close();
      const go = () => { try { w.focus(); w.print(); } catch (_) { fallback(); } finally { cleanup(); } };
      if (w.document.readyState === 'complete') setTimeout(go, 200);
      else frame.addEventListener('load', () => setTimeout(go, 200), { once: true });
    } catch (_) {
      frame.remove();
      fallback();
    }
    return w;
  }

  // Print any DOM block (a list, a report table, a card) with the shared letterhead
  function printElement(el, title, subtitle) {
    const node = typeof el === 'string' ? document.querySelector(el) : el;
    if (!node) throw new Error('لا يوجد محتوى للطباعة');
    const clone = node.cloneNode(true);
    clone.querySelectorAll('button, input, select, textarea, .no-print, [hidden]').forEach((n) => n.remove());
    const body = `<div class="head"><div><div class="brand">المستشفى التخصصي</div><div class="sub">${esc(subtitle || title)}</div></div>
      <div class="meta"><div>${new Date().toLocaleString('ar-EG-u-nu-latn')}</div></div></div>
      <h2>${esc(title)}</h2>${clone.innerHTML}
      <div class="foot">تمت الطباعة من نظام المستشفى</div>`;
    return openPrintWindow(title, body);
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

    const company = (Number(inv.companyShare) > 0 || Number(inv.hospitalShare) > 0)
      ? `<tr><td>تحمل الشركة</td><td>${money(inv.companyShare || 0)} ج.م</td></tr>
         <tr><td>تحمل المستشفى</td><td>${money(inv.hospitalShare || 0)} ج.م</td></tr>
         <tr><td>تحمل المريض</td><td>${money(inv.patientShare != null ? inv.patientShare : inv.total)} ج.م</td></tr>`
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
        ${Number(inv.vatTotal) > 0 ? `<tr><td>ضريبة القيمة المضافة</td><td>${money(inv.vatTotal)} ج.م</td></tr>` : ''}
        <tr><td>الإجمالي</td><td>${money(inv.total)} ج.م</td></tr>
        <tr><td>المدفوع</td><td>${money(inv.paidAmount)} ج.م</td></tr>
        <tr><td>المتبقي</td><td>${money(inv.remaining != null ? inv.remaining : (Number(inv.total) - Number(inv.paidAmount || 0)))} ج.م</td></tr>
        ${company}
      </table>
      <div class="foot">
        وثيقة صادرة من نظام إدارة المستشفى — ${new Date().toLocaleString('ar-EG-u-nu-latn')}
        ${opts.footerNote ? '<br>' + esc(opts.footerNote) : ''}
      </div>`;
    return openPrintWindow(inv.invoiceNumber || 'فاتورة', body);
  }

  /** 80mm payment receipt for the patient: compact thermal slip, no browser header or footer. */
  function printPaymentReceipt(inv, payment) {
    const amount = (v) => `${money(v)} ج.م`;
    const tr = ([k, v], cls) => (v || v === 0) && v !== '—' ? `<tr${cls ? ` class="${cls}"` : ''}><th>${esc(k)}</th><td>${esc(v)}</td></tr>` : '';
    const when = (payment.createdAt ? new Date(payment.createdAt) : new Date())
      .toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' });
    const items = (inv.items || []).map((it) => {
      const line = Number(it.lineTotal ?? (Number(it.amount) * Number(it.quantity || 1)));
      const qty = Number(it.quantity || 1) > 1 ? ` ×${esc(it.quantity)}` : '';
      return `<tr><td>${esc(it.description || '')}${qty}</td><td class="num">${money(line)}</td></tr>`;
    }).join('');
    const body = `
      <div class="center"><div class="brand">المستشفى التخصصي</div><div class="sub">إيصال سداد · ${esc(when)}</div></div>
      <table>
        ${tr(['رقم الإيصال', payment.receiptNumber || payment.id])}
        ${tr(['السند الدفتري', payment.bookReceiptNumber])}
        ${tr(['الفاتورة', inv.invoiceNumber])}
        ${tr(['المريض', inv.patientName])}
        ${tr(['رقم الملف', inv.patientMrn])}
        ${tr(['الطبيب', inv.doctorName])}
        ${tr(['العيادة', inv.specialty])}
        ${tr(['رقم الدور', inv.queueNumber])}
      </table>
      ${items ? `<table class="items"><thead><tr><th>الخدمة</th><th class="num">القيمة</th></tr></thead><tbody>${items}</tbody></table>` : ''}
      <table>
        ${tr(['الإجمالي', amount(inv.total)])}
        ${tr(['المسدد الآن', amount(payment.amount)], 'strong')}
        ${tr(['الطريقة', { cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل' }[payment.method] || payment.method])}
        ${tr(['المتبقي', amount(inv.remaining)])}
        ${tr(['المحصّل', payment.cashierName])}
      </table>
      <div class="foot center">شكراً لزيارتكم</div>`;
    return openPrintWindow(payment.receiptNumber || 'إيصال', body, { slip: true });
  }

  function printPatientFile(timeline) {
    const p = timeline.patient || {};
    const events = timeline.events || [];
    const rows = events.slice(0, 40).map((e) =>
      `<tr><td>${esc((e.at || '').toString().slice(0, 19).replace('T',' '))}</td>
       <td>${esc(e.type)}</td><td>${esc(e.title)}</td><td>${esc(e.detail)}</td></tr>`
    ).join('') || '<tr><td colspan="4">لا أحداث</td></tr>';
    const body = `
      <div class="head">
        <div>
          <div class="brand">المستشفى التخصصي</div>
          <div class="sub">ملف المريض</div>
        </div>
        <div class="meta">
          <div><strong>${esc(p.mrn || '')}</strong></div>
          <div>${esc(p.fullName || '')}</div>
        </div>
      </div>
      <table>
        <tr><th>الهاتف</th><td>${esc(p.phone || '—')}</td><th>النوع</th><td>${esc(p.gender || '—')}</td></tr>
        <tr><th>تاريخ الميلاد</th><td>${esc(p.dateOfBirth || '—')}</td><th>فصيلة الدم</th><td>${esc(p.bloodType || '—')}</td></tr>
        <tr><th>الحساسية</th><td colspan="3">${esc((p.allergies || []).join('، ') || 'لا يوجد')}</td></tr>
      </table>
      <h2>الخط الزمني</h2>
      <table>
        <thead><tr><th>الوقت</th><th>النوع</th><th>العنوان</th><th>التفاصيل</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="foot">طُبع من نظام إدارة المستشفى — ${new Date().toLocaleString('ar-EG-u-nu-latn')}</div>`;
    return openPrintWindow(p.mrn || 'ملف مريض', body);
  }

  
  function printPharmacyInvoice(sale) {
    const items = sale.items || [];
    const rows = items.map((it) => `<tr>
      <td>${esc(it.name)}</td><td>${esc(it.lotNumber || '')}</td><td>${esc(it.expiryDate || '')}</td>
      <td>${esc(it.quantity)}</td><td>${money(it.unitPrice)}</td><td>${money(it.lineTotal)}</td>
    </tr>`).join('') || '<tr><td colspan="6">—</td></tr>';
    const body = `
      <div class="head">
        <div><div class="brand">صيدلية المستشفى</div><div class="sub">فاتورة بيع أدوية</div></div>
        <div class="meta">
          <div><strong>${esc(sale.invoiceNumber || '')}</strong></div>
          <div>${esc((sale.createdAt || '').toString().slice(0,19).replace('T',' '))}</div>
        </div>
      </div>
      <table>
        <tr><th>العميل</th><td>${esc(sale.customerName || (sale.patientId ? 'مريض #' + sale.patientId : 'نقدي'))}</td>
        <th>الدفع</th><td>${esc(sale.paymentMethod || 'cash')}</td></tr>
      </table>
      <table>
        <thead><tr><th>الصنف</th><th>تشغيلة</th><th>صلاحية</th><th>كمية</th><th>سعر</th><th>الإجمالي</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <table class="totals">
        <tr><td>المجموع</td><td>${money(sale.subtotal)} ج.م</td></tr>
        <tr><td>خصم</td><td>${money(sale.discount)} ج.م</td></tr>
        <tr><td>الإجمالي</td><td>${money(sale.total)} ج.م</td></tr>
        <tr><td>المدفوع</td><td>${money(sale.paidAmount)} ج.م</td></tr>
      </table>
      <div class="foot">نظام إدارة صيدلية المستشفى — يُرجى مراجعة تاريخ الصلاحية قبل الاستخدام</div>`;
    return openPrintWindow(sale.invoiceNumber || 'صيدلية', body);
  }

  // One sheet for every verified order passed in; data comes from the report endpoints only.
  function printLabReport({ patient, reports }, logo) {
    const FLAG = { low: 'منخفض', high: 'مرتفع', critical: 'حرج' };
    const when = (v) => (v ? new Date(v).toLocaleString('ar-EG-u-nu-latn') : '');
    const gender = { male: 'ذكر', female: 'أنثى' }[patient.gender] || patient.gender || '—';
    const age = patient.dateOfBirth ? Math.floor((Date.now() - new Date(patient.dateOfBirth).getTime()) / 31557600000) : '—';
    const sections = reports.map((r) => `
      <h2>طلب #${esc(r.orderId)}${r.barcode ? ' · ' + esc(r.barcode) : ''}${r.version > 1 ? ' · نسخة معدّلة ' + esc(r.version) : ''}</h2>
      <table><thead><tr><th>الفحص</th><th>النتيجة</th><th>الوحدة</th><th>المعدل الطبيعي</th><th>التنبيه</th></tr></thead><tbody>
      ${r.tests.map((t) => `<tr><td>${esc(t.name)}</td><td${t.flag && t.flag !== 'normal' ? ' style="font-weight:700"' : ''}>${esc(t.value)}</td><td>${esc(t.unit || '')}</td><td>${esc(t.referenceRange || '')}</td><td>${esc(FLAG[t.flag] || '')}</td></tr>`).join('')}
      </tbody></table>
      <div style="display:flex;justify-content:space-between;margin-bottom:18px;font-size:0.85rem">
        <span>اعتمدها: <strong>${esc(r.verifiedBy || '—')}</strong> · ${esc(when(r.verifiedAt))}</span>
        <span>التوقيع: ........................</span>
      </div>`).join('');
    const body = `
      <div class="head">
        <div style="display:flex;gap:10px;align-items:center">${logo ? `<img src="${esc(logo)}" alt="" style="height:48px">` : ''}
          <div><div class="brand">المستشفى التخصصي</div><div class="sub">تقرير نتائج المعمل</div></div></div>
      </div>
      <table>
        <tr><th>المريض</th><td>${esc(patient.name)}</td><th>الرقم الطبي</th><td>${esc(patient.mrn || '')}</td></tr>
        <tr><th>النوع</th><td>${esc(gender)}</td><th>السن</th><td>${esc(age)}</td></tr>
      </table>
      ${sections}
      <div class="foot">تمت الطباعة ${when(Date.now())}</div>`;
    return openPrintWindow('نتائج المعمل', body);
  }

  function printRadiologyReport(report, order, patient) {
    const body = `
      <div class="head">
        <div><div class="brand">المستشفى التخصصي</div><div class="sub">تقرير أشعة</div></div>
        <div class="meta"><div><strong>تقرير #${esc(report.id || '')}</strong></div>
        <div>${esc(((report.reportedAt || report.createdAt || '')+'').slice(0,19).replace('T',' '))}</div></div>
      </div>
      <table>
        <tr><th>المريض</th><td>${esc((order && order.patientName) || (patient && patient.fullName) || '')}</td><th>الرقم الطبي</th><td>${esc((order && order.patientMrn) || (patient && patient.mrn) || '')}</td></tr>
        <tr><th>الفحص</th><td>${esc((order && order.items && order.items[0] && order.items[0].name) || report.modality || '')}</td><th>الحالة</th><td><span class="badge">${esc(report.status === 'verified' ? 'معتمد' : report.status === 'final' ? 'نهائي' : 'مسودة')}</span></td></tr>
      </table>
      <h2>الاستنتاج</h2><p style="white-space:pre-wrap">${esc(report.impression || '-')}</p>
      <h2>التفاصيل</h2><p style="white-space:pre-wrap">${esc(report.findings || '-')}</p>
      <div class="foot">تمت الطباعة من نظام المستشفى — ${new Date().toLocaleString('ar-EG-u-nu-latn')}</div>`;
    return openPrintWindow('تقرير أشعة', body);
  }

  function printEncounter(encounter) {
    const p = encounter.patient || {}; const v = encounter.visit || {};
    const notes = (encounter.notes || []).map((n) => `<tr>
      <td>${esc(((n.createdAt || '')+'').slice(0,19).replace('T',' '))}</td>
      <td>${esc(n.chiefComplaint || '')}</td><td>${esc((n.diagnosis || []).join ? (n.diagnosis || []).join(', ') : (n.diagnosis || ''))}</td><td>${esc(n.plan || '')}</td>
    </tr>`).join('') || '<tr><td colspan="4">لا توجد ملاحظات</td></tr>';
    const orders = (encounter.orders || []).map((o) => `<tr><td>${esc(o.type || '')}</td><td>${esc((o.items || []).map(i => i.name || i).join(', '))}</td><td>${esc(o.status || '')}</td></tr>`).join('') || '<tr><td colspan="3">لا توجد طلبات</td></tr>';
    const body = `
      <div class="head"><div><div class="brand">المستشفى التخصصي</div><div class="sub">ملخص زيارة</div></div>
      <div class="meta"><div><strong>زيارة #${esc(v.id || '')}</strong></div><div>${esc(((v.createdAt || '')+'').slice(0,19).replace('T',' '))}</div></div></div>
      <table><tr><th>المريض</th><td>${esc(p.fullName || '')}</td><th>MRN</th><td>${esc(p.mrn || '')}</td></tr>
      <tr><th>التخصص</th><td>${esc(v.specialty || '')}</td><th>الحالة</th><td>${esc(v.status || '')}</td></tr>
      <tr><th>الهاتف</th><td>${esc(p.phone || '-')}</td><th>الطبيب</th><td>${esc(v.doctorName || '-')}</td></tr></table>
      <h2>الملاحظات السريرية</h2>
      <table><thead><tr><th>الوقت</th><th>الشكوى</th><th>التشخيص</th><th>الخطة</th></tr></thead><tbody>${notes}</tbody></table>
      <h2>الطلبات</h2>
      <table><thead><tr><th>النوع</th><th>العناصر</th><th>الحالة</th></tr></thead><tbody>${orders}</tbody></table>
      <div class="foot">تمت الطباعة من نظام المستشفى — ${new Date().toLocaleString('ar-EG-u-nu-latn')}</div>`;
    return openPrintWindow('ملخص زيارة', body);
  }

  function printGenericReport(title, subtitle, metaRows, tableHeaders, tableRows, footerNote) {
    const meta = (metaRows || []).map(r => `<tr><th>${esc(r[0])}</th><td>${esc(r[1])}</td><th>${esc(r[2] || '')}</th><td>${esc(r[3] || '')}</td></tr>`).join('');
    const head = (tableHeaders || []).map(h => `<th>${esc(h)}</th>`).join('');
    const rows = (tableRows || []).map(r => `<tr>${r.map(c => `<td>${esc(c ?? '')}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${(tableHeaders || []).length || 1}">لا توجد بيانات</td></tr>`;
    const body = `
      <div class="head"><div><div class="brand">المستشفى التخصصي</div><div class="sub">${esc(subtitle || title)}</div></div>
      <div class="meta"><div>${new Date().toLocaleString('ar-EG-u-nu-latn')}</div></div></div>
      ${meta ? `<table>${meta}</table>` : ''}
      <h2>${esc(title)}</h2>
      <table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>
      <div class="foot">${esc(footerNote || 'تمت الطباعة من نظام المستشفى')}</div>`;
    return openPrintWindow(title, body);
  }
  function printPatientCard(card) {
    const body = `
      <div class="head"><div class="brand">بطاقة مريض</div><div class="meta"><strong>${esc(card.mrn)}</strong></div></div>
      <h2 class="center">${esc(card.fullName || '')}</h2>
      <div class="center" style="margin:16px 0">${card.barcodeSvg || ''}</div>
      <div class="center">${card.qrSvg || ''}</div>
      <div class="foot">لا تُطبع بيانات حساسة على السوار، الرقم الطبي فقط</div>`;
    return openPrintWindow(card.mrn, body);
  }

  /** 80mm slip: queue ticket after check-in or booking confirmation. rows: [[label, value], …] */
  function printSlip({ title, big, rows = [], note }) {
    const body = `
      <div class="center"><div class="brand">المستشفى التخصصي</div><div class="sub">${esc(title)}</div></div>
      ${big != null ? `<div class="big">${esc(big)}</div>` : ''}
      <table>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v ?? '—')}</td></tr>`).join('')}</table>
      <div class="foot center">${esc(note || '')}<br>${new Date().toLocaleString('ar-EG-u-nu-latn')}</div>`;
    return openPrintWindow(title, body, { slip: true });
  }

  /** 80mm waiting receipt for a fully collected invoice, from GET /invoices/:id/waiting-receipt */
  function printWaitingReceipt(r) {
    const amount = (v) => `${money(v)} ج.م`;
    const when = (v) => new Date(v).toLocaleString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' });
    const method = { cash: 'نقدي', card: 'بطاقة', transfer: 'تحويل' };
    const table = (rows) => `<table>${rows.filter(Boolean).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>`;
    const body = `
      <div class="center"><div class="brand">المستشفى التخصصي</div><div class="sub">إيصال الانتظار · رقم الدور</div></div>
      <div class="big">${esc(r.visit.queueNumber ?? '—')}</div>
      ${table([
        ['المريض', r.patient.fullName],
        ['رقم الملف', r.patient.mrn],
        ['الطبيب', r.visit.doctorName || ''],
        ['العيادة / التخصص', r.visit.specialty || ''],
        ['رقم الزيارة', r.visit.visitNumber || ''],
        r.visit.openedAt && ['تاريخ الزيارة', when(r.visit.openedAt)]
      ])}
      ${table([
        ['رقم الفاتورة', r.invoiceNumber],
        ...r.items.map((it) => [`${it.description}${Number(it.quantity) > 1 ? ` ×${it.quantity}` : ''}`, amount(it.lineTotal)]),
        ['قبل الخصم', amount(r.subtotal)],
        Number(r.discount) > 0 && [`خصم ${Number(r.discountPercent)}%`, `-${amount(r.discount)}`],
        ['الإجمالي', amount(r.total)],
        ['المدفوع', amount(r.paidAmount)],
        ['المتبقي', amount(Number(r.total) - Number(r.paidAmount))]
      ])}
      ${table([
        ...r.receipts.flatMap((p) => [
          [`إيصال السداد ${p.receiptNumber}`, `${amount(p.amount)} · ${method[p.method] || p.method}`],
          p.bookReceiptNumber && ['رقم السند الدفتري', p.bookReceiptNumber]
        ]),
        ['المحصّل', r.receipts[0]?.collectedBy || ''],
        ['وقت الطباعة', when(r.printedAt)]
      ])}
      <div class="foot center">نسخة رقم ${esc(r.copy)} · يرجى الانتظار حتى يُنادى عليك</div>`;
    return openPrintWindow('إيصال الانتظار', body, { slip: true });
  }

  global.HospitalPrint = { printWaitingReceipt, printElement, printPatientCard, printSlip, printInvoice, printPaymentReceipt, printPatientFile, printPharmacyInvoice, printLabReport, printRadiologyReport, printEncounter, printGenericReport, openPrintWindow, money, esc };


})(typeof window !== 'undefined' ? window : globalThis);
