# التقرير الإداري اليومي: خطة التنفيذ

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**الهدف:** شاشة "التقرير الإداري اليومي". فيها الحضور وعجز الورديات، وأعطال الأجهزة، والأسرة، والبلاغات، والطلبات العاجلة المعلقة، وبتتطبع PDF.

**الطريقة:**
- **الخادم:** مسار قراءة واحد `GET /api/reports/admin-daily`، وخدمته `admin-daily.service.js` بتجمع الأقسام الخمسة باستعلامات SQL متوازية على فرع المستخدم.
- **الصلاحيات:** دور جديد `admin_director`، وصلاحية جديدة `report:admin_daily`.
- **الشاشة:** شاشة React جديدة `admin-daily` بتعرض النتيجة، وبتطبعها بـ `ExportButtons` و`exportFromContainer`.

**الأدوات:** Node وExpress وpg، و`node:test` على قاعدة حقيقية. React 19 وTypeScript وVite.

**المرجع:** `docs/superpowers/specs/2026-12-10-admin-daily-report-design.md`

## قيود عامة
- **القراءة بس:** مفيش أي جدول جديد، ومفيش أي كتابة. الـ migration الوحيد بيضيف الصلاحية في `permission_catalog`.
- **الفرع:** كل استعلام لازم يتقيد بـ `branch_id = user.branchId || 1`.
- **التاريخ:** يوم القاهرة `(x AT TIME ZONE 'Africa/Cairo')::date`. الافتراضي النهارده. التاريخ اللي في المستقبل بيرجع 400، والصيغة الغلط بترجع 400.
- **الشاشات الموجودة:** مفيش أي تعديل في شكلها.
- **الأسرة والأعطال:** بيتعرضوا على الوضع الحالي دايماً. ولما التاريخ يكون يوم فات، المسار بيرجع `liveOnly: ['beds','faults']`.

## نقاط المراجعة
1. **الوردية اللي بتعدي نص الليل** (مثلاً 20:00 لـ 08:00): "بدأت" معناها `start_time <= الوقت الحالي` يوم الوردية، أو إن اليوم المختار يوم فات.
2. **موظف حاضر وعنده إجازة معتمدة في نفس اليوم:** يتحسب حاضر، مش مجاز. وكده ما يتحسبش مرتين.
3. **موظف غير نشط** (`is_active = false`) وعنده توزيع على وردية: ما يدخلش في أي عدد.
4. **فرع فاضي، مفيش فيه ورديات ولا أسرة ولا أجهزة:** المسار يرجع 200، والأقسام كلها فاضية وأصفار، من غير أي خطأ قسمة على صفر.
5. **جهاز في الصيانة وكمان فات ميعاد صيانته:** يظهر مرة واحدة بس، وسببه "في الصيانة".

---

### المهمة 1: الدور والصلاحية

**الملفات:**
- تعديل: `packages/shared/roles.js`. نضيف `ADMIN_DIRECTOR: 'admin_director'`، والصلاحية `'report:admin_daily': 'التقرير الإداري اليومي'`. وبنديها لـ `GENERAL_MANAGER`، ولـ `ADMIN_DIRECTOR` معاها: `hr:read`، و`quality:read`، و`quality:record`، و`supplier:read`، و`supplier_report:read`، و`report:operational`.
- إنشاء: `apps/server/src/db/migrations/0097_admin_daily_report.sql`. بيضيف `('report:admin_daily','report','admin_daily','التقرير الإداري اليومي',false)` في `permission_catalog` بـ `ON CONFLICT (code) DO NOTHING`.
- تعديل: `apps/server/src/modules/auth/auth.service.js:78`، نضيف `admin_director` في `MFA_ROLES`.
- تعديل: `apps/web-react/src/shell/nav-data.ts`. في `ROLE_NAMES` نضيف `admin_director: ['مدير إداري', 'Administrative Director']`. وشاشة `equipment` تتفتح لـ `admin_director`.
- تعديل: `apps/web-react/src/screens/settings/Screen.tsx:19`، نضيف `['admin_director', 'مدير إداري', 'التقرير الإداري والمتابعة']` في قائمة الأدوار.

