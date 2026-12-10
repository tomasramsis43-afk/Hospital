# Legacy screens (archived)

These are the old plain-HTML screens that used to live in `apps/web/screens/`.
Every one of them has been rebuilt in React (`apps/web-react/screens/` + `apps/web-react/src/screens/`),
and the server now serves only the React screens. This folder is **not served** and is kept for reference only.

The shared page shell the React screens still load (CSS, `api.js`, `print.js`, `i18n.js`, `sw.js`, …)
stays in `apps/web/assets`, `apps/web/i18n` and `apps/web/sw.js`.
