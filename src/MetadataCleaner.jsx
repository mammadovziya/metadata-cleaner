import { useCallback, useEffect, useRef, useState } from 'react';
import { cleanFile, makeZip, formatBytes } from './metadata.js';
import { useI18n } from './i18n.jsx';
import './MetadataCleaner.css';

let nextId = 1;
const cleanName = (name, ext) => `${name.replace(/\.[^.]+$/, '') || 'file'}_clean.${ext}`;

const IMAGE_EXT = /\.(jpe?g|png|webp|heic|heif|avif|tiff?|bmp)$/i;
const DOC_EXT = /\.(pdf|docx|docm|xlsx|xlsm|pptx|pptm|odt|ods|odp|odg)$/i;
const ACCEPT = 'image/*,.heic,.heif,.pdf,.docx,.docm,.xlsx,.xlsm,.pptx,.pptm,.odt,.ods,.odp,.odg';
const isSupported = (f) => f.type.startsWith('image/') || f.type === 'application/pdf' || IMAGE_EXT.test(f.name) || DOC_EXT.test(f.name);

function triggerDownload(href, name) {
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export default function MetadataCleaner({ showHeader = true, active = true }) {
  const { t } = useI18n();
  const [items, setItems] = useState([]);
  const [opts, setOpts] = useState({ keepIcc: true, keepOrientation: true });
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);
  const dropRef = useRef(null);
  const urls = useRef(new Map()); // id -> [object URLs]
  const versions = useRef(new Map()); // id -> latest run, to drop stale results
  const queue = useRef(Promise.resolve()); // one file at a time keeps memory low

  const patch = (id, data) => setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...data } : it)));
  const revoke = (id) => {
    (urls.current.get(id) || []).forEach((u) => URL.revokeObjectURL(u));
    urls.current.delete(id);
  };

  const run = useCallback((id, file, o) => {
    const v = (versions.current.get(id) || 0) + 1;
    versions.current.set(id, v);
    queue.current = queue.current.then(async () => {
      if (versions.current.get(id) !== v) return;
      try {
        const result = await cleanFile(file, o);
        if (versions.current.get(id) !== v) return;
        revoke(id);
        const url = URL.createObjectURL(result.blob);
        const thumbUrl = result.thumbnail ? URL.createObjectURL(result.thumbnail) : null;
        urls.current.set(id, [url, thumbUrl].filter(Boolean));
        patch(id, { status: 'done', result, url, thumbUrl, error: null, errorCode: null });
      } catch (e) {
        if (versions.current.get(id) === v) patch(id, { status: 'error', error: e.message || String(e), errorCode: e.code || null });
      }
    });
  }, []);

  const addFiles = useCallback(
    (list) => {
      const files = Array.from(list || []).filter(isSupported);
      if (!files.length) return;
      const added = files.map((file) => ({ id: nextId++, file, status: 'working' }));
      setItems((prev) => [...prev, ...added]);
      added.forEach((it) => run(it.id, it.file, opts));
    },
    [opts, run],
  );

  useEffect(() => {
    if (!active) return undefined;
    const onPaste = (e) => addFiles(e.clipboardData?.files);
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [addFiles, active]);

  useEffect(() => () => urls.current.forEach((list) => list.forEach((u) => URL.revokeObjectURL(u))), []);

  const setOption = (key) => (e) => {
    const next = { ...opts, [key]: e.target.checked };
    setOpts(next);
    // Options only affect images; documents don't need re-processing.
    const images = items.filter((it) => !it.result?.document);
    const ids = new Set(images.map((it) => it.id));
    setItems((prev) => prev.map((it) => (ids.has(it.id) ? { ...it, status: 'working' } : it)));
    images.forEach((it) => run(it.id, it.file, next));
  };

  const remove = (id) => {
    versions.current.delete(id);
    revoke(id);
    setItems((prev) => prev.filter((it) => it.id !== id));
  };
  const clearAll = () => {
    items.forEach((it) => remove(it.id));
    dropRef.current?.focus(); // keep keyboard focus somewhere sensible
  };

  const done = items.filter((it) => it.status === 'done');
  const busy = items.some((it) => it.status === 'working');
  const aiCount = done.filter((it) => ['ai', 'ai-edit'].includes(it.result.ai?.verdict.level)).length;
  const gpsCount = done.filter((it) => it.result.gps && !it.result.gps.partial).length;

  const status = !items.length
    ? ''
    : busy
      ? t('statusWorking', { done: items.length - items.filter((it) => it.status === 'working').length, total: items.length })
      : t('statusDone', { n: done.length });

  const downloadAll = async () => {
    if (done.length === 1) return triggerDownload(done[0].url, cleanName(done[0].file.name, done[0].result.ext));
    const used = new Set();
    const files = await Promise.all(
      done.map(async (it) => {
        let name = cleanName(it.file.name, it.result.ext);
        for (let n = 2; used.has(name); n++) name = cleanName(`${it.file.name.replace(/\.[^.]+$/, '')}-${n}`, it.result.ext);
        used.add(name);
        return { name, data: new Uint8Array(await it.result.blob.arrayBuffer()) };
      }),
    );
    const url = URL.createObjectURL(makeZip(files));
    triggerDownload(url, 'cleaned-files.zip');
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const open = () => inputRef.current?.click();

  return (
    <div className="mc-root">
      {showHeader && (
        <header className="mc-header">
          <h1>{t('title')}</h1>
          <p>{t('lead')}</p>
        </header>
      )}

      <div
        ref={dropRef}
        className={`mc-drop${dragging ? ' is-dragging' : ''}`}
        role="button"
        tabIndex={0}
        aria-describedby="mc-drop-sub"
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
        }}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
      >
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <path d="M12 16V4m0 0-4 4m4-4 4 4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <p className="mc-drop-title">{t('dropTitle')}</p>
        <p className="mc-drop-sub" id="mc-drop-sub">{t('dropSub')}</p>
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          multiple
          hidden
          tabIndex={-1}
          onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
        />
      </div>

      <div className="mc-options">
        <label>
          <input type="checkbox" checked={opts.keepOrientation} onChange={setOption('keepOrientation')} />
          {t('keepOrientation')} <span>{t('keepOrientationHint')}</span>
        </label>
        <label>
          <input type="checkbox" checked={opts.keepIcc} onChange={setOption('keepIcc')} />
          {t('keepIcc')} <span>{t('keepIccHint')}</span>
        </label>
      </div>

      <p className="sr-only" role="status" aria-live="polite">{status}</p>

      {items.length > 0 && (
        <>
          <div className="mc-toolbar">
            <span>
              {t('processed', { done: done.length, total: items.length })}
              {aiCount > 0 && <> · <b className="mc-t-ai">{t('aiCount', { n: aiCount })}</b></>}
              {gpsCount > 0 && <> · <b className="mc-t-gps">{t('gpsCount', { n: gpsCount })}</b></>}
            </span>
            <div>
              <button type="button" className="mc-btn mc-btn-ghost" onClick={clearAll}>{t('clear')}</button>
              <button type="button" className="mc-btn" onClick={downloadAll} disabled={!done.length || busy}>
                {done.length > 1 ? t('downloadAll') : t('downloadOne')}
              </button>
            </div>
          </div>

          <ul className="mc-list">
            {items.map((it) => (
              <FileCard key={it.id} item={it} onRemove={() => remove(it.id)} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/* --------------------------------- pieces -------------------------------- */

const AI_ICONS = {
  ai: 'M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9zM18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z',
  'ai-edit': 'M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9zM18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z',
  likely: 'M12 9v4m0 4h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  unknown: 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3m.1 4h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
};
const STRENGTH_KEY = { strong: 'strStrong', medium: 'strMedium', weak: 'strWeak', camera: 'strCamera' };

/** Verdict text in the current language, falling back to the English text from metadata.js. */
function verdictText(t, verdict) {
  const k = verdict.key;
  if (!k) return { title: verdict.title, subtitle: verdict.subtitle };
  const titleKey = `vt_${k.replace(/Tool$|Empty$/, '')}`;
  return { title: t(titleKey), subtitle: t(`vs_${k}`, verdict.vars) };
}

function AiVerdict({ ai }) {
  const { t } = useI18n();
  const { verdict, evidence, prompt, model, seed } = ai;
  const { title, subtitle } = verdictText(t, verdict);
  return (
    <div className={`mc-ai mc-ai-${verdict.level}`}>
      <div className="mc-ai-head">
        <span className="mc-ai-icon">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={AI_ICONS[verdict.level]} />
          </svg>
        </span>
        <div className="mc-ai-text">
          <span className="mc-ai-kicker">{t('aiKicker')}</span>
          <strong>{title}</strong>
          <span>{subtitle}</span>
        </div>
      </div>

      {(prompt || model || seed) && (
        <dl className="mc-ai-meta">
          {prompt && (<><dt>{t('prompt')}</dt><dd>{prompt}</dd></>)}
          {model && (<><dt>{t('model')}</dt><dd>{model}</dd></>)}
          {seed && (<><dt>{t('seed')}</dt><dd>{seed}</dd></>)}
        </dl>
      )}

      <details className="mc-ai-why">
        <summary>{evidence.length ? t('why', { n: evidence.length }) : t('howThis')}</summary>
        {evidence.length > 0 && (
          <ul>
            {evidence.map((e, i) => (
              <li key={i}>
                <span className={`mc-str mc-str-${e.strength}`}>{t(STRENGTH_KEY[e.strength])}</span>
                <span lang="en">{e.text}</span>
              </li>
            ))}
          </ul>
        )}
        <p>{t('aiNote')}</p>
      </details>
    </div>
  );
}

function DocIcon({ ext }) {
  return (
    <span className="mc-doc" aria-hidden="true">
      <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
        <path d="M14 3v5h5" />
      </svg>
      <span>{ext.toUpperCase()}</span>
    </span>
  );
}

function FileCard({ item, onRemove }) {
  const { t } = useI18n();
  const { file, status, result, url, thumbUrl, error, errorCode } = item;
  const fieldCount = result ? result.findings.reduce((n, g) => n + Math.max(1, g.items.filter((r) => r.label !== 'Size').length), 0) : 0;
  const ext = file.name.match(/\.([a-z0-9]+)$/i)?.[1] || '';
  const isDoc = result?.document || DOC_EXT.test(file.name) || file.type === 'application/pdf';
  const keptLabels = result?.kept.map((k) => (/orientation/i.test(k) ? t('keptOrientation') : /color/i.test(k) ? t('keptColor') : k));
  const errorText = errorCode ? t(`err_${errorCode}`) : error;

  return (
    <li className="mc-card" aria-busy={status === 'working'}>
      <div className="mc-card-head">
        <div className="mc-thumb">
          {isDoc && status !== 'error' ? (
            status === 'working' ? <div className="mc-spinner" /> : <DocIcon ext={ext || 'doc'} />
          ) : url ? (
            <img src={url} alt="" loading="lazy" decoding="async" />
          ) : status === 'working' ? (
            <div className="mc-spinner" />
          ) : (
            <span className="mc-error" aria-hidden="true">!</span>
          )}
        </div>
        <div className="mc-head-text">
          <span className="mc-name" title={file.name}>{file.name}</span>
          {status === 'working' && <span className="mc-muted">{t('analyzing')}</span>}
          {status === 'error' && <span className="mc-error" role="alert">{errorText}</span>}
          {status === 'done' && (
            <span className="mc-muted">
              {result.format}
              {result.dims && ` · ${result.dims.w}×${result.dims.h}`} · {formatBytes(file.size)} → {formatBytes(result.blob.size)}
              {result.reencoded && ` · ${t('converted')}`}
            </span>
          )}
          {status === 'done' && (
            <div className="mc-actions">
              <a className="mc-btn mc-btn-sm" href={url} download={cleanName(file.name, result.ext)}>
                {t('downloadOne')}
              </a>
              <span className={`mc-chip ${fieldCount ? 'mc-chip-ok' : ''}`}>
                {fieldCount ? t('fieldsRemoved', { n: fieldCount }) : t('noMeta')}
              </span>
            </div>
          )}
        </div>
        <button type="button" className="mc-icon" onClick={onRemove} aria-label={t('remove', { name: file.name })}>
          <span aria-hidden="true">×</span>
        </button>
      </div>

      {status === 'done' && (
        <div className="mc-report">
          {result.ai && <AiVerdict ai={result.ai} />}

          {result.flags.length > 0 && (
            <div className="mc-flags-wrap">
              <h4 className="mc-h">{t('flagsTitle')}</h4>
              <ul className="mc-flags">
                {result.flags.map((f, i) => (
                  <li key={i} className={`mc-flag mc-flag-${f.level}`} title={f.detail}>
                    <span className="mc-dot" aria-hidden="true" />
                    <span className="mc-flag-label">{f.label}</span>
                    <span className="mc-flag-detail">{f.detail}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result.findings.length > 0 && (
            <details className="mc-details">
              <summary>{t('fullReport')} · {fieldCount}</summary>

              {result.gps && !result.gps.partial && (
                <div className="mc-group">
                  <h4>{t('gps')}</h4>
                  <table>
                    <tbody>
                      <tr>
                        <th scope="row">{t('coordinates')}</th>
                        <td>
                          <a href={`https://www.openstreetmap.org/?mlat=${result.gps.lat}&mlon=${result.gps.lon}#map=15/${result.gps.lat}/${result.gps.lon}`} target="_blank" rel="noreferrer noopener">
                            {result.gps.lat.toFixed(5)}, {result.gps.lon.toFixed(5)} <span aria-hidden="true">↗</span>
                          </a>
                        </td>
                      </tr>
                      {result.gps.alt != null && (<tr><th scope="row">{t('altitude')}</th><td>{Math.round(result.gps.alt)} m</td></tr>)}
                      {result.gps.time && (<tr><th scope="row">{t('gpsTime')}</th><td>{result.gps.time}</td></tr>)}
                      {result.gps.direction != null && (<tr><th scope="row">{t('facing')}</th><td>{result.gps.direction}°</td></tr>)}
                    </tbody>
                  </table>
                </div>
              )}

              {result.findings.map((g, i) => (
                <div className="mc-group" key={i}>
                  <h4>{g.name}</h4>
                  {g.items.length > 0 && (
                    <table>
                      <tbody>
                        {g.items.map((row, j) => (
                          <tr key={j}><th scope="row">{row.label}</th><td>{row.value}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ))}

              {thumbUrl && (
                <div className="mc-group">
                  <h4>{t('hiddenThumb')}</h4>
                  <p className="mc-muted">{t('hiddenThumbNote')}</p>
                  <img className="mc-hidden-thumb" src={thumbUrl} alt={t('hiddenThumb')} />
                </div>
              )}

              {keptLabels.length > 0 && <p className="mc-muted mc-kept">{t('keptNote', { list: keptLabels.join(', ') })}</p>}
            </details>
          )}
        </div>
      )}
    </li>
  );
}
