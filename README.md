# نظام إدارة المستشفى التخصصي
## Specialized Hospital Management System

**Design Identity:** Luxury Minimal — Quiet Elegance  
**Architecture:** Modular Monolith  
**Stack:** Node.js + Express + PostgreSQL + Redis + Socket.IO + Vanilla JS + Electron

---

## حالة التنفيذ

| المرحلة | الاسم | الحالة |
|---------|------|--------|
| 0 | الأساس والبنية التحتية | مكتملة: Argon2id، قفل الحساب، RBAC، سجل التدقيق والوصول، Outbox، Idempotency-Key في قاعدة البيانات، migrations، CI، Docker، التحقق بخطوتين TOTP مع رموز احتياطية، تشفير الرقم القومي AES-256-GCM مع فهرس أعمى، RLS و`branch_id`، Redis اختياري (كاش + Socket.IO adapter)، WebSocket للأحداث، OpenAPI، سكربت نسخ احتياطي متحقق |
| 1       | ملف المريض والاستقبال  | مكتملة: تسجيل، بحث عربي (توحيد الحروف + pg_trgm)، منع التكرار، دمج الملفات، باركود/QR للـ MRN، حجز مواعيد بمنع التعارض في القاعدة، تسجيل وصول برقم دور يومي، شاشة حجز وتَسجيل حضور وإلغاء، دمج من الواجهة، طباعة بطاقة المريض |
| 2–3     | الفواتير والخزينة      | منجز في الـ API والواجهة: فاتورة، سداد (جزئي/كامل)، إلغاء، استرداد، ورديات بفصل المهام، إقفال ورديات المشرفين، دفتر حسابات append-only، مبالغ NUMERIC بدون أعداد عشرية عائمة، خصومات بنسب وحدود لكل دور مع اعتماد مشرف موقّع، وتقارير إيرادات يومية وتدفق مرضى وإشغال أسرّة. الباقي: واجهة التقارير |
| 2–10 | بقية المراحل | خدمات أولية وشاشات تجريبية غير مربوطة بالـ API |

المربوط بقاعدة البيانات: `screens/login` و `screens/reception` و `screens/cashier`، وهي بالعربية والإنجليزية (`apps/web/i18n`).

## متغيرات البيئة الجديدة

- `FIELD_ENCRYPTION_KEY`: مفتاح تشفير الحقول (32 بايت base64/hex أو نص 32+ حرفاً). مطلوب في الإنتاج.
- `REQUIRE_2FA=true`: إلزام الأدوار الحساسة بتفعيل التحقق بخطوتين قبل استخدام النظام.
- `REDIS_URL`: اختياري؛ يشغّل الكاش المشترك وSocket.IO adapter لعدة نسخ من الـ API.
- `DATABASE_SSL=false` أو `?sslmode=disable`: للاتصال بقاعدة محلية بدون TLS.

لترحيل الأرقام القومية القديمة المشفرة: `npm run db:encrypt-fields` (آمن للتكرار). النسخ الاحتياطي: `scripts/backup.sh` مع فحص `pg_restore --list` واحتفاظ 30 يوماً.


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
