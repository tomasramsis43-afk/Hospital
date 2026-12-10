# web-react — the React screens

Vite **multi-page** app: every `screens/<name>/index.html` is an entry and is built to `dist/screens/<name>/index.html`,
the URL `/screens/<name>/`. The server serves `dist` before `apps/web` (which now holds only the shared page
shell: assets, i18n, sw.js). All 35 screens are ported; the old HTML screens are archived in `archive/legacy-screens/`
(see `docs/react-vite-migration-plan.md`, section 0).

```bash
npm run dev:web        # Vite dev server on :5173, /api proxied to :3000 (includes screens/_sandbox)
npm run typecheck:web  # tsc --noEmit (strict)
npm run lint:web       # ESLint (typescript-eslint + react-hooks)
npm run test:web       # Vitest
npm run build:web      # builds screens/* (folders starting with "_" are dev-only)
node scripts/new-screen.mjs <name> "<title>" [extra.js ...]   # new screen; --public for pages without a session
```

## How a screen is put together

- The page shell (`scripts/shell.html`, `scripts/public-shell.html`) loads the legacy scripts from
  `/assets/js/` (i18n, api, offline, toast, ui, live, edit dialogs, print, nav) and the shared CSS.
- `src/lib/legacy.ts` types those globals: `api`, `toast`, `ask`, `formDialog`, `confirmDialog`, `editRecord`,
  `print`, `fmt`, `hasRole`. One session, one API client (with the offline queue), one sidebar.
- `src/lib/hooks.ts`: `useLoad`, `useAction`, `useLive` (SSE), `useListNav`, `useT`.
- `src/lib/html.ts`, `src/lib/format.ts`: escaping and formatting helpers.
- `src/components/`: `Segmented`, `PatientPicker`.
- Text stays in Arabic in the code and is translated at runtime by `apps/web/i18n/tr/<screen>.json`
  (patterns with `{0}` included). Mark data with `<bdi>` or `translate="no"`.
- Every React root carries `data-react-root`; the app shell (`src/shell/nav.tsx`) leaves tables under it alone.