الاختبار بيتعمل في المهمة 2 (403 من غير الصلاحية، و200 للمدير الإداري).

### المهمة 2: الخدمة والمسار

**الملفات:**
- إنشاء: `apps/server/src/modules/reports/admin-daily.service.js`
- تعديل: `apps/server/src/routes/quality.routes.js`، جنب `/reports/management`.
- اختبار: `apps/server/test/admin-daily.test.js`

**الواجهات:**
- `adminDaily(dateStr: string | undefined, user) -> Promise<AdminDaily>`
- `AdminDaily = { date, isToday, liveOnly: string[], summary, staff, faults, beds, incidents, pending }`
  - `summary = { activeStaff, attendancePct, shortage, bedsAvailable, faults, incidents, urgentPending }`
  - `staff = { active, shifts: [{ id, name, start, end, started, assigned, present, absent, onLeave, shortage }], absentees: [{ name, department, shift }] }`
  - `faults = [{ code, name, location, reason: 'maintenance'|'overdue', since }]`
  - `beds = { byStatus: { available, occupied, reserved, cleaning, maintenance }, total, byWard: [{ ward, available, total }] }`
  - `incidents = { items: [{ id, title, category, severity, status, createdAt }], byCategory: {..}, complaints }`
  - `pending = { purchase: [{ number, priority, department, since }], expenses: [{ number, amount, beneficiary, since }], supplierPayments: [{ id, supplier, amount, since }], approvals: [{ id, entityType, amount, since }] }`
- المسار: `GET /reports/admin-daily`، بـ `authenticate` و`requirePermission('report:admin_daily')`، و`?date=`.

- [ ] **الخطوة 1: نكتب الاختبارات اللي هتفشل** في `admin-daily.test.js`، على نسق `management-dashboard.test.js` (مستخدمين بـ `auth.createUser`، وتسجيل دخول، و`call`):
  - `admin daily is limited to admin_director and general_manager`: من غير توكن 401، والاستقبال 403، والمحاسب 403، والمدير الإداري 200، والمدير العام 200.
  - `rejects a future or malformed date`: `?date=2999-01-01` يرجع 400، و`?date=abc` يرجع 400.
  - `counts shift shortage, leave and absence`: وردية اختبار `00:00–23:59` فيها 4 موظفين. واحد حاضر، وواحد غايب، وواحد مالوش أي سجل، وواحد عنده إجازة معتمدة. النتيجة لازم تبقى `assigned 4, present 1, absent 2, onLeave 1, shortage 2`، والغايبين اتنين بالأسماء.
  - `a shift that has not started yet is not short`: وردية `23:59–23:58` بتاريخ النهارده فيها موظف مالوش سجل. النتيجة لازم تبقى `started false, shortage 0`، وما يظهرش في قائمة الغايبين.
  - `an inactive employee is not counted`
  - `a past date marks beds and faults as live only`: `?date=` إمبارح يرجع `liveOnly` فيها `['beds','faults']`، و`isToday false`.
  - `beds match the ward totals`: `beds.total` يساوي `SELECT COUNT(*) FROM beds WHERE branch_id = 1`، و`byStatus.available` يساوي عدد الأسرة اللي حالتها `available`.
  - `a device in maintenance and overdue appears once`
  - `incidents: today's and still-open major ones, worst first`: بلاغ `minor` النهارده، وبلاغ `sentinel` مفتوح من 3 أيام، وبلاغ `minor` مقفول من 3 أيام. المفروض يرجع أول اتنين بس، والـ `sentinel` الأول.
  - `pending: only urgent/high submitted purchase requests`: طلب `urgent` حالته `submitted` بيظهر، وطلب `normal` لأ.
