# تشغيل المشروع من Render مع بقاء قاعدة البيانات على جهاز المستشفى

هذا الدليل يشرح الوضع الذي طلبته: تفتح النظام من رابط Render، لكن **قاعدة البيانات والملفات والبيانات
الطبية كلها لا تخرج من جهاز المستشفى**. Render يعرض الواجهات فقط ويمرر طلبات الـ API إلى الجهاز عبر
Cloudflare Tunnel، ثم يرجع الرد إلى المتصفح.

```
المتصفح
   │  https://hospital-system-api-c3nt.onrender.com
   ▼
Render Gateway  (apps/server/src/gateway.js)
   │  لا يوجد DATABASE_URL — لا يخزّن أي بيانات
   │  HTTPS + X-Gateway-Token
   ▼
Cloudflare Tunnel  (hospital.example.com)
   ▼
جهاز المستشفى  http://127.0.0.1:3000  (apps/server/src/main.js)
   ▼
PostgreSQL المحلي  localhost:5433  ← البيانات هنا فقط
```

## لماذا لا نضع `DATABASE_URL` على Render؟

Render لا يستطيع الوصول إلى PostgreSQL داخل شبكة المستشفى مباشرة. فتح منفذ 5433 للإنترنت أخطر بكثير
من فتح الـ API: أي خطأ في إعداد Postgres أو كلمة مروره يعرّض قاعدة البيانات كلها. لذلك:

- Render يشغّل **بوابة بلا قاعدة بيانات** (`gateway.js`).
- جهاز المستشفى يشغّل الخادم الحقيقي وقاعدة البيانات كما هو الآن.
- البوابة تمرر فقط `/api` و`/socket.io` و`/health`، وتخدم شاشات الواجهة من ملفات البناء.

## 1. تجهيز الجهاز المحلي

1. تأكد أن الخادم يعمل:

   ```powershell
   curl.exe http://localhost:3000/health
   # {"status":"ok","database":"connected"}
   ```

2. أضف إلى `C:\Hospital\.env`:

   ```env
   # نفس القيمة ستوضع على Render
   GATEWAY_TOKEN=<64 حرفاً عشوائياً>
   # اختياري: أسماء إضافية يُسمح لها بنداء الـ API مباشرة من الشبكة المحلية
   # GATEWAY_ALLOWED_HOSTS=hospital.local
   ```

   توليد القيمة:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

3. أعد تشغيل الخادم المحلي ليقرأ المتغيرات. بمجرد وجود `GATEWAY_TOKEN`:

   - طلبات الشبكة المحلية (`192.168.x.x` أو `localhost`) تعمل كالمعتاد.
   - طلبات `/api` القادمة من اسم نطاق عام **بدون** ترويسة `X-Gateway-Token` تُرفض بـ 403.
   - البوابة على Render تضيف الترويسة لكل طلب تمرره.

   > هذا الحاجز مهم: لو عرف أحد رابط Tunnel وعده مباشرة، لن يستطيع استخدام الـ API.

## 2. إنشاء Cloudflare Tunnel ثابت

يحتاج Tunnel إلى **دومين تملكه ومربوط على Cloudflare** (نطاق Nameservers على Cloudflare).
لو لم يكن عندك دومين، استخدم Tailscale Funnel بدلاً منه — الرابط الثابت سيكون
`https://<machine>.<tailnet>.ts.net` بدون شراء دومين، وباقي الخطوات كما هي.

> الوضع الحالي: حساب Cloudflare غير مسجل الدخول في المتصفح. سجّل الدخول وأنشئ/أضف الدومين أولاً.

### التثبيت

```powershell
winget install --id Cloudflare.cloudflared -e --accept-package-agreements --accept-source-agreements
```

### تسجيل الدخول وإنشاء النفق

```powershell
cloudflared tunnel login
cloudflared tunnel create hospital
cloudflared tunnel route dns hospital hospital.example.com
```

`tunnel create` يطبع UUID ويحفظ ملف الاعتماد في
`C:\Users\<user>\.cloudflared\<UUID>.json`.

### ملف الإعداد

أنشئ `C:\Users\<user>\.cloudflared\config.yml`:

```yaml
tunnel: <UUID>
credentials-file: C:\Users\<user>\.cloudflared\<UUID>.json
ingress:
  - hostname: hospital.example.com
    service: http://127.0.0.1:3000
  - service: http_status:404
```

مهم: لا تستخدم `httpHostHeader`؛ Cloudflare يمرر `Host` الأصلي، وهذا ما يميز بوابة Render عن
الوصول المحلي في حاجز `gatewayGuard`.

### التشغيل الدائم على Windows

الطريقة الموصى بها: مهمة في Task Scheduler تعمل عند بدء التشغيل:

```powershell
$action  = New-ScheduledTaskAction -Execute 'C:\Program Files\cloudflared\cloudflared.exe' -Argument 'tunnel run hospital'
$trigger = New-ScheduledTaskTrigger -AtStartup
Register-ScheduledTask -TaskName 'Hospital Cloudflare Tunnel' -Action $action -Trigger $trigger -RunLevel Highest
```

