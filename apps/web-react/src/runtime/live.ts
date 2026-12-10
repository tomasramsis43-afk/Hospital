/* eslint-disable @typescript-eslint/no-explicit-any -- moved from the plain page scripts */
// Moved from apps/web/assets/js/live.js.
const global = (typeof window !== 'undefined' ? window : globalThis) as any;
/**
 * Live updates. A screen says which topics it shows and what to re-load:
 *   live.on('queue', loadQueue);
 * The server sends only "topic changed" signals (Server-Sent Events over fetch, so the normal Bearer token is used);
 * the screen re-reads through the permission-checked API. Signals for one topic are merged over 400 ms.
 * The stream is closed while the tab is hidden, so background tabs do not hold connections, and every topic is
 * re-loaded on return or after a dropped connection so nothing missed in between stays stale.
 */
global.live = (() => {
  const handlers: any = new Map();
  const timers: any = new Map();
  let ctrl: any = null;
  let retry = 1000;
  let retryTimer: any = null;
  let connected: any = false;

  const loud: any = new Set();
  // fresh = a change signal from the server (plays the alert sound); reconnects and tab returns re-load quietly.
  const run = (topic: any, fresh = false) => {
    if (!handlers.has(topic)) return;
    if (fresh) loud.add(topic);
    clearTimeout(timers.get(topic));
    timers.set(topic, setTimeout(() => {
      const ring = loud.delete(topic) && (handlers.get(topic)?.size || 0) > 0;
      for (const fn of handlers.get(topic) || []) { try { fn(); } catch (e: any) { console.error(e); } }
      if (ring) global.sound?.alert();
    }, 400));
  };
  const runAll = () => handlers.forEach((_: any, topic: any) => run(topic));
  const setState = (on: any) => {
    connected = on;
    document.documentElement.dataset.live = on ? 'on' : 'off';
    document.dispatchEvent(new CustomEvent('live:state', { detail: { connected: on } }));
  };
  const handle = (block: any) => {
    let event = 'message';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (event !== 'change' || !data) return;
    try { run(JSON.parse(data).topic, true); } catch { /* malformed line */ }
  };

  async function connect() {
    clearTimeout(retryTimer);
    if (ctrl || document.hidden || !handlers.size) return;
    const token = sessionStorage.getItem('token');
    if (!token) return;
    ctrl = new AbortController();
    let wasConnected: any = false;
    try {
      const res = await fetch('/api/live', { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' }, signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok || !res.body) throw new Error(`live ${res.status}`);
      wasConnected = true;
      retry = 1000;
      setState(true);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value.replace(/\r\n/g, '\n');
        let i: any;
        while ((i = buf.indexOf('\n\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 2); }
      }
    } catch (e: any) {
      if (e.name === 'AbortError') { ctrl = null; return; }
    }
    ctrl = null;
    setState(false);
    if (wasConnected) runAll();
    retryTimer = setTimeout(connect, retry);
    retry = Math.min(retry * 2, 30000);
  }
  function disconnect() {
    clearTimeout(retryTimer);
    if (ctrl) { ctrl.abort(); ctrl = null; }
    setState(false);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) disconnect();
    else { connect(); runAll(); }
  });
  global.addEventListener('pagehide', disconnect);

  return {
    on(topics: any, fn: any) {
      for (const t of [].concat(topics)) {
        if (!handlers.has(t)) handlers.set(t, new Set());
        handlers.get(t).add(fn);
      }
      queueMicrotask(connect);
      return fn;
    },
    off(topics: any, fn: any) {
      for (const t of [].concat(topics)) handlers.get(t)?.delete(fn);
    },
    get connected() { return connected; }
  };
})();
export {};
