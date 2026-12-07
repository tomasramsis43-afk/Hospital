# web-react — React + Vite (wave 0 of docs/react-vite-migration-plan.md)

Vite **multi-page** app: every `screens/<name>/index.html` is an entry and is built to `dist/screens/<name>/index.html`
(the same URL as the legacy screen). Nothing is served from here yet, and no legacy screen was touched.

```bash
npm run dev:web        # Vite dev server on :5173, /api proxied to :3000 (includes screens/_sandbox)
npm run typecheck:web  # tsc --noEmit (strict)
npm run lint:web       # ESLint (typescript-eslint + react-hooks)
npm run test:web       # Vitest
npm run build:web      # builds screens/* (folders starting with "_" are dev-only); succeeds with no output when there are none
```

## Status

| PR | Scope | Status |
|----|--------|--------|
| 1 | Vite + TS + Vitest + ESLint workspace | done |
| 2 | `lib/api.ts`, `session.ts`, `i18n.ts`, `html.ts` + unit tests | **this branch** |
| 3 | Shared components (Toaster, LoadingButton, EmptyState, DataTable, Field, …) | next |
| 4 | Express serves `dist` first (`REACT_SCREENS`) + Playwright | planned |
| 5 | First screen `approvals` | planned |

## Shared libraries (`src/lib`)

Behaviour matches the legacy scripts under `apps/web/assets/js/`:

| Module | Legacy counterpart | Notes |
|--------|-------------------|--------|
| `session.ts` | `session` in `api.js` | same `sessionStorage` keys (`token`, `user`); `hasRole` / `can` |
| `api.ts` | `api()` in `api.js` | Bearer, Idempotency-Key, If-Match, 401 → logout, `details.fields` on errors |
| `i18n.ts` | `i18n.js` | `localStorage.lang`, RTL/LTR, `{var}` interpolation, `/i18n/{lang}.json` |
| `html.ts` | `escapeHtml` / `raw` / `html` in `api.js` | safe string templates for residual markup |

- `src/styles/base.css` imports the legacy stylesheets in the same order as the legacy screens (visual parity).
- Not installed in the production image: the Dockerfile runs `npm ci --omit=dev` before `apps/` is copied.

Next: shared components, Express serving `dist` first (`REACT_SCREENS`), first screen `approvals`.
