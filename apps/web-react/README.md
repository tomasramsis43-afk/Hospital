# web-react — React + Vite (wave 0, PR 1 of docs/react-vite-migration-plan.md)

Vite **multi-page** app: every `screens/<name>/index.html` is an entry and is built to `dist/screens/<name>/index.html`
(the same URL as the legacy screen). Nothing is served from here yet, and no legacy screen was touched.

```bash
npm run dev:web        # Vite dev server on :5173, /api proxied to :3000 (includes screens/_sandbox)
npm run typecheck:web  # tsc --noEmit (strict)
npm run lint:web       # ESLint (typescript-eslint + react-hooks)
npm run test:web       # Vitest
npm run build:web      # builds screens/* (folders starting with "_" are dev-only); succeeds with no output when there are none
```

- `src/styles/base.css` imports the legacy stylesheets in the same order as the legacy screens (visual parity).
- Not installed in the production image: the Dockerfile runs `npm ci --omit=dev` before `apps/` is copied.

Next PRs: `lib/api.ts` + `session.ts` + `i18n.ts`, shared components, Express serving `dist` first (`REACT_SCREENS`), first screen `approvals`.
