import { useEffect, useState } from 'react';
import MetadataCleaner from './MetadataCleaner.jsx';
import MetadataEditor from './MetadataEditor.jsx';
import { LANGS, useI18n } from './i18n.jsx';
import { useTheme } from './theme.js';
import './App.css';

// Adjust these to match your main site.
const SITE_URL = 'https://ziyamammadov.me';
const TOOLS_URL = 'https://ziyamammadov.me/tools';
const SITE_NAME = 'Ziya Mammadov';
// Public repository for the "Open source" links. Leave empty to show the badge without a link.
const REPO_URL = '';

function Icon({ d, size = 20 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

const ICONS = [
  'M12 21s-7-6.1-7-11.5A7 7 0 0 1 19 9.5C19 14.9 12 21 12 21zm0-9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  'M4 8h3l2-3h6l2 3h3v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  'M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4',
  'M16 19v-1a4 4 0 0 0-8 0v1M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  'M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6zm9 2a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
];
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
        <MetadataEditor active={tab === 'editor'} />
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
  const { t } = useI18n();
  const year = new Date().getFullYear();
  useEffect(() => {
    document.title = `${t('title')} · ${SITE_NAME}`;
  }, [t]);
  const steps = [1, 2, 3].map((n) => ({ title: t(`s${n}t`), text: t(`s${n}`) }));
  const removed = [1, 2, 3, 4, 5, 6].map((n) => ({ title: t(`r${n}t`), text: t(`r${n}`) }));
  const signals = [1, 2, 3, 4].map((n) => ({ title: t(`a${n}t`), text: t(`a${n}`) }));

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

        <section className="container section" aria-labelledby="how">
          <h2 id="how">{t('howTitle')}</h2>
          <ol className="steps">
            {steps.map((s, i) => (
              <li key={i}>
                <span className="step-num" aria-hidden="true">{i + 1}</span>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="container section" aria-labelledby="removed">
          <h2 id="removed">{t('removedTitle')}</h2>
          <ul className="grid">
            {removed.map((r, i) => (
              <li className="feature" key={i}>
                <span className="feature-icon"><Icon d={ICONS[i]} /></span>
                <h3>{r.title}</h3>
                <p>{r.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="container section" aria-labelledby="ai">
          <h2 id="ai">{t('aiTitle')}</h2>
          <p className="section-sub">{t('aiSub')}</p>
          <ul className="grid grid-2">
            {signals.map((s, i) => (
              <li className="feature" key={i}>
                <span className="feature-icon feature-icon-ai"><Icon d={SPARK} /></span>
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </li>
            ))}
          </ul>
          <ul className="legend">
            <li><i className="lg lg-ai" aria-hidden="true" />{t('legAi')}</li>
            <li><i className="lg lg-likely" aria-hidden="true" />{t('legLikely')}</li>
            <li><i className="lg lg-camera" aria-hidden="true" />{t('legCamera')}</li>
            <li><i className="lg lg-unknown" aria-hidden="true" />{t('legNone')}</li>
          </ul>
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
