# نظام إدارة المستشفى التخصصي
## Specialized Hospital Management System

**Design Identity:** Luxury Minimal — Quiet Elegance  
**Architecture:** Modular Monolith  
**Stack:** Node.js + Express + PostgreSQL + Redis + Socket.IO + Vanilla JS + Electron

---

## حالة التنفيذ

| المرحلة | الاسم | الحالة |
|---------|------|--------|
| 0 | الأساس والبنية التحتية | جزئية: منجز: Argon2id، قفل الحساب، RBAC، سجل التدقيق والوصول، Outbox، migrations، CI، Docker (لم يُبنَ بعد). الباقي: 2FA، تشفير الحقول، RLS، مستخدمان للقاعدة، Idempotency، WebSocket، Redis، النسخ الاحتياطي، OpenAPI |
| 1 | ملف المريض والاستقبال | جزئية: تسجيل، بحث، زيارة، طابور. الباقي: الحجز، الدمج، الباركود، البحث العربي |
| 2–10 | بقية المراحل | خدمات أولية وشاشات تجريبية غير مربوطة بالـ API |

المربوط بقاعدة البيانات: `screens/login` و `screens/reception`، وهما بالعربية والإنجليزية (`apps/web/i18n`).

## التشغيل على Render

الإعدادات في `render.yaml`. المتغيرات السرية: `DATABASE_URL` و `JWT_SECRET` (32 حرفاً على الأقل) و `ADMIN_PASSWORD` (لإنشاء أول مدير).
مسار فحص الصحة `/health`، وفحص القاعدة `/health/ready`.

الوركر يرحّل أحداث جدول `outbox` ويعمل داخل خدمة الـ API. لفصله: خدمة Background Worker بأمر `npm run worker`، مع `RUN_WORKER=false` على خدمة الـ API.

## الألوان الرسمية

- Midnight Navy `#17263C`
- Deep Navy `#223650`
- Warm Pearl `#F7F6F2`
- Pure White `#FFFFFF`
- Champagne Gold `#B79A70`
- Soft Sage `#8FA99A`

---