- [ ] **الخطوة 2:** نشغل `DATABASE_URL=... node --test apps/server/test/admin-daily.test.js`. المتوقع إنها تفشل، لأن المسار لسه مش موجود فبيرجع 404.
- [ ] **الخطوة 3: نكتب الخدمة.**
  - **الاستعلامات:** متوازية بـ `Promise.all`.
  - **"بدأت":** `isToday` معناها التاريخ المختار = يوم القاهرة النهارده. والوردية تبقى `started = !isToday || start_time <= (NOW() AT TIME ZONE 'Africa/Cairo')::time`.
  - **الإجازة:** `leave_requests.status = 'approved' AND date BETWEEN start_date AND end_date`. والموظف الحاضر ما يتحسبش مجاز.
  - **البلاغات:** في آخر 24 ساعة لو `isToday`، أو في نفس اليوم لو يوم فات. ومعاها البلاغات المفتوحة (`status IN ('open','investigating')`) اللي خطورتها `major` أو `sentinel`. والترتيب `sentinel, major, moderate, minor`، وبعدين الأحدث.
  - **الطلبات:** طلبات الشراء اللي `status IN ('submitted','pending_approval')` و`priority IN ('urgent','high')`. وطلبات صرف الخزنة اللي `status = 'pending'`. وطلبات دفع الموردين اللي `status = 'requested'`. والاعتمادات اللي `status = 'pending'`. كل واحدة بحد أقصى 50 صف.
  - **قاعدة وهمية:** لو `isDatabaseMock()`، نرجع 503 زي `management.service.js`.
- [ ] **الخطوة 4:** نشغل الاختبار تاني. المتوقع إن كله ينجح. ونشغل كمان `npm test` كامل، والمتوقع إن مفيش اختبار قديم اتكسر.
- [ ] **الخطوة 5:** commit.

### المهمة 3: الشاشة

**الملفات:**
- إنشاء بـ `node apps/web-react/scripts/new-screen.mjs admin-daily "التقرير الإداري اليومي"`: الملفات `apps/web-react/screens/admin-daily/index.html`، و`src/screens/admin-daily/{main,Screen}.tsx`.
- تعديل: `apps/web-react/src/shell/nav-data.ts`. نضيف في `SCREENS` السطر `['admin-daily', 'التقرير الإداري اليومي', 'Administrative daily report', ['admin_director', 'general_manager']]`، وفي `GROUPS` تحت "الإدارة والدعم" كأول عنصر، وأيقونة في `ICONS`.
- إنشاء: `apps/web/i18n/tr/admin-daily.json`، فيه الترجمة الإنجليزية لكل النصوص الثابتة.

**الواجهات:**
- **يستخدم:** `GET /api/reports/admin-daily?date=` من المهمة 2.
- **التحديث:** `useLoad` و`api` من `src/lib`، والتحديث كل 5 دقائق بـ `setInterval` لو `isToday` بس.

- [ ] **الخطوة 1: نكتب الشاشة.**
  - **فوق:** العنوان، و`input type=date` بحده الأقصى النهارده، وزرار تحديث، و`ExportButtons` بـ `source={() => exportFromContainer(ref.current)}`.
  - **صف الأرقام:** من `summary`.
  - **الأقسام بالترتيب:** staff، وfaults ("أعطال الأجهزة")، وbeds، وincidents، وpending. كل قسم فيه `<h2>` وجدول، ورابط "فتح" للشاشات `../hr/` و`../equipment/` و`../ward/` و`../quality/` و`../suppliers/` و`../approvals/`.
  - **القسم الفاضي:** يكتب جملة واضحة.
  - **"الوضع الحالي":** يظهر جنب القسمين اللي في `liveOnly`.
  - **الشكل:** نفس كلاسات الشاشات الموجودة (`page-header` و`panel` والجداول)، من غير أي CSS جديد ثابت.
- [ ] **الخطوة 2:** نشغل `npm run typecheck:web && npm run lint:web && npm run test:web && npm run build:web`. المتوقع إن الأربعة ينجحوا.
- [ ] **الخطوة 3: نتأكد بعينينا.** بمستخدم `admin_director` على قاعدة محلية فيها بيانات: نصور على 1440 وiPhone 13، بالعربي والإنجليزي والغامق. والمطلوب نتأكد منه:
  - الـ PDF فيه الأقسام الخمسة.
  - المستخدم اللي بدور `reception` ما يشوفش الشاشة في القائمة، ولو فتح الرابط بنفسه البرنامج يرجعه.
- [ ] **الخطوة 4:** commit وpush.
