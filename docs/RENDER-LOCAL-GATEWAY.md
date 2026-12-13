# تشغيل النظام من Render مع بقاء قاعدة البيانات على جهاز المستشفى

النتيجة: تفتح النظام من رابط Render، لكن **قاعدة البيانات والـ API والبيانات الطبية تظل على جهاز
المستشفى**. Render يعرض الشاشات فقط ويمرر طلبات الـ API إلى الجهاز عبر نفق HTTPS خاص (Tailscale Funnel).

```
المتصفح
   │  https://hospital-system-api-c3nt.onrender.com
   ▼
Render Gateway  (apps/server/src/gateway.js)
   │  لا يوجد DATABASE_URL — لا يخزّن أي بيانات
   │  HTTPS + X-Gateway-Token
   ▼
Tailscale Funnel  (https://desktop-l2k3t0m.tail7d3952.ts.net)
   ▼
جهاز المستشفى  http://127.0.0.1:3000  (apps/server/src/main.js)
   ▼
PostgreSQL المحلي  localhost:5433  ← البيانات هنا فقط
```

## لماذا لا نضع `DATABASE_URL` على Render؟

Render لا يستطيع الوصول إلى PostgreSQL داخل شبكة المستشفى مباشرة. فتح منفذ 5433 للإنترنت أخطر
بكثير من فتح الـ API. لذلك:

- Render يشغّل **بوابة بلا قاعدة بيانات** (`gateway.js`).
- جهاز المستشفى يشغّل الخادم الحقيقي وقاعدة البيانات كما هو الآن.
- البوابة تمرر فقط `/api` و`/socket.io` و`/health`، وتخدم شاشات الواجهة من ملفات البناء.

## 1. إعداد الجهاز المحلي

1. تأكد أن الخادم يعمل:

   ```powershell
   curl.exe http://localhost:3000/health
   # {"status":"ok","database":"connected"}
   ```

2. في `C:\Hospital\.env`:

   ```env
   # نفس القيمة موجودة على Render
   GATEWAY_TOKEN=<32 حرفاً عشوائياً على الأقل>، أو القيمة التي يولّدها زر Generate في Render
   # يُفعّل الحاجز على هذا الجهاز فقط
   LOCAL_API_GUARD=true
   # اختياري: أسماء إضافية يُسمح لها بنداء الـ API مباشرة
   # GATEWAY_ALLOWED_HOSTS=hospital.local
   ```

   توليد التوكن:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

3. أعد تشغيل الخادم المحلي. بعد التشغيل:

   - طلبات الشبكة المحلية (`192.168.x.x` أو `localhost`) تعمل كالمعتاد.
   - طلبات `/api` و`/health` القادمة من اسم نطاق عام **بدون** `X-Gateway-Token` تُرفض 403.
   - البوابة على Render تضيف الترويسة لكل طلب تمرره.

   > `LOCAL_API_GUARD` منفصل عن `GATEWAY_TOKEN` عمداً: لو أعدت Render إلى الوضع القديم (الخادم
   > الكامل مع Neon) بينما `GATEWAY_TOKEN` ما زال موجوداً، لن يتفعّل الحاجز هناك.

## 2. Tailscale Funnel (النفق الحالي)

Tailscale مثبت على الجهاز، والحساب `tomasramsis43-afk.github`، والجهاز:

```
desktop-l2k3t0m.tail7d3952.ts.net
```

تشغيل النفق (يحتاج أن يكون Funnel مفعلاً من لوحة Tailscale مرة واحدة):

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' funnel --bg 3000
```

للتأكد:

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' funnel status
```

يجب أن يظهر:

```
https://desktop-l2k3t0m.tail7d3952.ts.net/
|-- proxy http://127.0.0.1:3000
```

- `--bg` يجعل النفق يعمل في الخلفية بعد إغلاق الطرفية.
- خدمة Tailscale تعمل تلقائياً مع Windows. إن كان الجهاز يعيد التشغيل كثيراً، تأكد من أن خدمة
  `Tailscale` تبدأ تلقائياً ومن أن Funnel ما زال مفعلاً.
- لا حاجة لفتح منفذ في الراوتر ولا لتغيير DNS الدومين.

### اختبار النفق قبل لمس Render

