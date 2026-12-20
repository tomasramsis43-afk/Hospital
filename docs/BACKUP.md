# النسخ الاحتياطي التلقائي إلى Google Drive

كل 5 ساعات تقريباً (00:23 و05:23 و10:23 و15:23 و20:23 بتوقيت UTC) يعمل GitHub Actions
(`.github/workflows/db-backup.yml` ← `scripts/backup-to-drive.sh`):

1. نسخة كاملة من قاعدة بيانات الإنتاج (`pg_dump`) بحساب `hospital_backup` (قراءة فقط).
2. **اختبار استرجاع فعلي**: تُسترجع النسخة في قاعدة فارغة، ويُقارن عدد الصفوف في كل جدول بالقاعدة
   الأصلية في نفس اللحظة. أي اختلاف = فشل، ولا يُرفع شيء.
3. تشفير AES-256 بكلمة سر أنت فقط تعرفها.
4. رفع الملف إلى Google Drive، مجلد `Hospital-Backups`، وحذف النسخ الأقدم من 14 يوماً.
5. رسالة على بريدك: نجحت (الحجم، عدد الجداول والمرضى في النسخة المسترجعة) أو فشلت (في أي خطوة).

المستودع عام، لذلك سجل التشغيل في GitHub لا يعرض أي بيانات أو أرقام، فقط اسم الخطوة. التفاصيل في البريد.

## الإعداد (مرة واحدة)

تُضاف ست قيم سرية في GitHub: **Settings ← Secrets and variables ← Actions ← New repository secret**.

### 1. `BACKUP_DATABASE_URL` — اتصال قاعدة البيانات

في Neon: مشروع **Hospital2** ← **Connect** ← Role: `hospital_backup`، Database: `neondb`،
**أطفئ Connection pooling** ← انسخ الرابط كاملاً.

### 2. `BACKUP_PASSPHRASE` — كلمة سر التشفير

اختر جملة طويلة (20 حرفاً أو أكثر) واحفظها في مكان آمن خارج الكمبيوتر أيضاً (مدير كلمات مرور أو ورقة في مكان آمن).
**بدونها لا يمكن فتح أي نسخة، ولا يستطيع أحد استرجاعها لك.** GitHub لا يعرضها مرة أخرى بعد الحفظ.

### 3. `GDRIVE_TOKEN` — الإذن بالرفع على Drive

على جهازك:

1. نزّل rclone من https://rclone.org/downloads/ وفك الضغط.
2. افتح نافذة الأوامر داخل المجلد (في Windows: اكتب `cmd` في شريط العنوان واضغط Enter) ونفّذ:
   ```
   rclone authorize "drive" "eyJzY29wZSI6ImRyaXZlLmZpbGUifQ"
   ```
3. سيفتح المتصفح: اختر حساب Google الذي تريد حفظ النسخ فيه ← **Allow**.
4. ارجع للنافذة: ستجد سطراً يبدأ بـ `{"access_token":` بين `Paste the following` و`End paste`.
   انسخ السطر كاملاً من `{` إلى `}` وضعه كقيمة `GDRIVE_TOKEN`.

هذا الإذن (`drive.file`) يسمح فقط بالملفات التي ينشئها النسخ الاحتياطي نفسه؛ لا يرى باقي ملفات Drive.

### 4–6. البريد

- `MAIL_USERNAME`: عنوان Gmail الذي سيُرسل منه.
- `MAIL_APP_PASSWORD`: من https://myaccount.google.com/apppasswords (يجب تفعيل التحقق بخطوتين في حساب Google أولاً)،
  أنشئ كلمة مرور تطبيق باسم `Hospital Backup` وانسخ الـ 16 حرفاً.
- `MAIL_TO`: البريد الذي تصله التقارير.

إذا لم تُضف قيم البريد يعمل النسخ عادياً بدون رسائل (و GitHub نفسه يرسل تنبيهاً عند الفشل).

### التشغيل الأول

GitHub ← **Actions** ← **Database backup** ← **Run workflow**. خلال دقائق يظهر الملف في Drive وتصلك الرسالة.

## أين تُحفظ النسخ

- **GitHub Actions (دائماً):** كل تشغيل ناجح يحفظ الملف المشفّر كـ Artifact باسم `hospital-backup-<رقم التشغيل>`
  لمدة 90 يوماً: Actions ← Database backup ← افتح التشغيل ← **Artifacts** ← تنزيل (ملف zip بداخله `.dump.gpg`
  وبصمته `.sha256`). لا يحتاج هذا أي إذن إضافي.
- **Google Drive (اختياري):** عند ضبط `GDRIVE_TOKEN` يُرفع الملف أيضاً إلى مجلد `Hospital-Backups`. إذا كانت القيمة
  فارغة يتخطى النسخ Drive ويكمل عادياً؛ وإذا رفض Google الإذن يفشل التشغيل في خطوة `drive check` قبل النسخ.