أو كخدمة Windows (تتطلب صلاحيات مدير)، بعد نسخ `config.yml` إلى
`C:\Windows\System32\config\systemprofile\.cloudflared\`:

```powershell
cloudflared service install
```

### اختبار النفق قبل لمس Render

```powershell
curl.exe https://hospital.example.com/health
# 403 بدون ترويسة (المطلوب)
curl.exe https://hospital.example.com/health -H "X-Gateway-Token: <القيمة>"
# {"status":"ok","database":"connected"}
```

## 3. إعداد Render

في Render Dashboard → خدمة `hospital-system-api`:

| الإعداد | القيمة |
|---|---|
| Build Command | `npm install --include=dev && npm run build:web` (كما هو) |
| Start Command | `npm run start:gateway` |
| Health Check Path | `/healthz` |
| `LOCAL_ORIGIN` | `https://hospital.example.com` (بدون `/` في النهاية) |
| `GATEWAY_TOKEN` | نفس القيمة الموجودة في `.env` المحلي |
| `NODE_ENV` | `production` |
| `NODE_VERSION` | `22` |

- لا تحتاج `DATABASE_URL` أو `MIGRATION_DATABASE_URL` بعد الآن. اتركهما مؤقتاً للرجوع السريع،
  ثم احذفهما بعد التأكد.
- `hospital-system-redis` لم يعد مستخدماً في هذا الوضع (البوابة لا تتصل به).
- Render Free ينام بعد فترة خمول ويستغرق ~50 ثانية للاستيقاظ. هذا مستقل عن الجهاز المحلي.
- لا تفعّل `Auto-Deploy` على `main` إلا وأنت متأكد: أي دفع جديد سيُنشر مباشرة.

### مزامنة `render.yaml`

بعد نجاح التجربة، حدّث `render.yaml` ليطابق الإعدادات أعلاه. لا تدفع هذا التغيير قبل ضبط
`LOCAL_ORIGIN` و`GATEWAY_TOKEN` في لوحة Render، وإلا سيعمل النشر الجديد بلا هدف.

## 4. التحقق النهائي

1. افتح `https://hospital-system-api-c3nt.onrender.com/screens/login/` — يجب أن تظهر شاشة الدخول
   (تُخدم من Render حتى لو كان الجهاز نائماً).
2. سجّل الدخول بحساب محلي. إذا نجح الدخول فالـ API وصل إلى الجهاز.
3. افتح شاشة الاستقبال وسجّل مريضاً تجريبياً.
4. على الجهاز:

   ```powershell
   # يزيد العدد بعد الحفظ من Render
   psql "postgresql://postgres:<password>@localhost:5433/hospital" -c "select count(*) from patients;"
   ```

5. اترك الشاشة مفتوحة وتأكد أن التحديثات الحية تعمل (SSE يمر عبر البوابة).
6. أوقف خادم الجهاز مؤقتاً: يجب أن تظهر رسالة "جهاز المستشفى غير متصل" وليس خطأ غامض.

## 5. الأمان

- `GATEWAY_TOKEN` سرّ: لا تضعه في GitHub، ولا في رسالة، ولا في لقطة شاشة.
- الحاجز يمنع استخدام الـ API عبر رابط Tunnel مباشرة. لكن **الشاشات نفسها عامة** (ملفات HTML/CSS)،
  ولا تحتوي بيانات. لا تضع بيانات في صفحات ثابتة.
- فعّل 2FA على حساب Cloudflare وحساب Render، واستخدم كلمة مرور قوية.
- بيانات المرضى تمر عبر Cloudflare وRender (TLS) لكنها لا تُخزَّن عندهما. راجع المتطلبات
  القانونية/التعاقدية قبل استخدام بيانات مرضى حقيقيين على هذا المسار.
- إذا تسرّب الرابط أو شككت في `GATEWAY_TOKEN`، بدّله في `.env` وعلى Render وأعد تشغيل الجهاز.
- خذ نسخاً احتياطية دورية لقاعدة البيانات المحلية (انظر `docs/BACKUP.md`).

## 6. الرجوع إلى وضع Render + Neon

1. Render → Settings → Start Command: `node scripts/init-schema.js && npm start`.
2. Health Check Path: `/health`.
3. تأكد أن `DATABASE_URL` (Neon) موجود، ثم أعد النشر.
4. أوقف النفق المحلي إن أردت.

## 7. أعطال شائعة

| العرض | السبب المحتمل | الحل |
|---|---|---|
| `LOCAL_SERVER_OFFLINE` من Render | الجهاز نائم/الخادم متوقف/النفق متوقف | شغّل الخادم و`cloudflared tunnel run hospital` |
| 403 من رابط النفق مباشرة | الحماية تعمل | استخدم رابط Render، أو أرسل `X-Gateway-Token` |
| 502/504 عند الدخول | النفق يصل لكن الخادم بطيء | راجع سجل الجهاز و`/health` محلياً |
| الشاشة تعمل لكن كل الطلبات تفشل | `LOCAL_ORIGIN` خطأ أو دومين غير مربوط | صحح المتغير وأعد نشر Render |
| تسجيل الدخول يعمل محلياً فقط | نوع الطلب يمر OK لكن cookies/جلسات؟ | النظام يستخدم Bearer token، لا cookies؛ راجع سجل الشبكة في المتصفح |

---

الملفات ذات الصلة:

- `apps/server/src/gateway.js` — بوابة Render (بلا قاعدة بيانات).
- `apps/server/src/middleware/gatewayGuard.js` — حاجز الجهاز المحلي.
- `apps/server/src/realtime/gateway.js` — نفس الحاجز لـ Socket.IO.
- `apps/server/src/app.js` — تركيب الحاجز على `/api`.