```powershell
$url = 'https://desktop-l2k3t0m.tail7d3952.ts.net'
$token = (Select-String -Path C:\Hospital\.env -Pattern '^GATEWAY_TOKEN=(.+)$').Matches.Groups[1].Value

# بدون توكن: 403 (الحماية تعمل)
curl.exe "$url/api/auth/me"
# بالتوكن: 401 (وصل للـ API فعلاً، لكنه غير مسجل دخول)
curl.exe "$url/api/auth/me" -H "X-Gateway-Token: $token"
# الشاشات عامة: 200
curl.exe "$url/screens/login/"
```

## 3. إعداد Render

في Render Dashboard → خدمة `hospital-system-api`:

| الإعداد | القيمة |
|---|---|
| Build Command | `npm install --include=dev && npm run build:web` (كما هو) |
| Start Command | `npm run start:mode` |
| Health Check Path | `/healthz` |
| `DATA_MODE` | `local` |
| `LOCAL_ORIGIN` | `https://desktop-l2k3t0m.tail7d3952.ts.net` (بدون `/` في النهاية) |
| `GATEWAY_TOKEN` | نفس القيمة الموجودة في `.env` المحلي |
| `NODE_ENV` | `production` |
| `NODE_VERSION` | `22` |

- `DATA_MODE` هو المفتاح: `local` يشغّل البوابة بلا قاعدة بيانات، و`cloud` يشغّل الـ API على
  نيون. نفس أمر التشغيل ونفس مسار الصحة في الوضعين، فلا حاجة لتعديل Start Command.
- `DATABASE_URL` و`MIGRATION_DATABASE_URL` يبقيان مضبوطين على نيون للتبديل السريع إلى `cloud`؛
  البوابة لا تقرأهما.
- `hospital-system-redis` لم يعد مستخدماً (البوابة لا تتصل به).
- Render Free ينام بعد فترة خمول ويستغرق ~50 ثانية للاستيقاظ. هذا مستقل عن الجهاز المحلي.
- يمكن ترك `Auto-Deploy` مفعلاً؛ كل دفع إلى `main` سيعيد نشر الخدمة.

### مزامنة `render.yaml`

`render.yaml` في المستودع يطابق هذا الإعداد. أي Blueprint sync يعيد `startCommand` و
`healthCheckPath`، لكنه لا يكتب فوق القيم التي عليها `sync: false` (مثل `DATA_MODE` و
`LOCAL_ORIGIN` و`GATEWAY_TOKEN`).

## 4. التحقق النهائي

1. افتح `https://hospital-system-api-c3nt.onrender.com/screens/login/` — تظهر شاشة الدخول حتى لو
   كان الجهاز نائماً (الملفات تُخدم من Render).
2. سجّل الدخول بحساب محلي. إذا نجح الدخول فالـ API وصل إلى الجهاز.
3. سجّل مريضاً تجريبياً من شاشة الاستقبال.
4. على الجهاز:

   ```powershell
   psql "postgresql://postgres:<password>@localhost:5433/hospital" -c "select count(*) from patients;"
   ```

   يجب أن يزيد العدد بعد الحفظ من Render.
5. اترك شاشة مفتوحة وتأكد أن التحديثات الحية تعمل (SSE يمر عبر البوابة).
6. أوقف خادم الجهاز مؤقتاً: تظهر رسالة "جهاز المستشفى غير متصل" وليس خطأ غامض.

## 5. التبديل بين نيون والجهاز

الوضعان يستخدمان قاعدتي بيانات مختلفتين ولا ينسخان البيانات بينهما. القاعدة الوحيدة:
**كاتب واحد في أي لحظة**.

### من الجهاز إلى نيون (`cloud`)

1. خذ نسخة من قاعدة الجهاز (انظر `docs/BACKUP.md`) — لن تُنقل تلقائياً إلى نيون.
2. Render → Environment → `DATA_MODE = cloud` → Save (يعيد النشر تلقائياً).
3. تأكد أن `DATABASE_URL` و`MIGRATION_DATABASE_URL` يشيران إلى نيون.
4. تحقق:

   ```powershell
   curl.exe https://hospital-system-api-c3nt.onrender.com/healthz
   curl.exe https://hospital-system-api-c3nt.onrender.com/health
   # {"status":"ok","database":"connected"}
   ```

