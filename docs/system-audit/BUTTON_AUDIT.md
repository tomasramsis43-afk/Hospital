# Button / API wiring audit (static, 2026-12-05)

Method: parse every `apps/web/screens/*/index.html`; for each `<button>` verify an inline handler, submit type, id/data/class binding in the screen script; for each `api('…')` call verify a matching route in `apps/server/src/app.js`.

| Check | Result |
|---|---|
| Buttons scanned | 157 |
| Buttons with no binding | 1 → removed (dashboard notifications icon: no notifications feature exists) |
| API calls without a server route | 0 (3 reported were query-string concatenations; routes exist) |
| Hard-coded status text | dashboard subtitle claimed "all departments running" → replaced with neutral text |

Limits: static analysis proves a handler and a route exist, not that the behaviour is right. Behaviour is covered by the 41 server tests; no browser E2E exists yet.
