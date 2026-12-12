# نظام إدارة المستشفى التخصصي
## Specialized Hospital Management System

**Design Identity:** macOS frosted glass  
**Architecture:** Modular Monolith  
**Stack:** Node.js + Express + PostgreSQL + Redis + Socket.IO + Vanilla JS + Electron

---

## حالة التنفيذ

| المرحلة | الاسم | الحالة |
|---------|------|--------|
| 0 | الأساس والبنية التحتية | مكتملة: Argon2id، قفل الحساب، RBAC، سجل التدقيق والوصول، Outbox، Idempotency-Key في قاعدة البيانات، migrations، CI، Docker، التحقق بخطوتين TOTP مع رموز احتياطية، تشفير الرقم القومي AES-256-GCM مع فهرس أعمى، RLS و`branch_id`، Redis اختياري (كاش + Socket.IO adapter)، WebSocket للأحداث، OpenAPI، سكربت نسخ احتياطي متحقق |
| 1       | ملف المريض والاستقبال  | مكتملة: تسجيل، بحث عربي (توحيد الحروف + pg_trgm)، منع التكرار، دمج الملفات، باركود/QR للـ MRN، حجز مواعيد بمنع التعارض في القاعدة، تسجيل وصول برقم دور يومي، شاشة حجز وتَسجيل حضور وإلغاء، دمج من الواجهة، طباعة بطاقة المريض |
| 2–3     | الفواتير والخزنة       | دورة الفاتورة: الاستقبال ينشئ ويرسل للخزنة ← الخزنة تعتمد (أو ترجع بسبب) ← تحصيل. فصل مهام (المُرسِل لا يعتمد)، سداد جزئي/كامل، إلغاء بطلب من الاستقبال تعتمده الخزنة (من غير اعتماد لا يُلغى)، استرداد، ورديات، خصومات بموافقة مشرف، دفتر append-only، مبالغ NUMERIC. شاشة صندوق وارد للخزنة ولوحة إرسال في الاستقبال |
| 3       | الملف الطبي الإلكتروني  | مكتملة أساسيات: ملاحظات سريرية بقاعدة بيانات (بلا حذف، تدقيق كامل)، تشخيصات جاهزة لـ ICD-10، الحساسية ظاهرة في كل لقاء، طلبات معمل/أشعة/إجراءات مع دورة حالة وأولويات، شاشة طبيب بقائمة انتظار والتاريخ المرضي |
| 4       | المعمل والأشعة          | مكتملة: عينة بعد السداد فقط، باركود، نتائج بإصدارات (لا حذف) مع LOINC-ready وتنبيه النتائج الحرجة، اعتماد النتائج، تقارير أشعة مسودة/نهائي/معتمد، ربط الطلب بدورة الحالة وإكماله تلقائياً، شاشتا معمل وأشعة |
| 5       | القسم الداخلي           | مكتملة: خريطة أسرّة بحالات خمس، إدخال بقفل السرير ومنع إقامتين لنفس المريض، ملاحظات تمريض بعلامات حيوية (append-only)، اعتماد خروج وتحويل السرير للتنظيف، شاشة قسم داخلي |
| 6       | الطوارئ                 | مكتملة: تذاكر بأرقام متسلسلة، فرز خمس درجات مع علامات حيوية، لوحة مرتبة بالخطورة، بدء علاج وإغلاق (خروج/دخول/انصراف) مع تدقيق كامل، شاشة طوارئ |
| 7 | العمليات و CSSD | مكتملة: جدولة بمنع تعارض الغرفة والجراح في القاعدة، فريق بأجر لكل دور من الإعدادات (لا يُرحَّل للدفتر بعد)، قائمة تحقق من ثلاث مراحل تحكم البدء والإنهاء، دورات تعقيم append-only ومنع استخدام طقم غير صالح أو مستخدم، شاشة عمليات |
| 8–10 | المخازن والعقود والجودة | مكتملة أساسيات ومربوطة بقاعدة البيانات: مخازن وحركات وتنبيه نقص/صلاحية وبنك دم، عقود وتأمين بثلاثة أطراف (شركة/مستشفى/مريض) ومطالبات بحالاتها، مؤشرات جودة وحوادث، تقارير ولوحة قيادة |
| + | الصيدلية والمحاسبة والموارد البشرية | صيدلية: بيع بنظام FEFO، تشغيلات وصلاحيات، موردون ومشتريات وجرد، فئات الجداول، تقرير ضريبي، إلغاء يعكس المخزون والقيد. محاسبة: دليل حسابات، قيود يومية متوازنة، ميزان مراجعة، قائمة دخل، كشف حساب، وربط البيع بالقيود. موارد بشرية: إدارة الموظفين وقوالب الأدوار |

