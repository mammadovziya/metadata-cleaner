import { lazy, Suspense, useEffect, useState } from 'react';
import MetadataCleaner from './MetadataCleaner.jsx';

// The editor is only downloaded the first time its tab is opened.
const MetadataEditor = lazy(() => import('./MetadataEditor.jsx'));
import { LANGS, useI18n } from './i18n.jsx';
import { useTheme } from './theme.js';
import './App.css';

// Adjust these to match your main site.
const SITE_URL = 'https://ziyamammadov.me';
const TOOLS_URL = 'https://ziyamammadov.me/tools';
const SITE_NAME = 'Ziya Mammadov';
// Public repository for the "Open source" links. Leave empty to show the badge without a link.
const REPO_URL = '';
// Captured once from index.html so switching back to English restores them.
const SEO_DEFAULTS = {
  title: document.title,
  description: document.querySelector('meta[name="description"]')?.getAttribute('content') || '',
};

function Icon({ d, size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

const SPARK = 'M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z';
const CODE = 'M8 7l-5 5 5 5M16 7l5 5-5 5';

const THEMES = [
  { id: 'light', key: 'themeLight', d: 'M12 4V2m0 20v-2m8-8h2M2 12h2m13.7-5.7 1.4-1.4M4.9 19.1l1.4-1.4m0-11.4L4.9 4.9m14.2 14.2-1.4-1.4M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z' },
  { id: 'system', key: 'themeSystem', d: 'M4 5h16v11H4zM8 20h8M12 16v4' },
  { id: 'dark', key: 'themeDark', d: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z' },
];

function ThemeSwitch() {
  const { t } = useI18n();
  const [theme, setTheme] = useTheme();
  return (
    <div className="seg" role="group" aria-label={t('theme')}>
      {THEMES.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={theme === o.id}
          aria-label={t(o.key)}
          title={t(o.key)}
          onClick={() => setTheme(o.id)}
        >
          <Icon d={o.d} size={16} />
        </button>
      ))}
    </div>
  );
}

const TABS = [
  { id: 'clean', hash: '', key: 'tabClean' },
  { id: 'editor', hash: '#editor', key: 'tabEdit' },
];
const tabFromHash = () => (window.location.hash === '#editor' ? 'editor' : 'clean');

/** Clean / Edit tabs, kept in sync with the URL hash (#editor). Both panels stay mounted to keep their state. */
function ToolTabs() {
  const { t } = useI18n();
  const [tab, setTab] = useState(tabFromHash);
  const [editorOpened, setEditorOpened] = useState(tab === 'editor');
  useEffect(() => { if (tab === 'editor') setEditorOpened(true); }, [tab]);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const select = (id, focus) => {
    setTab(id);
    const { hash } = TABS.find((x) => x.id === id);
    history.replaceState(null, '', hash || window.location.pathname + window.location.search);
    if (focus) document.getElementById(`tab-${id}`)?.focus();
  };
  const onKeyDown = (e) => {
    const i = TABS.findIndex((x) => x.id === tab);
    const rtl = document.documentElement.dir === 'rtl';
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[e.key];
    if (step) { e.preventDefault(); select(TABS[(i + step + TABS.length) % TABS.length].id, true); }
    if (e.key === 'Home') { e.preventDefault(); select(TABS[0].id, true); }
    if (e.key === 'End') { e.preventDefault(); select(TABS[TABS.length - 1].id, true); }
  };

  return (
    <>
      <div className="tabs" role="tablist" aria-label={t('tabsLabel')} onKeyDown={onKeyDown}>
        {TABS.map((x) => (
          <button
            key={x.id}
            id={`tab-${x.id}`}
            type="button"
            role="tab"
            aria-selected={tab === x.id}
            aria-controls={`panel-${x.id}`}
            tabIndex={tab === x.id ? 0 : -1}
            onClick={() => select(x.id)}
          >
            {t(x.key)}
          </button>
        ))}
      </div>
      <div id="panel-clean" role="tabpanel" aria-labelledby="tab-clean" hidden={tab !== 'clean'}>
        <MetadataCleaner showHeader={false} active={tab === 'clean'} />
      </div>
      <div id="panel-editor" role="tabpanel" aria-labelledby="tab-editor" hidden={tab !== 'editor'}>
        {editorOpened && (
          <Suspense fallback={<div className="mc-root"><div className="mc-spinner" role="status" aria-label="Loading" /></div>}>
            <MetadataEditor active={tab === 'editor'} />
          </Suspense>
        )}
      </div>
    </>
  );
}

function LanguagePicker() {
  const { t, lang, setLang } = useI18n();
  return (
    <label className="lang">
      <span className="sr-only">{t('language')}</span>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z" />
      </svg>
      <select value={lang} onChange={(e) => setLang(e.target.value)}>
        {LANGS.map((l) => (
          <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>
        ))}
      </select>
    </label>
  );
}

export default function App() {
  const { t, lang } = useI18n();
  const year = new Date().getFullYear();
  useEffect(() => {
    // English keeps the keyword-tuned title/description from index.html; other languages get translated ones.
    const desc = document.querySelector('meta[name="description"]');
    if (lang === 'en') {
      document.title = SEO_DEFAULTS.title;
      desc?.setAttribute('content', SEO_DEFAULTS.description);
    } else {
      document.title = `${t('title')} · ${SITE_NAME}`;
      desc?.setAttribute('content', t('lead'));
    }
  }, [t, lang]);

  return (
    <div className="site">
      <a className="skip-link" href="#main">{t('skip')}</a>

      <header className="site-header">
        <div className="container site-header-inner">
          <nav className="crumbs" aria-label="Site">
            <a className="brand" href={SITE_URL}>ziya mammadov</a>
            <span className="crumb-sep" aria-hidden="true">/</span>
            <a className="crumb" href={TOOLS_URL}>{t('tools')}</a>
          </nav>
          <div className="header-tools">
            <LanguagePicker />
            <ThemeSwitch />
          </div>
        </div>
      </header>

      <main id="main" tabIndex={-1}>
        <section className="hero" aria-labelledby="page-title">
          <div className="container">
            <h1 id="page-title">{t('title')}</h1>
            <p className="lead">{t('lead')}</p>
            <ul className="badges">
              <li><Icon d="M12 3l7 3v6c0 4.5-3 7.7-7 9-4-1.3-7-4.5-7-9V6z" /> {t('badgeLocal')}</li>
              <li><Icon d={SPARK} /> {t('badgeAi')}</li>
              <li><Icon d="M5 12l4 4L19 6" /> {t('badgeSignup')}</li>
              <li>
                {REPO_URL ? (
                  <a href={REPO_URL} target="_blank" rel="noreferrer noopener"><Icon d={CODE} /> {t('badgeOpen')}</a>
                ) : (
                  <><Icon d={CODE} /> {t('badgeOpen')}</>
                )}
              </li>
            </ul>
          </div>
        </section>

        <section className="container tool-section" aria-label={t('toolLabel')}>
          <div className="tool-card">
            <ToolTabs />
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="container site-footer-inner">
          <span>© {year} {SITE_NAME} · {t('footerOpen')}</span>
          <nav aria-label="Footer">
            {REPO_URL && <a href={REPO_URL} target="_blank" rel="noreferrer noopener">{t('footerSource')}</a>}
            <a href={SITE_URL}>ziyamammadov.me</a>
            <a href={TOOLS_URL}>{t('allTools')}</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
