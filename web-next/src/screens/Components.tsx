import { useState } from 'react';
import { Button } from '../components/Button';
import { DataTable, type Column } from '../components/DataTable';
import { Dialog } from '../components/Dialog';
import { EmptyState } from '../components/EmptyState';
import { useToast } from '../components/Toast';
import { toggleTheme } from '../lib/theme';

interface Payment { id: number; invoice: string; patient: string; mrn: string; amount: number; method: string }

const SAMPLE: Payment[] = [
  { id: 1, invoice: 'INV-1042', patient: 'منى عبد الله', mrn: 'M-20931', amount: 450, method: 'نقدي' },
  { id: 2, invoice: 'INV-1043', patient: 'خالد <b>إبراهيم</b>', mrn: 'M-20944', amount: 1200, method: 'بطاقة' }
];

const COLUMNS: Column<Payment>[] = [
  { label: 'الفاتورة', render: (p) => p.invoice },
  { label: 'المريض', render: (p) => <><bdi>{p.patient}</bdi> <span className="muted">{p.mrn}</span></> },
  { label: 'المبلغ', render: (p) => p.amount.toFixed(2) },
  { label: 'الطريقة', render: (p) => p.method }
];

// Living reference for the building blocks every migrated screen will use.
export function Components() {
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [empty, setEmpty] = useState(false);

  const save = async () => {
    setSaving(true);
    await new Promise((r) => setTimeout(r, 1200));
    setSaving(false);
    toast.success('تم حفظ الفاتورة');
  };

  return (
    <main className="shell">
      <h1>معرض المكونات</h1>

      <section className="panel stack">
        <h2>الأزرار والتنبيهات</h2>
        <div className="row">
          <Button primary loading={saving} onClick={save}>حفظ الفاتورة</Button>
          <Button onClick={() => toast.error('تعذر الاتصال بالخادم. تأكد من الشبكة وأعد المحاولة.')}>تنبيه خطأ</Button>
          <Button onClick={() => toast.warning('الرصيد أقل من الحد الأدنى')}>تحذير</Button>
          <Button onClick={() => setOpen(true)}>فتح نافذة تأكيد</Button>
          <Button onClick={() => toggleTheme()}>تبديل الوضع الداكن</Button>
        </div>
      </section>

      <section className="panel stack">
        <h2>الجدول والحالة الفاضية</h2>
        <div className="row">
          <Button onClick={() => setEmpty((v) => !v)}>{empty ? 'عرض البيانات' : 'عرض حالة فاضية'}</Button>
        </div>
        <DataTable
          columns={COLUMNS}
          rows={empty ? [] : SAMPLE}
          rowKey={(p) => p.id}
          onRowClick={(p) => toast.info(`فتح الفاتورة ${p.invoice}`)}
          emptyTitle="لا عمليات مطابقة للفلاتر"
          emptyHint="غيّر الفلاتر أو وسّع المدة الزمنية."
        />
        <EmptyState icon="🧾" title="لا فواتير بعد" hint="الفواتير المرسلة من الاستقبال تظهر هنا." />
      </section>

      <Dialog
        open={open}
        title="إلغاء الفاتورة INV-1042"
        onClose={() => setOpen(false)}
        footer={<>
          <Button primary onClick={() => { setOpen(false); toast.success('تم إلغاء الفاتورة'); }}>تأكيد الإلغاء</Button>
          <Button onClick={() => setOpen(false)}>رجوع</Button>
        </>}
      >
        <p>سيتم إرجاع المبلغ المحصّل إن وُجد. لا يمكن التراجع عن الإلغاء.</p>
      </Dialog>
    </main>
  );
}
