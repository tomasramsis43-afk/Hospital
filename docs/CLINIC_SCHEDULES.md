# جداول العيادات الخارجية والغياب والبديل

## الفكرة
- **الجدول الأسبوعي** (`clinic_schedules`): دكتور + تخصص + عيادة/غرفة + يوم من الأسبوع + من/إلى + مدة الكشف.
  الدكتور يعمل في عيادة واحدة فقط في اليوم (قيد فريد في القاعدة).
- **الغياب ليوم محدد** (`clinic_absences`): يُسجَّل على تاريخ بعينه ولا يغيّر الجدول الأسبوعي. يمكن تحديد الدكتور البديل
  وقت التسجيل أو بعده. لا يوجد مسار موافقات: من يملك `schedule:override` يحدد البديل مباشرة.
- عند تحديد البديل تنتقل **المواعيد المحجوزة (`booked`) فقط** لذلك اليوم إلى البديل في نفس المعاملة، ويُحفظ
  `appointments.covered_from_doctor_id`. تغيير البديل أو "الدكتور حضر" ينقل نفس المواعيد فقط.
- من سُجّل غائباً لا يمكن الحجز له في ذلك اليوم (رسالة تذكر اسم البديل). `availability` تقرأ ساعات الجدول،
  وترجع قائمة فارغة للغائب، وتعرض ساعات العيادة المغطاة للبديل. من ليس له جدول يبقى على الافتراضي ٩–١٧.

## شروط البديل
دكتور نشط، غير الغائب، وليس له عيادة في نفس اليوم (إلا إن كان غائباً عنها)، ولا يغطي عيادة أخرى في نفس اليوم،
ولا تتعارض مواعيده مع المنقولة إليه.

## واجهة البرمجة
| المسار | الصلاحية |
|---|---|
| `GET /api/clinic-schedules`، `GET /api/clinic-schedules/day?date=YYYY-MM-DD` | `appointment:read` |
| `POST /api/clinic-schedules`، `PATCH /api/clinic-schedules/:id` (تعديل / `isActive:false` للإيقاف) | `schedule:manage` |
| `POST /api/clinic-absences` `{scheduleId, date, reason?, coveringDoctorId?}` | `schedule:override` |
| `POST /api/clinic-absences/:id/cover` `{coveringDoctorId}` | `schedule:override` |
| `POST /api/clinic-absences/:id/restore` | `schedule:override` |

الصلاحيات: `schedule:manage` للمدير العام والمدير الطبي، و`schedule:override` لهما ولمشرف الاستقبال.
كل تغيير يُسجَّل في `audit_log` ويُصدر حدثاً (`clinic.absence_recorded` / `clinic.cover_assigned` / `clinic.absence_restored`).

## الواجهة
شاشة `screens/clinic-schedules`: عيادات اليوم بحالتها (تعمل / غائب / بديل محدد) مع زر تسجيل الغياب وتحديد البديل،
وقسم الجدول الأسبوعي للمدير العام والمدير الطبي.

## خارج النطاق حالياً
إشعار المرضى (واتساب/SMS) بتغيير الدكتور: الأحداث جاهزة في الـ Outbox لكن لا يوجد قناة إرسال بعد.