- **تنبيه:** إذا كان المستودع عاماً فأي مستخدم مسجّل في GitHub يستطيع تنزيل الـ Artifact. الملف مشفّر AES-256 ولا يُفتح
  بدون `BACKUP_PASSPHRASE`، لكن الأفضل أن يكون المستودع خاصاً، أو أن تكون كلمة السر طويلة جداً وغير مستخدمة في أي مكان آخر.

## الاسترجاع

1. نزّل الملف `hospital-<الوقت>.dump.gpg` من Artifacts التشغيل في GitHub (وفك ضغط الـ zip) أو من Drive.
2. فك التشفير (يطلب كلمة السر): `gpg --decrypt hospital-....dump.gpg > hospital.dump`
3. الاسترجاع في قاعدة **فارغة** (فرع جديد في Neon مثلاً، وليس قاعدة الإنتاج مباشرة):
   `pg_restore --no-owner --no-privileges -d "<رابط القاعدة الفارغة>" hospital.dump`
4. بعد التأكد من البيانات، وجّه التطبيق إليها أو انقل ما تحتاجه.

يلزم `pg_restore` إصدار 18 أو أحدث (نفس إصدار Neon).

## ملاحظات

- **فشل في خطوة `drive check`** (أو رسالة rclone `empty token found`): قيمة `GDRIVE_TOKEN` فارغة، أو انتهى الإذن أو سُحب.
  أعد الخطوة 3 أعلاه واحفظ السطر الجديد مكان القيمة القديمة، ثم شغّل **Run workflow** يدوياً للتأكد.
  هذا الفحص يتم قبل النسخ نفسه، فتصل الرسالة خلال ثوانٍ بدلاً من انتظار النسخ والاسترجاع.

- النسخة تحتوي على جداول المستشفى (schema `public`) فقط. نيون تحتفظ بـ schema خاص بها اسمه
  `neon_auth` (لإعدادات دخول نيون) وحساب النسخ الاحتياطي لا يقرأه، لذلك يستثنيه أمر `pg_dump`.
  جداول المستشفى كلها في `public`، فلا شيء ناقص.
- GitHub يوقف المهام المجدولة في المستودعات العامة بعد 60 يوماً بدون أي commit. إذا توقفت الرسائل:
  Actions ← Database backup ← **Enable workflow**.
- المساحة: كل نسخة بضع ميجابايت، و14 يوماً × 5 نسخ يومياً = نحو 70 نسخة. غيّر `RETENTION_DAYS` في ملف الـ workflow إن أردت.
- Neon نفسه يحتفظ بتاريخ قصير يسمح بالاسترجاع لنقطة زمنية؛ هذه النسخ هي الحماية خارج Neon.

## القاعدة المحلية على جهاز المستشفى (DATA_MODE=local)

الـ workflow أعلاه ينسخ قاعدة **Neon** فقط، وGitHub لا يصل إلى PostgreSQL على جهاز المستشفى. عندما تكون
البيانات الحقيقية على الجهاز المحلي، يعمل النسخ من الجهاز نفسه:

1. ثبّت rclone (https://rclone.org/downloads/) ثم نفّذ `rclone config` وأنشئ remote باسم `gdrive`
   من نوع Google Drive، **scope = drive.file**، واسمح بحساب Google الذي تريد حفظ النسخ فيه.
2. أضف في `C:\Hospital\.env`: `BACKUP_PASSPHRASE=<جملة طويلة 20 حرفاً أو أكثر>` (احفظ نسخة منها خارج الجهاز)،
   واختيارياً `MAIL_USERNAME` و`MAIL_APP_PASSWORD` و`MAIL_TO` لرسالة النتيجة.
3. جرّب يدوياً: `powershell -ExecutionPolicy Bypass -File scripts\backup-local-to-drive.ps1`
4. فعّل الجدولة (PowerShell كمسؤول): `powershell -ExecutionPolicy Bypass -File scripts\install-backup-task.ps1`
   (كل 5 ساعات؛ الجهاز يجب ألا ينام: `powercfg /change standby-timeout-ac 0`).

السكربت يأخذ `pg_dump`، ويستردّه في قاعدة مؤقتة `hospital_restore_check` للتأكد، ثم يشفّره ويرفعه إلى
`Hospital-Backups` ويحذف ما هو أقدم من 14 يوماً. الاسترجاع: `rclone copy hospitalcrypt:hospital-<الوقت>.dump .`
(بعد ضبط نفس remote التشفير) ثم `pg_restore --no-owner --no-privileges -d <قاعدة فارغة> hospital-<الوقت>.dump`.
