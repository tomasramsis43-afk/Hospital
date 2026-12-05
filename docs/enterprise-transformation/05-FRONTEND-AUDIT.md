# Frontend Audit — Initial Inventory
Date: 2026-12-05

## Measured screens
24 standalone screen entry points were found under apps/web/screens:

- accounting
- blood-bank
- cashier
- contracts
- dashboard
- doctor
- equipment
- er
- hr
- inventory
- lab
- login
- online-booking
- or
- patient-file
- pharmacy
- quality
- radiology
- reception
- reports
- services
- settings
- waiting-receipt
- ward

Shared assets found:
- CSS: dashboard.css, forms.css, theme.css, tokens.css
- JavaScript: api.js, i18n.js, nav.js, print.js, theme.js
- Translation dictionaries: apps/web/i18n/ar.json and en.json

## Initial assessment
The codebase has a static HTML/vanilla JavaScript frontend, not a component-based SPA. The presence of Arabic and English dictionaries does not prove complete translation or correct RTL/LTR behavior. The screens need individual inspection for API binding, permissions, forms, validation, responsive layout, loading/error/empty states, accessibility and print behavior.

## Required next audit
Inventory every button, form, modal, table action, keyboard action and navigation item. Link each action to its API and permission. Test in both locales and narrow/mobile widths. Search for unsafe HTML sinks and verify that no static/demo KPI is presented as live data.
