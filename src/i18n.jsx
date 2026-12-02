import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import en from './locales/en.js';

/** Supported languages, shown by their own name. English is bundled; the rest load on demand. */
export const LANGS = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
  { code: 'pt', name: 'Português' },
  { code: 'it', name: 'Italiano' },
  { code: 'ru', name: 'Русский' },
  { code: 'uk', name: 'Українська' },
  { code: 'pl', name: 'Polski' },
  { code: 'tr', name: 'Türkçe' },
  { code: 'az', name: 'Azərbaycanca' },
  { code: 'ar', name: 'العربية', dir: 'rtl' },
  { code: 'fa', name: 'فارسی', dir: 'rtl' },
  { code: 'ur', name: 'اردو', dir: 'rtl' },
  { code: 'hi', name: 'हिन्दी' },
  { code: 'bn', name: 'বাংলা' },
  { code: 'zh', name: '中文（简体）' },
  { code: 'ja', name: '日本語' },
  { code: 'ko', name: '한국어' },
  { code: 'vi', name: 'Tiếng Việt' },
  { code: 'id', name: 'Bahasa Indonesia' },
];

// Vite turns this into one small chunk per language.
const load = (code) => (code === 'en' ? Promise.resolve(en) : import(`./locales/${code}.js`).then((m) => m.default));

const STORAGE_KEY = 'lang';
const supported = new Set(LANGS.map((l) => l.code));

/** Saved choice first, then the browser's preferred languages, then English. */
export function detectLanguage() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && supported.has(saved)) return saved;
  } catch { /* storage blocked */ }
  for (const tag of navigator.languages || [navigator.language || 'en']) {
    const base = tag.toLowerCase().split('-')[0];
    if (supported.has(base)) return base;
  }
  return 'en';
}

const format = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : s);
const fallbackT = (key, vars) => format(en[key] ?? key, vars);

const I18nContext = createContext({ lang: 'en', dir: 'ltr', t: fallbackT, setLang: () => {} });

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(detectLanguage);
  const [messages, setMessages] = useState(lang === 'en' ? en : null);

  useEffect(() => {
    let alive = true;
    load(lang)
      .then((m) => alive && setMessages(m))
      .catch(() => alive && setMessages(en));
    return () => { alive = false; };
  }, [lang]);

  const dir = LANGS.find((l) => l.code === lang)?.dir || 'ltr';
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }, [lang, dir]);

  const setLang = useCallback((code) => {
    if (!supported.has(code)) return;
    try { localStorage.setItem(STORAGE_KEY, code); } catch { /* ignore */ }
    setLangState(code);
  }, []);

  const value = useMemo(() => {
    const t = (key, vars) => format(messages?.[key] ?? en[key] ?? key, vars);
    return { lang, dir, t, setLang };
  }, [lang, dir, messages, setLang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** Works without a provider too (falls back to English), so the tool can be embedded on its own. */
export const useI18n = () => useContext(I18nContext);
