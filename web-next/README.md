# web-next — React + Vite frontend (migration in progress)

Runs **next to** the legacy HTML screens in `apps/web`; nothing there was changed or removed.
Standalone package (not in the root npm workspaces), so the production Docker/Render build is unaffected.

## Run

```bash
cd web-next
npm install
npm run dev        # http://localhost:5173/next/  (API proxied to :3000)
npm run build      # typecheck + production build into web-next/dist
```

After `npm run build`, the Express server serves the build at **`/next/`** automatically (only when `dist/` exists).
That is the same origin as `/screens/*`, so a login done on a legacy screen is shared (same `sessionStorage` keys).
In `npm run dev` the origin differs (5173), so only `#/components` works without a login there.

## What is here

- `src/lib` — `api()` (port of `apps/web/assets/js/api.js`), `session`, `theme`
- `src/components` — `Button` (loading state, label untouched), `Toast`, `DataTable`, `EmptyState`, `Dialog` (native `<dialog>`)
- `src/screens/Components.tsx` — living reference (`#/components`)
- Styles: imports the legacy `apps/web/assets/css/*` in the same order as reception/cashier, so migrated screens look identical.

## Rules for migrating a screen

1. Same endpoints, same payloads, same business rules (no logic changes during migration).
2. Keep the legacy screen live until the React one matches it; then remove the legacy one in its own PR.
3. Quality floor for every screen: RTL first, visible keyboard focus, readable in dark theme, `prefers-reduced-motion` respected, narrow-screen friendly.
4. Copy: buttons name the action ("حفظ الفاتورة", not "إرسال"), errors say what happened and what to do, empty states point to the next step.

## Planned order

Login → waiting receipt → cashier → reception (largest, last).
