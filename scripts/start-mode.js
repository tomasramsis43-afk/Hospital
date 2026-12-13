/**
 * Chooses how the Render service stores data, without changing the start command.
 *
 *   DATA_MODE=cloud (default)  Neon database: apply pending migrations, then run the API.
 *                              This is the original Render + Neon deployment.
 *   DATA_MODE=local            No database in the cloud: run the stateless gateway and
 *                              forward /api, /health and Socket.IO to the hospital machine
 *                              through LOCAL_ORIGIN (Tailscale Funnel).
 *
 * One writer at a time: the two modes use different databases and do not replicate to each
 * other. Take a dump before switching, and see docs/RENDER-LOCAL-GATEWAY.md.
 */
require('dotenv').config();
const path = require('path');
const { spawnSync } = require('child_process');

const mode = String(process.env.DATA_MODE || 'cloud').trim().toLowerCase();

if (mode === 'local') {
  require('../apps/server/src/gateway');
} else if (mode === 'cloud') {
  if (process.env.RUN_MIGRATIONS !== 'false') {
    const migrations = spawnSync(process.execPath, [path.join(__dirname, 'init-schema.js')], {
      stdio: 'inherit',
      env: process.env
    });
    if (migrations.status !== 0) {
      console.error('[start] migrations failed; refusing to start the API against an unknown schema');
      process.exit(migrations.status || 1);
    }
  }
  require('../apps/server/src/main');
} else {
  console.error(`[start] DATA_MODE must be "cloud" or "local", received "${mode}"`);
  process.exit(1);
}
