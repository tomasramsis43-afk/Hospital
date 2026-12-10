const i18n = window.i18n = (() => {
  const lang = localStorage.getItem('lang') === 'en' ? 'en' : 'ar';
  const root = document.documentElement;
  root.lang = lang;
  root.dir = lang === 'ar' ? 'rtl' : 'ltr';
  let messages = {};

  const t = (key, vars = {}) =>
    (messages[key] || key).replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '');
  const has = (key) => key in messages;

  function apply() {
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      el.placeholder = t(el.dataset.i18nPlaceholder);
      el.setAttribute('aria-label', el.placeholder);
    });
  }

  function initToggle(button) {
    button.textContent = lang === 'ar' ? 'English' : 'العربية';
    button.lang = lang === 'ar' ? 'en' : 'ar';
    button.addEventListener('click', () => {
      localStorage.setItem('lang', lang === 'ar' ? 'en' : 'ar');
      location.reload();
    });
  }

  const base = new URL('../../i18n/', document.currentScript?.src || location.href);
  const screen = (location.pathname.match(/screens\/([^/]+)/) || [])[1] || '';
  const loadJson = (name) => fetch(new URL(name, base)).then((res) => (res.ok ? res.json() : {})).catch(() => ({}));

  // Screens written in Arabic are translated in English mode by source text
  // (gettext style), so the screens' logic never changes for translation.
  const source = new Map();
  const patterns = [];
  const ARABIC = /[\u0600-\u06FF]/;
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function addSource(entries) {
    for (const [key, value] of Object.entries(entries)) {
      if (!value) continue;
      if (/\{\d+\}/.test(key)) {
        const literal = norm(key).split(/\{\d+\}/);
        // A placeholder never starts or ends inside an Arabic word.
        const re = new RegExp(`^${literal.map((part, i) => {
          if (i === 0) return escapeRe(part);
          const before = /[؀-ۿ]$/.test(literal[i - 1]) ? '(?![\\u0600-\\u06FF])' : '';
          const after = /^[؀-ۿ]/.test(part) ? '(?<![\\u0600-\\u06FF])' : '';
          return `${before}([^•·]+?)${after}${escapeRe(part)}`;
        }).join('')}$`);
        const order = [...key.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
        patterns.push({ re, order, value, weight: literal.join('').length });
      } else {
        source.set(norm(key), value);
      }
    }
    patterns.sort((a, b) => b.weight - a.weight);
  }

  const SEPARATORS = /( · | • | — | – | - |: |:|، |, |\(|\)| \/ |«|»)/;
  const WORDS = /[\u0600-\u06FF]+(?:[ \u0600-\u06FF]*[\u0600-\u06FF])?/g;

  function single(text) {
    if (source.has(text)) return source.get(text);
    for (const p of patterns) {
      const m = p.re.exec(text);
      if (m) {
        return p.value.replace(/\{(\d+)\}/g, (_, i) => {
          const captured = (m[p.order.indexOf(Number(i)) + 1] ?? '').trim();
          return ARABIC.test(captured) ? (lookup(captured) ?? captured) : captured;
        });
      }
    }
    return null;
  }

  function lookup(text) {
    const hit = single(text);
    if (hit != null) return hit;
    const parts = text.split(SEPARATORS);
    if (parts.length > 1) {
      let changed = false;
      const out = parts.map((part) => {
        const core = norm(part);
        if (!core || !ARABIC.test(core)) return part === '،' ? ',' : part.replace('، ', ', ');
        const t = single(core) ?? words(core);
        if (t == null) return part;
        changed = true;
        return part.replace(core, t);
      });
      if (changed) return out.join('').replace(/، /g, ', ');
    }
    return words(text);
  }

  // Mixed text such as "Filter الكود" or "خميس 0": every Arabic run must be known.
  function words(text) {
    const runs = text.match(WORDS);
    if (!runs || runs.length > 3) return null;
    const hits = runs.map((r) => source.get(r));
    if (hits.some((h) => h == null)) return null;
    let i = 0;
    return text.replace(WORDS, () => hits[i++]);
  }

  function translate(text) {
    if (!text || !ARABIC.test(text)) return null;
    if (/\n\s*\S/.test(text.trim())) {
      const lines = text.split('\n');
      const out = lines.map((line) => translate(line) ?? line);
      return out.some((line, i) => line !== lines[i]) ? out.join('\n') : null;
    }
    const core = norm(text);
    const hit = lookup(core);
    if (hit == null) return null;
    return text.match(/^\s*/)[0] + hit + text.match(/\s*$/)[0];
  }

  const tx = (text) => translate(String(text ?? '')) ?? text;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT']);
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-tooltip'];

  function translateNode(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement;
      if (!parent || SKIP.has(parent.tagName) || parent.closest('[translate="no"]')) return;
      const out = translate(node.nodeValue);
      if (out != null && out !== node.nodeValue) node.nodeValue = out;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has(node.tagName) || node.closest('[translate="no"]')) return;
    translateAttrs(node);
    node.querySelectorAll('[placeholder],[title],[aria-label],[alt],[data-tooltip],input[type="button"],input[type="submit"]').forEach(translateAttrs);
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) translateNode(n);
  }

  function translateAttrs(el) {
    for (const name of ATTRS) {
      const value = el.getAttribute(name);
      const out = value && translate(value);
      if (out != null && out !== value) el.setAttribute(name, out);
    }
    if (el.tagName === 'INPUT' && (el.type === 'button' || el.type === 'submit')) {
      const out = translate(el.value);
      if (out != null) el.value = out;
    }
  }

  function startSourceTranslation() {
    const title = translate(document.title);
    if (title) document.title = title;
    if (document.body) translateNode(document.body);
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'characterData') translateNode(r.target);
        else if (r.type === 'attributes') translateAttrs(r.target);
        else r.addedNodes.forEach(translateNode);
      }
    }).observe(document.documentElement, {
      subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS
    });
    for (const name of ['alert', 'confirm', 'prompt']) {
      const native = window[name].bind(window);
      window[name] = (message, ...rest) => native(message == null ? message : String(message).split('\n').map(tx).join('\n'), ...rest);
    }
  }

  // Dates and numbers formatted with an Arabic locale read in English here.
  function englishLocales() {
    const fix = (loc) => (typeof loc === 'string' && loc.startsWith('ar') ? 'en-GB' : loc);
    for (const [proto, names] of [[Date.prototype, ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']], [Number.prototype, ['toLocaleString']]]) {
      for (const name of names) {
        const native = proto[name];
        proto[name] = function (loc, opts) { return native.call(this, fix(loc), opts); };
      }
    }
    for (const name of ['DateTimeFormat', 'NumberFormat']) {
      const Native = Intl[name];
      const Wrapped = function (loc, opts) { return new Native(fix(loc), opts); };
      Wrapped.prototype = Native.prototype;
      Wrapped.supportedLocalesOf = Native.supportedLocalesOf;
      Intl[name] = Wrapped;
    }
  }

  let ready;
  if (lang === 'en') {
    englishLocales();
    const hide = document.createElement('style');
    hide.textContent = 'body{visibility:hidden}';
    document.head.append(hide);
    const reveal = () => hide.remove();
    setTimeout(reveal, 1500);
    ready = Promise.all([loadJson('en.json'), loadJson('tr/server.json'), loadJson('tr/common.json'), screen ? loadJson(`tr/${screen}.json`) : {}])
      .then(([json, server, common, screenSource]) => {
        messages = json;
        addSource(server);
        addSource(common);
        addSource(screenSource);
        apply();
        const begin = () => { startSourceTranslation(); reveal(); };
        if (document.body) begin(); else document.addEventListener('DOMContentLoaded', begin, { once: true });
      });
  } else {
    ready = loadJson('ar.json').then((json) => { messages = json; apply(); });
  }

  // Creator credit, pinned to the bottom-left corner of every screen.
  const addCredit = () => {
    if (document.querySelector('.app-credit')) return;
    const credit = document.createElement('div');
    credit.className = 'app-credit';
    credit.setAttribute('translate', 'no');
    credit.setAttribute('dir', 'ltr');
    credit.textContent = 'Created by TR';
    document.body.append(credit);
  };
  if (document.body) addCredit(); else document.addEventListener('DOMContentLoaded', addCredit, { once: true });

  return { lang, t, tx, has, ready, initToggle };
})();