المربوط بقاعدة البيانات: `screens/login` و `screens/reception` و `screens/cashier` و `screens/doctor` و `screens/lab` و `screens/radiology` و `screens/ward` و `screens/er` و `screens/or` و `screens/reports` و `screens/inventory` و `screens/pharmacy` و `screens/accounting` و `screens/contracts` و `screens/quality` و `screens/settings`، وهي بالعربية والإنجليزية (`apps/web/i18n`).

## الاختبارات

`npm test` يحتاج قاعدة PostgreSQL فارغة ومرحّلة (`DATABASE_URL` + `npm run db:migrate`). الاختبارات تغطي الأمان والمرحلتين 0–7 والصيدلية والمحاسبة (`pharmacy-accounting.test.js`).

## متغيرات البيئة الجديدة

- `FIELD_ENCRYPTION_KEY`: مفتاح تشفير الحقول (32 بايت base64/hex أو نص 32+ حرفاً). مطلوب في الإنتاج.
- `REQUIRE_2FA=true`: إلزام الأدوار الحساسة بتفعيل التحقق بخطوتين قبل استخدام النظام.
- `REDIS_URL`: اختياري؛ يشغّل الكاش المشترك وSocket.IO adapter لعدة نسخ من الـ API.
- `DATABASE_SSL=false` أو `?sslmode=disable`: للاتصال بقاعدة محلية بدون TLS.
- `OWNER_USERNAME` و `OWNER_PASSWORD` (12 حرفاً على الأقل): حساب مالك النظام. يدخل من `/screens/owner/` ويحدد الأقسام المتعاقد عليها؛ القسم الموقوف يختفي من القوائم ويرفض الخادم طلباته. الحساب ليس من مستخدمي المستشفى ولا يُدار من داخل النظام، ومن غيره لا تُفتح الصفحة.

لترحيل الأرقام القومية القديمة المشفرة: `npm run db:encrypt-fields` (آمن للتكرار). النسخ الاحتياطي: `scripts/backup.sh` مع فحص `pg_restore --list` واحتفاظ 30 يوماً.


## التشغيل على Render

الإعدادات في `render.yaml`. عيّن الأسرار من لوحة Render فقط: `DATABASE_URL` و `JWT_SECRET` (32 حرفاً على الأقل) و `ADMIN_PASSWORD` (لإنشاء أول مدير عند خلو قاعدة البيانات) و `FIELD_ENCRYPTION_KEY`. لا توجد كلمات مرور إنتاج افتراضية، ولا يتم تشغيل بيانات العرض التجريبية تلقائياً.
مسار فحص الصحة `/health`، وفحص القاعدة `/health/ready`.

لإنشاء بيانات عرض محلية فقط، شغّل بعد الترحيلات: `ENABLE_DEMO_SEED=true node scripts/seed-demo.js` (في PowerShell: `$env:ENABLE_DEMO_SEED='true'; node scripts/seed-demo.js`). هذا السكربت يرفض العمل في بيئة production.


## الألوان الرسمية

- Accent `#0A63D1` (نص داكن `#4DA3FF`)
- خلفية فاتحة `#F5F5F7`، نص `#1D1D1F`، ثانوي `#55555A`
- نجاح `#1B6B34`، تحذير `#8A4B00`، خطر `#A4161A`
- الكروت زجاج شفاف فوق خلفية زرقاء هادئة، والقيم الكاملة في `apps/web/assets/css/tokens.css`

