/**
 * i18n — mirrors apps/web/assets/js/i18n.js behaviour:
 * - lang from localStorage (`en` or default `ar`)
 * - sets documentElement lang + dir
 * - t(key, vars) with {name} interpolation
 * - has(key)
 * - loads the same JSON files the legacy app uses
 */

export type Lang = 'ar' | 'en';
export type Messages = Record<string, string>;

const STORAGE_KEY = 'lang';

export function detectLang(): Lang {
  if (typeof localStorage === 'undefined') return 'ar';
  return localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'ar';
}

export function applyDocumentLang(lang: Lang): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.lang = lang;
  root.dir = lang === 'ar' ? 'rtl' : 'ltr';
}

function interpolate(template: string, vars: Record<string, string | number | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = vars[name];
    return value == null ? '' : String(value);
  });
}

export type I18n = {
  lang: Lang;
  t: (key: string, vars?: Record<string, string | number | undefined>) => string;
  has: (key: string) => boolean;
  ready: Promise<void>;
  setMessages: (messages: Messages) => void;
  /** Apply data-i18n / data-i18n-placeholder attributes (legacy parity). */
  apply: (root?: ParentNode) => void;
  /** Persist the other language and reload (legacy toggle behaviour). */
  toggleAndReload: () => void;
  /** Label for a language toggle button. */
  toggleLabel: () => string;
};

/**
 * Create an i18n instance. Pass `messages` to skip network (tests), or a `load`
 * function; default load fetches `/i18n/{lang}.json` (same URL as legacy screens).
 */
export function createI18n(options: {
  lang?: Lang;
  messages?: Messages;
  load?: (lang: Lang) => Promise<Messages>;
} = {}): I18n {
  const lang = options.lang ?? detectLang();
  applyDocumentLang(lang);

  let messages: Messages = options.messages ?? {};

  const defaultLoad = async (l: Lang): Promise<Messages> => {
    const res = await fetch(`/i18n/${l}.json`);
    if (!res.ok) throw new Error(`Failed to load i18n/${l}.json`);
    return (await res.json()) as Messages;
  };

  const load = options.load ?? defaultLoad;

  const t = (key: string, vars: Record<string, string | number | undefined> = {}): string => {
    const template = messages[key] ?? key;
    return interpolate(template, vars);
  };

  const has = (key: string): boolean => key in messages;

  const apply = (root: ParentNode = document): void => {
    root.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
      const key = el.dataset.i18n;
      if (key) el.textContent = t(key);
    });
    root.querySelectorAll<HTMLElement>('[data-i18n-placeholder]').forEach((el) => {
      const key = el.dataset.i18nPlaceholder;
      if (!key) return;
      const text = t(key);
      if ('placeholder' in el) (el as HTMLInputElement).placeholder = text;
      el.setAttribute('aria-label', text);
    });
  };

  const ready =
    options.messages != null
      ? Promise.resolve()
      : load(lang)
          .then((json) => {
            messages = json;
            if (typeof document !== 'undefined') apply(document);
          })
          .catch(() => {
            /* keep empty messages; keys will show as-is */
          });

  return {
    lang,
    t,
    has,
    ready,
    setMessages(next) {
      messages = next;
    },
    apply,
    toggleAndReload() {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, lang === 'ar' ? 'en' : 'ar');
      }
      if (typeof location !== 'undefined') location.reload();
    },
    toggleLabel() {
      return lang === 'ar' ? 'English' : 'العربية';
    }
  };
}

/** Module-level singleton for screens that prefer a shared instance. */
let shared: I18n | null = null;

export function getI18n(options?: Parameters<typeof createI18n>[0]): I18n {
  if (!shared) shared = createI18n(options);
  return shared;
}

/** Test helper: drop the singleton. */
export function resetI18n(): void {
  shared = null;
}
