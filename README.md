# نظام إدارة المستشفى التخصصي
## Specialized Hospital Management System

**Design Identity:** Luxury Minimal — Quiet Elegance  
**Architecture:** Modular Monolith  
**Stack:** Node.js + Express + PostgreSQL + Redis + Socket.IO + Vanilla JS + Electron

---

## حالة التنفيذ الفعلية

| المرحلة | الاسم | الحالة الفعلية |
|---------|------|----------------|
| 0 | الأساس والبنية التحتية | جزئية: Express + `/api/v1` + مصادقة Argon2id/JWT + RBAC + سجل تدقيق + migrations + Health. **ناقص:** Redis/Socket.IO/worker/2FA/RLS/Docker |
| 1 | ملف المريض والاستقبال | **على PostgreSQL:** تسجيل، MRN تسلسلي، تنبيه التكرار، بحث، سجل وصول. الزيارات والطابور على القاعدة (ترقيم، رقم دور يومي، نداء آمن من التعارض، بدء/إنهاء/إلغاء بسبب). **ناقص:** دمج الملفات، حجز المواعيد، شاشات النداء اللحظية |
| 2–10 | باقي الأقسام | هياكل خدمات (in-memory) بدون قاعدة بيانات ولا مسارات API بعد |

## التشغيل

```bash
cp .env.example .env        # ضع DATABASE_URL و JWT_SECRET
npm install
npm run migrate             # يطبق apps/server/src/db/migrations/*.sql
ADMIN_USERNAME=admin ADMIN_PASSWORD='كلمة-طويلة-10+' npm run seed
npm run dev                 # API على PORT
npm test                    # يحتاج TEST_DATABASE_URL (PostgreSQL محلي)
```

## الخطوة التالية

1. دمج الملفات المكررة + الحجز المسبق
2. الخزينة والفواتير على القاعدة (NUMERIC + Ledger + Idempotency في جدول)
3. Outbox حقيقي + `worker.js` ثم Socket.IO للتحديث اللحظي
4. Zod للتحقق، 2FA، Rate Limiting

## الشاشات المتوفرة حالياً

- `apps/web/screens/dashboard/` — لوحة القيادة
- `apps/web/screens/reception/` — الاستقبال
- `apps/web/screens/cashier/` — الخزينة
- `apps/web/screens/doctor/` — شاشة الطبيب
- `apps/web/screens/lab/` — المعمل
- `apps/web/screens/er/` — الطوارئ
- `apps/web/screens/ward/` — الداخلي والأسرة
- `apps/web/screens/or/` — غرف العمليات
- `apps/web/screens/inventory/` — المخازن

---

## الألوان الرسمية

- Midnight Navy `#17263C`
- Deep Navy `#223650`
- Warm Pearl `#F7F6F2`
- Pure White `#FFFFFF`
- Champagne Gold `#B79A70`
- Soft Sage `#8FA99A`

---

## الملاحظات

- الخدمات في المراحل 2–10 تخزن في الذاكرة فقط (تضيع عند إعادة التشغيل) وهي هياكل أولية
- Skills Library موجودة في `.claude/`
