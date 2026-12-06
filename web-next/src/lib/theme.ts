export type Theme = 'light' | 'dark';

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}

export function initTheme(): Theme {
  const saved = (localStorage.getItem('theme') as Theme | null) || 'light';
  applyTheme(saved);
  return saved;
}

export function toggleTheme(): Theme {
  const next: Theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', next);
  applyTheme(next);
  return next;
}
