import { useEffect, useRef } from 'react';
import { api, print, toast } from '../../lib/legacy';
import { useAction, useLoad } from '../../lib/hooks';
import { dateTime, money } from '../../lib/format';
import { ExportButtons } from '../../components/ExportButtons';

type Invoice = { id: number; invoiceNumber: string; patientName?: string; total: string; createdAt: string };

async function printReceipt(invoiceId: number) {
  print('printWaitingReceipt', await api(`/invoices/${invoiceId}/waiting-receipt`));
}

export function Screen() {
  const { data, error, loading } = useLoad(() => api<Invoice[]>('/invoices?status=paid&limit=30'));
  const { busy, run } = useAction();
  const printedFromLink = useRef(false);

  // A link such as ../waiting-receipt/?invoice=12 prints that invoice straight away
  useEffect(() => {
    if (printedFromLink.current) return;
    printedFromLink.current = true;
    const wanted = Number(new URLSearchParams(location.search).get('invoice'));
    if (Number.isInteger(wanted) && wanted > 0) printReceipt(wanted).catch((e: Error) => toast.error(e.message));
  }, []);

  return (
    <>
      <div className="page-header"><h1 className="page-title">إيصال الانتظار</h1></div>
      {error && <p className="message error" role="alert">{error.message}</p>}
      <section className="panel wr-panel">
        <div className="panel-title"><span>فواتير محصّلة حديثاً</span>
          <ExportButtons title="فواتير محصّلة حديثاً" rows={data} columns={[
            { label: 'الفاتورة', value: (i) => i.invoiceNumber }, { label: 'المريض', value: (i) => i.patientName },
            { label: 'التاريخ', value: (i) => dateTime(i.createdAt) }, { label: 'الإجمالي', type: 'money', total: true, value: (i) => i.total }
          ]} /></div>
        {loading && !data ? <div className="muted">جارٍ التحميل…</div>
          : data?.length ? data.map((inv) => (
            <div className="invoice-row" key={inv.id}>
              <div>
                <div dir="auto">{`${inv.invoiceNumber} · ${inv.patientName || ''}`}</div>
                <div className="muted">{dateTime(inv.createdAt)}</div>
              </div>
              <span className="amount">{money(inv.total)}</span>
              <button className="btn" type="button" disabled={busy} onClick={() => void run(() => printReceipt(inv.id))}>طباعة إيصال الانتظار</button>
            </div>
          )) : <div className="muted">لا توجد فواتير محصّلة</div>}
      </section>
    </>
  );
}
