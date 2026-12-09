/**
 * Live updates: one long-lived HTTP response per open screen (Server-Sent Events).
 * Only a topic and the event name travel down the wire, never the event payload, so nothing a user may not see leaks
 * through the stream: the screen re-reads its own data through the normal, permission-checked API.
 */
const { eventBus } = require('../../core/events/EventBus');

const TOPICS = [
  [/^queue\.|^visit\./, 'queue'],
  [/^appointment\.|^clinic\./, 'appointments'],
  [/^invoice\.|^refund\.|^shift\./, 'billing'],
  [/^er\./, 'er'],
  [/^admission\.|^bed\.|^discharge\./, 'beds'],
  [/^lab\./, 'lab'],
  [/^radiology\./, 'radiology'],
  [/^order\./, 'orders'],
  [/^surgery\./, 'surgery'],
  [/^prescription\./, 'rx'],
  [/^pharmacy\.|^stock\./, 'stock'],
  [/^patient\./, 'patients']
];
const topicOf = (name) => (TOPICS.find(([re]) => re.test(name)) || [])[1] || null;

const clients = new Set();
const HEARTBEAT_MS = 20000;

eventBus.on('*', (event) => {
  const topic = topicOf(event.name);
  if (!topic) return;
  const branch = event.payload && (event.payload.branchId ?? event.payload.branch_id);
  const line = `event: change\ndata: ${JSON.stringify({ topic, name: event.name, at: event.occurredAt })}\n\n`;
  for (const c of clients) {
    if (branch && c.branchId && Number(branch) !== Number(c.branchId)) continue;
    c.res.write(line);
  }
});

function stream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write(`retry: 3000\nevent: ready\ndata: {}\n\n`);
  const client = { res, branchId: req.user?.branchId || 1 };
  clients.add(client);
  const beat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
  beat.unref?.();
  req.on('close', () => { clearInterval(beat); clients.delete(client); });
}

module.exports = { stream, topicOf, clientCount: () => clients.size };