5. عند الحاجة، أوقف نفق الجهاز حتى لا يبقى منفذًا احتياطيًا مفتوحًا:
   `tailscale funnel --bg off`.

### من نيون إلى الجهاز (`local`)

1. خذ نسخة من نيون إن كانت هناك بيانات جديدة يجب نقلها.
2. شغّل الخادم المحلي على الجهاز المستهدف وتأكد من `curl.exe http://localhost:3000/health`.
3. فعّل النفق: `tailscale funnel --bg 3000`، وحدّث `LOCAL_ORIGIN` إن تغيّر اسم الجهاز.
4. Render → Environment → `DATA_MODE = local` → Save.
5. تحقق من تسجيل الدخول ومن أن الحفظ يصل إلى قاعدة الجهاز.

> تبديل `DATA_MODE` وحده لا ينقل البيانات. إن كتبت في نيون ثم رجعت إلى الجهاز، ستحتاج إلى
> استعادة نسخة نيون على قاعدة الجهاز (أو العكس) قبل التبديل، وإلا ستفقد ما كُتب في الوضع الآخر.

## 6. الأمان

- `GATEWAY_TOKEN` سرّ: لا تضعه في GitHub ولا في رسالة ولا في لقطة شاشة.
- الحاجز يمنع استخدام الـ API عبر رابط النفق مباشرة. لكن **الشاشات نفسها عامة** (HTML/CSS)،
  ولا تحتوي بيانات. لا تضع بيانات في صفحات ثابتة.
- الحاجز لا يثق بـ `Host` وحده: أي طلب يصل عبر النفق يحمل ترويسات تمرير من Tailscale، ويُرفض
  بدون التوكن حتى لو أرسل المهاجم `Host: 192.168.x.x` لينتحل الشبكة المحلية.
- فعّل 2FA على حساب Render وحساب Tailscale.
- بيانات المرضى تمر عبر Tailscale وRender (TLS) لكنها لا تُخزَّن عندهما. راجع المتطلبات
  القانونية/التعاقدية قبل استخدام بيانات مرضى حقيقيين على هذا المسار.
- إذا تسرّب التوكن أو شككت فيه، بدّله في `.env` وعلى Render وأعد تشغيل الجهاز.
- خذ نسخاً احتياطية دورية لقاعدة البيانات المحلية (انظر `docs/BACKUP.md`).

## 7. الرجوع السريع إلى نيون

1. Render → Environment → `DATA_MODE = cloud` → Save.
2. تأكد أن `DATABASE_URL` (نيون) موجود.
3. لا تحتاج لتعديل Start Command أو Health Check؛ `/healthz` يعمل في الوضعين.
4. أوقف نفق الجهاز إن لم تعد تحتاجه:

   ```powershell
   & 'C:\Program Files\Tailscale\tailscale.exe' funnel --bg off
   ```

## 8. أعطال شائعة

| العرض | السبب المحتمل | الحل |
|---|---|---|
| `LOCAL_SERVER_OFFLINE` من Render | الجهاز نائم/الخادم متوقف/النفق متوقف | شغّل الخادم و`tailscale funnel --bg 3000` |
| 403 من رابط النفق مباشرة | الحماية تعمل | استخدم رابط Render، أو أرسل `X-Gateway-Token` |
| 502/504 عند الدخول | النفق يصل لكن الخادم بطيء | راجع سجل الجهاز و`/health` محلياً |
| الشاشة تعمل لكن كل الطلبات تفشل | `LOCAL_ORIGIN` خطأ | صحح المتغير وأعد نشر Render |
| فشل النشر `LOCAL_ORIGIN is required` | المتغير غير مضبوط على Render | أضفه ثم أعد النشر |
| Funnel يعمل ثم يتوقف | Tailscale/Funnel غير مفعّل بعد إعادة التشغيل | `tailscale funnel status` وأعد التشغيل |

---

الملفات ذات الصلة:

- `apps/server/src/gateway.js` — بوابة Render (بلا قاعدة بيانات).
- `apps/server/src/middleware/gatewayGuard.js` — حاجز الجهاز المحلي.
- `apps/server/src/realtime/gateway.js` — نفس الحاجز لـ Socket.IO.
- `apps/server/src/app.js` — تركيب الحاجز على `/api` و`/health`.
- `render.yaml` — إعداد البوابة لـ Render.
