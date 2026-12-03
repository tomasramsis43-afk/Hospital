const i18n = (() => {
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

  const ready = fetch(`../../i18n/${lang}.json`)
    .then((res) => res.json())
    .then((json) => { messages = json; apply(); });

  return { lang, t, has, ready, initToggle };
})();
