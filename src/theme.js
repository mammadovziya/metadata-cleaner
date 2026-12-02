import { useCallback, useEffect, useState } from 'react';

/*
 * Theme: 'system' follows the OS setting (prefers-color-scheme), or the user
 * can force 'light' / 'dark'. public/theme-init.js applies the saved choice
 * before first paint so there is no flash; this hook keeps it in sync.
 */
const KEY = 'theme';
const media = () => window.matchMedia('(prefers-color-scheme: dark)');

function read() {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch { /* storage blocked */ }
  return 'system';
}

function apply(choice) {
  const root = document.documentElement;
  if (choice === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', choice);
  const dark = choice === 'dark' || (choice === 'system' && media().matches);
  root.style.colorScheme = dark ? 'dark' : 'light';
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
    m.setAttribute('content', dark ? '#0d0f12' : '#f7f8fa');
    m.removeAttribute('media');
  });
}

export function useTheme() {
  const [theme, setThemeState] = useState(read);

  useEffect(() => {
    apply(theme);
    if (theme !== 'system') return undefined;
    const mq = media();
    const onChange = () => apply('system');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [theme]);

  const setTheme = useCallback((choice) => {
    try {
      if (choice === 'system') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, choice);
    } catch { /* ignore */ }
    setThemeState(choice);
  }, []);

  return [theme, setTheme];
}
