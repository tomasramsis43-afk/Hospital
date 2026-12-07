export type Lang = 'ar' | 'en';
type Messages = Record<string, string>;

export interface I18n {
  readonly lang: Lang;
  t(key: string, vars?: Record<string, string | number>): string;
  has(key: string): boolean;
  /** Resolves once the message file for `lang` is loaded. */
  readonly ready: Promise<void>;
  /** Switch language: stored in localStorage('lang') like the legacy screens, then reload. */
  toggle(): void;
}

interface Deps {
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  root?: HTMLElement;
  fetchFn?: typeof fetch;
  reload?: () => void;
}

/**
 * Port of apps/web/assets/js/i18n.js. Same storage key, same {var} interpolation, same message files
 * (apps/web/i18n/{ar,en}.json, served at /i18n/<lang>.json).
 */
export function createI18n({
  storage = localStorage,
  root = document.documentElement,
  fetchFn = (...args) => fetch(...args),
  reload = () => location.reload()
}: Deps = {}): I18n {
  const lang: Lang = storage.getItem('lang') === 'en' ? 'en' : 'ar';
  root.lang = lang;
  root.dir = lang === 'ar' ? 'rtl' : 'ltr';
  let messages: Messages = {};

  const ready = fetchFn(`/i18n/${lang}.json`)
    .then((res) => res.json())
    .then((json: Messages) => { messages = json; })
    .catch(() => { /* keys are shown as-is when the file cannot be loaded */ });

  return {
    lang,
    ready,
    t: (key, vars = {}) => (messages[key] || key).replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? '')),
    has: (key) => key in messages,
    toggle: () => {
      storage.setItem('lang', lang === 'ar' ? 'en' : 'ar');
      reload();
    }
  };
}

let current: I18n | null = null;

/** Call once per screen entry (before rendering). Returns the instance so callers can await `ready`. */
export function initI18n(deps?: Deps): I18n {
  current = createI18n(deps);
  return current;
}

export function getI18n(): I18n | null {
  return current;
}

/** Translate with a fallback, usable before initI18n() (returns the fallback then). Mirrors `translate` in api.js. */
export function translate(key: string, fallback: string): string {
  return current ? current.t(key) : fallback;
}
