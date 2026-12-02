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

const urlLang = () => {
  const q = new URLSearchParams(window.location.search).get('lang');
  return q && supported.has(q) ? q : null;
};

/** ?lang= in the URL first (shareable, crawlable), then the saved choice, then the browser's languages, then English. */
export function detectLanguage() {
  const fromUrl = urlLang();
  if (fromUrl) return fromUrl;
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

const OG_LOCALE = {
  en: 'en_US', es: 'es_ES', fr: 'fr_FR', de: 'de_DE', pt: 'pt_BR', it: 'it_IT', ru: 'ru_RU', uk: 'uk_UA', pl: 'pl_PL', tr: 'tr_TR', az: 'az_AZ',
  ar: 'ar_AR', fa: 'fa_IR', ur: 'ur_PK', hi: 'hi_IN', bn: 'bn_BD', zh: 'zh_CN', ja: 'ja_JP', ko: 'ko_KR', vi: 'vi_VN', id: 'id_ID',
};

/** Keep canonical / og:url / og:locale in step with the language shown (each language has its own ?lang= URL). */
function updateSeo(lang) {
  const canonical = document.querySelector('link[rel="canonical"]');
  if (!canonical) return; // embedded somewhere else: leave the host page alone
  const url = new URL(canonical.href);
  url.search = urlLang() && lang !== 'en' ? `?lang=${lang}` : '';
  canonical.href = url.href;
  document.querySelector('meta[property="og:url"]')?.setAttribute('content', url.href);
  document.querySelector('meta[property="og:locale"]')?.setAttribute('content', OG_LOCALE[lang] || 'en_US');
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
    updateSeo(lang);
  }, [lang, dir]);

  const setLang = useCallback((code) => {
    if (!supported.has(code)) return;
    try { localStorage.setItem(STORAGE_KEY, code); } catch { /* ignore */ }
    // Reflect the choice in the URL so it can be shared and matches the hreflang links.
    const url = new URL(window.location.href);
    if (code === 'en') url.searchParams.delete('lang');
    else url.searchParams.set('lang', code);
    history.replaceState(history.state, '', url);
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
