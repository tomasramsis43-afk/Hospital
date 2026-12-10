/**
 * Working without a connection.
 * - Registers the service worker (sw.js) so screens already opened on this device still open.
 * - Shows a bar while the server cannot be reached, and lists what is waiting to be sent.
 * - offline.enqueue({ path, body, label }) keeps a write to send later. It goes out with the
 *   same Idempotency-Key every time, so a retry after a lost reply does not do it twice.
 *   Only writes the server accepts again safely belong here (patient registration today);
 *   money, stock and clinical orders must not be queued.
 * The queue is per user and per browser (localStorage), so it waits for the same person to sign
 * in again on this device. A rejected item stays in the list until someone retries or removes it.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- moved from the plain page scripts */
// Moved from apps/web/assets/js/offline.js.
const global = (typeof window !== 'undefined' ? window : globalThis) as any;
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  global.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

const user = () => (typeof global.session !== 'undefined' ? global.session.user : null);
const storeKey = () => (user() ? `outbox:${user().id}` : null);
const read = () => {
  const k = storeKey();
  if (!k) return [];
  try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; }
};
const write = (items: any) => {
  const k = storeKey();
  if (!k) return;
  if (items.length) localStorage.setItem(k, JSON.stringify(items)); else localStorage.removeItem(k);
  render();
};
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');

let reachable = navigator.onLine;
let flushing: any = false;

function enqueue({ path, body, label }: any) {
  const items = read();
  items.push({ id: newKey(), key: newKey(), path, body, label, at: new Date().toISOString(), error: null });
  write(items);
}

async function flush() {
  if (flushing || typeof global.api !== 'function' || !global.session.token) return;
  const pending = read().filter((i: any) => !i.error);
  if (!pending.length) return;
  flushing = true;
  try {
    for (const item of pending) {
      try {
        await global.api(item.path, item.body, { idempotencyKey: item.key });
        write(read().filter((i: any) => i.id !== item.id));
        setReachable(true);
        if (global.toast) global.toast.success(`${tx('تم الإرسال')}: ${tx(item.label)}`);
      } catch (err: any) {
        if (err.offline) { setReachable(false); break; }
        write(read().map((i: any) => (i.id === item.id ? { ...i, error: err.message } : i)));
      }
    }
  } finally {
    flushing = false;
  }
}

function retry(id: any) {
  write(read().map((i: any) => (i.id === id ? { ...i, error: null } : i)));
  flush();
}
function remove(id: any) {
  write(read().filter((i: any) => i.id !== id));
}

const tx = (text: any) => (typeof global.i18n !== 'undefined' && global.i18n.tx ? global.i18n.tx(text) : text);

function bar() {
  let el = document.getElementById('offlineBar');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'offlineBar';
  el.className = 'offline-bar';
  el.setAttribute('role', 'status');
  el.hidden = true;
  el.addEventListener('click', (e) => {
    const b = (e.target as any)?.closest('button[data-act]');
    if (!b) return;
    if (b.dataset.act === 'retry') retry(b.dataset.id);
    if (b.dataset.act === 'remove' && global.confirm(tx('حذف هذا التسجيل من قائمة الانتظار؟ لن يُرسل للخادم.'))) remove(b.dataset.id);
  });
  document.body.prepend(el);
  return el;
}

function render() {
  if (!document.body) return;
  const items = read();
  const el = bar();
  el.hidden = reachable && !items.length;
  if (el.hidden) { el.replaceChildren(); return; }
  const head = document.createElement('div');
  head.className = 'offline-head';
  const msg = document.createElement('strong');
  msg.textContent = reachable
    ? 'عاد الاتصال، جاري إرسال ما كان في الانتظار.'
    : 'لا يوجد اتصال بالخادم. الشاشات التي فُتحت من قبل تعمل للعرض، وتسجيل المرضى الجدد يُحفظ ويُرسل تلقائياً عند عودة الاتصال.';
  head.append(msg);
  el.replaceChildren(head);
  if (!items.length) return;
  const list = document.createElement('ul');
  list.className = 'offline-list';
  for (const i of items) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = i.label;
    const state = document.createElement('span');
    state.className = i.error ? 'offline-error' : 'offline-wait';
    state.textContent = i.error ? `${tx('رفض الخادم')}: ${i.error}` : 'في انتظار الإرسال';
    li.append(label, state);
    if (i.error) {
      for (const [act, text] of [['retry', 'إعادة المحاولة'], ['remove', 'حذف']]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-ghost';
        b.dataset.act = act;
        b.dataset.id = i.id;
        b.textContent = text;
        li.append(b);
      }
    }
    list.append(li);
  }
  el.append(list);
}

function setReachable(ok: any) {
  if (reachable === ok) return;
  reachable = ok;
  render();
  if (ok) flush();
}

global.addEventListener('online', () => { setReachable(true); flush(); });
global.addEventListener('offline', () => setReachable(false));
global.addEventListener('storage', (e: any) => { if (e.key === storeKey()) render(); });
setInterval(() => { if (read().some((i: any) => !i.error)) flush(); }, 30000);
const start = () => { render(); flush(); };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

global.offline = {
  enqueue,
  flush,
  pending: () => read(),
  markUnreachable: () => setReachable(false),
  markReachable: () => setReachable(true)
};
export {};
