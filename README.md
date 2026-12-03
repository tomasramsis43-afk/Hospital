# نظام إدارة المستشفى التخصصي
## Specialized Hospital Management System

**Design Identity:** Luxury Minimal — Quiet Elegance  
**Architecture:** Modular Monolith  
**Stack:** Node.js + Express + PostgreSQL + Redis + Socket.IO + Vanilla JS + Electron

---

### الحالة الحالية (Current Status)

| المرحلة | الحالة | الوصف |
|---------|--------|-------|
| 0. الأساس | جاري | الهيكل + التصميم + المهارات |
| 1. ملف المريض والاستقبال | قادم | |
| 2. الخزينة والفواتير | قادم | |
| 3. العيادات و EMR | قادم | |
| ... | | |

---

### الهيكل

```
hospital-system/
├── apps/
│   ├── server/          → API + Workers
│   ├── web/             → واجهات Vanilla JS
│   └── desktop/         → Electron (كاشير + طباعة)
├── packages/shared/     → Zod schemas, roles, constants
├── infra/               → Docker, Render
├── scripts/
├── docs/
└── .claude/             → Design Skills Library
```

---

### الألوان الرسمية

- Midnight Navy `#17263C`
- Deep Navy `#223650`
- Warm Pearl `#F7F6F2`
- Pure White `#FFFFFF`
- Champagne Gold `#B79A70`
- Soft Sage `#8FA99A`

---

### كيفية التشغيل حالياً

افتح الملف التالي في المتصفح لرؤية لوحة القيادة:

```
apps/web/screens/dashboard/index.html
```

---

**الخطة الكاملة موجودة في الملف الأصلي + مهارات التصميم في `.claude/`**
