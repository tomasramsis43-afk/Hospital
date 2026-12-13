# نقل النظام إلى جهاز آخر (جهاز المستشفى الجديد)

هذا الدليل يشرح كيف تنقل **الخادم المحلي + قاعدة البيانات** من الجهاز الحالي إلى جهاز آخر،
مع بقاء الواجهة على Render كما هي. بعد النقل، الجهاز الجديد هو الذي يستقبل الطلبات ويحفظ
البيانات، والجهاز القديم يمكن إيقافه.

> اقرأ الدليل كاملاً قبل التنفيذ. المدة المتوقعة: 30–60 دقيقة، وتوقف الخدمة أثناء النقل
> بقدر رفع النسخة الاحتياطية واستعادتها (عادة 5–15 دقيقة).

## 1. ما الذي ينتقل وما الذي لا ينتقل

| المكوّن | مكانه | هل ينتقل؟ |
|---|---|---|
| الشاشات (React build) | Render | لا، تبقى كما هي |
| بوابة Render (`gateway.js`) | Render | لا، تبقى كما هي |
| الـ API (`apps/server`) | جهاز المستشفى | **نعم** |
| PostgreSQL والبيانات | جهاز المستشفى | **نعم** |
| نفق Tailscale Funnel | جهاز المستشفى | **نعم** (اسم جديد أو نفس الاسم) |

Render لا يتصل بقاعدة البيانات إطلاقاً؛ لذلك لا يوجد أي إعداد لقاعدة البيانات على Render
يجب تغييره.

## 2. متطلبات الجهاز الجديد

- Windows 10/11 أو Windows Server (64-bit)، ذاكرة 8 GB أو أكثر، واتصال إنترنت ثابت.
- **Node.js 22 LTS** (أو أحدث).
- **Git** (أو نسخة كاملة من مجلد المشروع).
- **PostgreSQL 19** — نفس الإصدار الرئيسي للجهاز الحالي، لأن `pg_restore` لا يستطيع
  استعادة نسخة أحدث منه. أثناء التثبيت:
  - المنفذ: **5433** (حتى يبقى `DATABASE_URL` كما هو بدون تعديل).
  - كلمة مرور المستخدم `postgres`: نفس القيمة الموجودة في `.env` (`DB_PASSWORD`).
- **Tailscale** بنفس الحساب المستخدم حالياً.
- صلاحية مسؤول (Administrator) للتثبيت وفتح المنفذ 3000 في جدار الحماية.
- إيقاف النوم والسبات: `powercfg /change standby-timeout-ac 0` و`powercfg /change hibernate-timeout-ac 0`.

## 3. الملفات والقيم التي يجب أن تنتقل كما هي

من الجهاز القديم، انسخ ملف `C:\Hospital\.env` **كاملاً** (عبر فلاشة أو مشاركة شبكة،
وليس عبر واتساب أو البريد). هذه القيم يجب ألا تتغير:

| المتغير | لماذا |
|---|---|
| `DATABASE_URL` | اتصال الـ API بقاعدة البيانات المحلية |
| `JWT_SECRET` | بدونه تُرفض كل الجلسات القديمة |
| `FIELD_ENCRYPTION_KEY` | **بدونه لا يمكن فك تشفير الحقول الطبية المشفّرة** |
| `GATEWAY_TOKEN` | نفس التوكن الموجود على Render |
| `LOCAL_API_GUARD=true` | بدونه يصبح الـ API مفتوحاً لأي زائر عبر رابط النفق |
| `PORT=3000` | نفس المنفذ الذي يستهدفه نفق Tailscale |

إذا فقدت `FIELD_ENCRYPTION_KEY`، ستفقد القدرة على قراءة الحقول المشفّرة نهائياً. احتفظ
بنسخة منها في مكان آمن ومنفصل.

## 4. الخطوات

### أ) على الجهاز القديم: إيقاف الكتابة وأخذ نسخة نهائية

1. أوقف الخادم المحلي حتى لا تُكتب بيانات جديدة أثناء النقل:

   ```powershell
   Get-CimInstance Win32_Process |
     Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*apps/server/src/main.js*' } |
     ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
   ```

2. خذ نسخة قاعدة البيانات (نسخة مخصصة مضغوطة):

   ```powershell
   New-Item -ItemType Directory -Force C:\hospital-move | Out-Null
   $env:PGPASSWORD = '<DB_PASSWORD من .env>'
   & 'C:\Program Files\PostgreSQL\19\bin\pg_dump.exe' `
       -U postgres -h localhost -p 5433 -Fc `
       -f 'C:\hospital-move\hospital.dump' hospital
   ```

3. تحقق أن الملف سليم قبل النقل:

   ```powershell
   & 'C:\Program Files\PostgreSQL\19\bin\pg_restore.exe' --list 'C:\hospital-move\hospital.dump' |
     Select-Object -First 5
   ```

   يجب أن تظهر أسماء الجداول. انسخ `hospital.dump` و`.env` إلى الجهاز الجديد.