---


## استكشاف فشل النشر على Render

1. **Environment** يجب أن يحتوي على:
   - `DATABASE_URL` — رابط Neon (يفضّل مع `?sslmode=require`)
   - `JWT_SECRET` — 32 حرفاً على الأقل (وليس القيمة الافتراضية)
   - `ADMIN_PASSWORD` — سر قوي لأول مدير، ولا تستخدم كلمة مرور افتراضية
   - `FIELD_ENCRYPTION_KEY` — مُستحسن للإنتاج
2. **Build** = `npm install` فقط (بدون DB).
3. **Start** = `node scripts/init-schema.js && npm start` (أي فشل في الترحيل يوقف بدء التطبيق؛ لا يتم تشغيل seed تجريبي).
4. Free tier: أول طلب بعد الخمول قد يستغرق دقيقة؛ افحص `/health`.
5. لو فشل الترحيل: اقرأ سطر `001x_....sql: ...` في الـ logs وأعد الـ deploy بعد الإصلاح.


## تشغيل سريع (شغّال فعلياً وليس عرض)

```bash
# 1) انسخ البيئة
cp .env.example .env
# عدّل DATABASE_URL إلى Neon أو استخدم Docker:

# 2) Docker (موصى به محلياً)
docker compose up --build
# ضع الأسرار المحلية الفريدة في ملف .env أولاً
# بيانات demo تُنشأ محلياً فقط عبر ENABLE_DEMO_SEED=true داخل docker-compose

# 3) بدون Docker (مع Postgres جاهز)
npm install
export DATABASE_URL="postgresql://..."
export JWT_SECRET="your-32-char-minimum-secret-here!!"
export ADMIN_PASSWORD="ضع-كلمة-مرور-محلية-قوية-هنا"
npm run db:migrate
# عند الحاجة لبيانات العرض المحلية فقط:
# PowerShell: $env:ENABLE_DEMO_SEED='true'; node scripts/seed-demo.js
# Bash: ENABLE_DEMO_SEED=true node scripts/seed-demo.js
npm start
# في نافذة ثانية والسيرفر شغال، لملء النظام بحركة واقعية (أطباء، جداول، مرضى، زيارات، فواتير، روشتات، طوارئ، تنويم):
# Bash: ENABLE_DEMO_SEED=true npm run db:seed:activity
```

حسابات العرض التي ينشئها `db:seed:activity` (كلمة المرور `Demo#Hospital2026` أو قيمة `DEMO_PASSWORD`):
`reception1` استقبال، `cashier1` خزنة، `nurse1` تمريض، `lab1` معمل، و`dr1`…`dr5` أطباء.

**مهم:** فتح ملفات HTML مباشرة من القرص (`file://`) لن يعمل. يجب تشغيل السيرفر.
بدون `DATABASE_URL` كل الشاشات ستفشل في الحفظ (وضع عرض فقط).


## نشر كامل على Render (Blueprint)

1. ادخل [https://dashboard.render.com](https://dashboard.render.com)
2. **New** → **Blueprint**
3. اربط مستودع `tomasramsis43-afk/Hospital` واختر فرع `main`
4. Render هيقرأ `render.yaml` وينشئ:
   - قاعدة **PostgreSQL** مجانية `hospital-db`
   - خدمة ويب `hospital-system-api`
   - يملأ `DATABASE_URL` و`JWT_SECRET` تلقائياً
5. بعد **Live** افتح:
   - `https://hospital-system-api.onrender.com/health` → يجب `database: connected`
   - `https://hospital-system-api.onrender.com/screens/login/`
6. أنشئ حسابات الموظفين من داخل النظام بأدوار وصلاحيات منفصلة. لا تستخدم حسابات تجريبية أو كلمات مرور منشورة في بيئة الإنتاج.

> خطة Free تنام بعد خمول؛ أول طلب قد يأخذ دقيقة.