### ب) على الجهاز الجديد: تثبيت PostgreSQL واستعادة البيانات

1. ثبّت PostgreSQL 19 على المنفذ **5433**، ثم أنشئ قاعدة فارغة بنفس الاسم:

   ```powershell
   $env:PGPASSWORD = '<نفس كلمة مرور postgres>'
   & 'C:\Program Files\PostgreSQL\19\bin\createdb.exe' -U postgres -h localhost -p 5433 hospital
   ```

2. استعد النسخة:

   ```powershell
   & 'C:\Program Files\PostgreSQL\19\bin\pg_restore.exe' `
       -U postgres -h localhost -p 5433 --no-owner --no-privileges `
       -d hospital 'C:\hospital-move\hospital.dump'
   ```

   تجاهل تحذيرات الملكية (ownership) إن ظهرت؛ `--no-owner` يتولاها.

3. تحقق من العدد: يجب أن ترى نفس عدد الجداول (187) والمرضى كما على الجهاز القديم:

   ```powershell
   & 'C:\Program Files\PostgreSQL\19\bin\psql.exe' -U postgres -h localhost -p 5433 -d hospital `
       -c "select count(*) as tables from information_schema.tables where table_schema='public';" `
       -c "select count(*) as patients from patients;"
   ```

### ج) على الجهاز الجديد: تشغيل المشروع

1. انسخ المشروع (أو استنسخه ثم ضع `.env`):

   ```powershell
   git clone https://github.com/tomasramsis43-afk/Hospital.git C:\Hospital
   Copy-Item 'C:\hospital-move\.env' 'C:\Hospital\.env'
   ```

2. ثبّت الحزم وابنِ الواجهة:

   ```powershell
   Set-Location C:\Hospital
   cmd /c "npm install --include=dev"
   cmd /c "npm run build:web"
   ```

3. طبّق أي ترحيلات أحدث من النسخة الاحتياطية (آمنة وقابلة لإعادة التشغيل):

   ```powershell
   node scripts/init-schema.js
   ```

4. شغّل الخادم:

   ```powershell
   node apps/server/src/main.js
   ```

5. اختبر محلياً قبل لمس Render:

   ```powershell
   curl.exe http://localhost:3000/health
   # {"status":"ok","database":"connected"}
   ```

6. افتح شاشة الدخول من الشبكة المحلية وتأكد أن الدخول يعمل:
   `http://<عنوان-IP-الجهاز-الجديد>:3000/screens/login/`

   إذا لم تفتح من جهاز آخر، أضف قاعدة جدار حماية (PowerShell كمسؤول):

   ```powershell
   New-NetFirewallRule -DisplayName "Hospital API 3000" -Direction Inbound `
     -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
   ```

### د) على الجهاز الجديد: Tailscale والنفق

1. ثبّت Tailscale وسجّل الدخول بنفس الحساب.
2. اسمح بـ Funnel لهذا الجهاز ثم فعّله على المنفذ 3000:

   ```powershell
   & 'C:\Program Files\Tailscale\tailscale.exe' funnel --bg 3000
   & 'C:\Program Files\Tailscale\tailscale.exe' funnel status
   ```

3. سيظهر رابط جديد بالشكل:
   `https://<اسم-الجهاز-الجديد>.<tailnet>.ts.net`
   انسخه — ستحتاجه في الخطوة التالية.
4. اختبر الرابط مباشرة (بدون توكن يجب أن يُرفض، ومع التوكن يجب أن ينجح):

   ```powershell
   $token = (Select-String -Path C:\Hospital\.env -Pattern '^GATEWAY_TOKEN=(.+)$').Matches.Groups[1].Value
   curl.exe -o NUL -w "%{http_code}`n" https://<الاسم-الجديد>.<tailnet>.ts.net/health
   # 403
   curl.exe -H "X-Gateway-Token: $token" https://<الاسم-الجديد>.<tailnet>.ts.net/health
   # {"status":"ok","database":"connected"}
   ```

5. في لوحة Tailscale، افتح الجهاز الجديد وفعّل **Disable key expiry** حتى لا يتوقف
   النفق بعد أشهر، وفعّل خيار منع النوم في Windows إن لم تكن فعلته.

### هـ) على Render: تغيير عنوان الجهاز فقط

1. ادخل: Render Dashboard → خدمة `hospital-system-api` → **Environment**.
2. عدّل `LOCAL_ORIGIN` إلى رابط النفق الجديد `https://<الاسم-الجديد>.<tailnet>.ts.net`.
3. اترك `GATEWAY_TOKEN` كما هو (طالما نسخت `.env` كما هو).
4. اضغط **Save changes** وانتظر إعادة النشر (عادة أقل من دقيقة).
5. لا تلمس `DATABASE_URL` أو أي متغير قاعدة بيانات على Render؛ البوابة لا تقرأها.

### و) التحقق النهائي من رابط Render

```powershell
$base = 'https://hospital-system-api-c3nt.onrender.com'
curl.exe -o NUL -w "healthz %{http_code}`n" "$base/healthz"
curl.exe "$base/health"
# {"status":"ok","database":"connected"}
```

ثم افتح `https://hospital-system-api-c3nt.onrender.com/screens/login/` وسجّل الدخول.
أول فتح بعد خمول Render Free قد يستغرق نحو 50 ثانية.

### ز) إيقاف الجهاز القديم

بعد التأكد أن كل شيء يعمل من الجهاز الجديد:

```powershell
& 'C:\Program Files\Tailscale\tailscale.exe' funnel --bg off
```

ثم أوقف الخادم المحلي على القديم، وأزل الجهاز من لوحة Tailscale (أو أبقِه موقوفاً أسبوعاً
كخطة رجوع). لا تحذف قاعدة البيانات القديمة قبل أسبوع على الأقل.

## 5. خطة الرجوع السريع

إذا فشل النقل:

1. على Render: أعد `LOCAL_ORIGIN` إلى الرابط القديم.
2. على الجهاز القديم: شغّل `node apps/server/src/main.js` وتأكد أن Funnel ما زال مفعّلاً
   (`tailscale funnel status`).
3. البيانات التي كُتبت على الجهاز الجديد بعد النقل لن تكون على القديم؛ إن وُجدت، خذ منها
   `pg_dump` واستعدها على القديم قبل إعادة التوجيه.

## 6. الاحتفاظ بنفس الرابط القديم (اختياري)

تستطيع الإبقاء على `https://desktop-l2k3t0m.tail7d3952.ts.net` بدل تحديث Render:

1. في لوحة Tailscale، أعد تسمية الجهاز القديم إلى اسم آخر (أو أزل الجهاز نهائياً).
2. أعد تسمية الجهاز الجديد إلى `desktop-l2k3t0m`.
3. انتظر دقيقة، ثم `tailscale funnel --bg 3000` على الجهاز الجديد واختبر الرابط.
4. لا تحتاج لتغيير `LOCAL_ORIGIN` على Render.

هذا الخيار أقل وضوحاً أثناء التشخيص؛ الطريقة الأساسية (اسم جديد + تحديث `LOCAL_ORIGIN`)
أفضل إلا إذا كان الرابط منشوراً للمستخدمين.

## 7. أخطاء شائعة

| العرض | السبب | الحل |
|---|---|---|
| `pg_restore: error: unsupported version` | إصدار PostgreSQL الجديد أقدم من النسخة | ثبّت PostgreSQL 19 |
| `password authentication failed` | كلمة مرور `postgres` مختلفة | استخدم نفس `DB_PASSWORD` أو عدّل `.env` |
| الشاشة تفتح لكن الدخول يفشل | `JWT_SECRET` مختلف | انسخ `.env` الأصلي |
| بيانات طبية تظهر مشوّهة أو خطأ فك التشفير | `FIELD_ENCRYPTION_KEY` مختلف أو ناقص | أعد القيمة الأصلية وأعد التشغيل |
| `{"database":"mock"}` أو تحذير بدون قاعدة بيانات | `DATABASE_URL` خطأ أو PostgreSQL متوقف | صحّح الرابط وتأكد من الخدمة |
| `403` من رابط Render | `LOCAL_ORIGIN` لم يُحدَّث أو الجهاز غير متصل | حدّث المتغير وتأكد من `tailscale funnel status` |
| الرابط يفتح لكن الحفظ بطيء جداً | Render Free يستيقظ من الخمول | أول طلب يستغرق ~50 ثانية |
| النفق يعمل والـ API مفتوح بدون توكن | `LOCAL_API_GUARD` غير موجود | أضف `LOCAL_API_GUARD=true` وأعد التشغيل |

## 8. بديل: نقل الـ API فقط وإبقاء قاعدة البيانات على الجهاز القديم

ممكن، لكنه غير مستحسن لأنه يجعل الجهازين معتمدين على بعضهما:

1. على الجهاز الجديد: ضع في `.env` قيمة `DATABASE_URL` تشير إلى عنوان الجهاز القديم
   في الشبكة المحلية، مثل `postgresql://postgres:<كلمة المرور>@192.168.100.156:5433/hospital?sslmode=disable`.
2. في PostgreSQL على الجهاز القديم: اسمح بالاتصال من الشبكة المحلية
   (`listen_addresses = '*'` في `postgresql.conf`، وسطر `host ... 192.168.100.0/24 scram-sha-256`
   في `pg_hba.conf`)، ثم أعد تشغيل الخدمة.
3. افتح المنفذ 5433 في جدار الحماية للشبكة الخاصة فقط.

عيوب هذا الخيار: إذا توقف الجهاز القديم يتوقف النظام كله، وأداء الكتابة يعتمد على الشبكة
المحلية. الطريقة الأساسية في هذا الدليل (نقل كل شيء) أنظف وأسرع.
