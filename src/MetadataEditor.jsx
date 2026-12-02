import { useEffect, useRef, useState } from 'react';
import { cleanFile, writeMetadata, formatBytes } from './metadata.js';
import './MetadataCleaner.css';

const EMPTY = { title: '', description: '', author: '', copyright: '', keywords: '', dateTaken: '', lat: '', lon: '', aiSource: '', aiTool: '' };
const LABELS = { title: 'Title', description: 'Description', keywords: 'Keywords', author: 'Author', copyright: 'Copyright', dateTaken: 'Date taken', location: 'Location', ai: 'AI check' };
const editedName = (name) => name.replace(/(\.[^.]+)?$/, (ext) => `_edited${ext || '.jpg'}`);

export default function MetadataEditor({ active = true }) {
  const [file, setFile] = useState(null);
  const [info, setInfo] = useState(null); // analysis of the original
  const [fields, setFields] = useState(EMPTY);
  const [status, setStatus] = useState('idle'); // idle | loading | ready | saving | saved | error
  const [error, setError] = useState('');
  const [output, setOutput] = useState(null); // {url, size, check}
  const [dragging, setDragging] = useState(false);
  const [locating, setLocating] = useState(false);
  const inputRef = useRef(null);
  const previewUrl = useRef(null);

  const revokeOutput = () => output && URL.revokeObjectURL(output.url);
  useEffect(() => () => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
  }, []);

  const load = async (f) => {
    if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type) && !/\.(jpe?g|png|webp)$/i.test(f.name)) {
      setError('The editor supports JPEG, PNG and WebP images.');
      setStatus('error');
      return;
    }
    revokeOutput();
    setOutput(null);
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = URL.createObjectURL(f);
    setFile(f);
    setStatus('loading');
    setError('');
    try {
      const r = await cleanFile(f);
      setInfo(r);
      setFields({ ...EMPTY, ...r.current });
      setStatus('ready');
    } catch (e) {
      setError(e.message || String(e));
      setStatus('error');
    }
  };

  useEffect(() => {
    if (!active) return undefined;
    const onPaste = (e) => e.clipboardData?.files?.[0] && load(e.clipboardData.files[0]);
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  const set = (key) => (e) => {
    let v = e.target.value;
    // Allow pasting "lat, lon" into either coordinate box
    if ((key === 'lat' || key === 'lon') && /^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/.test(v)) {
      const [lat, lon] = v.split(',').map((x) => x.trim());
      setFields((p) => ({ ...p, lat, lon }));
      return;
    }
    setFields((p) => ({ ...p, [key]: v }));
    if (status === 'saved') setStatus('ready');
  };

  const useMyLocation = () => {
    if (!navigator.geolocation) return setError('Your browser does not support location.');
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setFields((p) => ({ ...p, lat: pos.coords.latitude.toFixed(6), lon: pos.coords.longitude.toFixed(6) }));
        setLocating(false);
      },
      () => {
        setError('Could not get your location. Check the browser permission.');
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  const save = async () => {
    setStatus('saving');
    setError('');
    try {
      const blob = await writeMetadata(file, fields);
      const check = await cleanFile(new File([blob], file.name, { type: blob.type })); // read it back
      revokeOutput();
      const url = URL.createObjectURL(blob);
      setOutput({ url, size: blob.size, check });
      setStatus('saved');
      const a = document.createElement('a');
      a.href = url;
      a.download = editedName(file.name);
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      setError(e.message || String(e));
      setStatus('ready');
    }
  };

  const reset = () => {
    revokeOutput();
    setOutput(null);
    setFile(null);
    setInfo(null);
    setFields(EMPTY);
    setStatus('idle');
    setError('');
  };

  const latOk = fields.lat !== '' && fields.lon !== '' && !isNaN(+fields.lat) && !isNaN(+fields.lon);
  const year = new Date().getFullYear();

  if (!file) {
    return (
      <div className="mc-root">
        <div
          className={`mc-drop${dragging ? ' is-dragging' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && inputRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); load(e.dataTransfer.files[0]); }}
        >
          <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
            <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <p className="mc-drop-title">Drop an image to edit its metadata</p>
          <p className="mc-drop-sub">Or click to choose, or paste · JPEG, PNG and WebP · lossless</p>
          <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { load(e.target.files[0]); e.target.value = ''; }} />
        </div>
        {error && <p className="mc-error me-msg">{error}</p>}
      </div>
    );
  }

  return (
    <div className="mc-root">
      <div className="me-layout">
        <aside className="me-side">
          <div className="me-preview">
            <img src={previewUrl.current} alt="" />
          </div>
          <p className="mc-name" title={file.name}>{file.name}</p>
          <p className="mc-muted">
            {info ? `${info.format}${info.dims ? ` · ${info.dims.w}×${info.dims.h}` : ''} · ` : ''}
            {formatBytes(file.size)}
          </p>
          {info && (
            <p className="mc-muted">
              {info.findings.length ? `${info.findings.length} metadata block${info.findings.length > 1 ? 's' : ''} found.` : 'No existing metadata.'}{' '}
              Existing values are pre-filled.
            </p>
          )}
          <button className="mc-btn mc-btn-ghost me-full" onClick={reset}>Choose another image</button>
        </aside>

        <form className="me-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
          {status === 'loading' && <p className="mc-muted">Reading metadata…</p>}

          <fieldset>
            <legend>Description</legend>
            <label className="me-field">
              <span>Title</span>
              <input value={fields.title} onChange={set('title')} placeholder="Sunset over Arthur’s Seat" maxLength={300} />
            </label>
            <label className="me-field">
              <span>Caption / description</span>
              <textarea value={fields.description} onChange={set('description')} rows={3} placeholder="What’s in the image" maxLength={2000} />
            </label>
            <label className="me-field">
              <span>Keywords <em>comma separated</em></span>
              <input value={fields.keywords} onChange={set('keywords')} placeholder="edinburgh, sunset, hills" maxLength={1000} />
            </label>
          </fieldset>

          <fieldset>
            <legend>Ownership</legend>
            <div className="me-row">
              <label className="me-field">
                <span>Author / creator</span>
                <input value={fields.author} onChange={set('author')} placeholder="Your name" maxLength={200} />
              </label>
              <label className="me-field">
                <span>
                  Copyright
                  {fields.author && !fields.copyright && (
                    <button type="button" className="me-link" onClick={() => setFields((p) => ({ ...p, copyright: `© ${year} ${p.author}` }))}>
                      Use “© {year} {fields.author}”
                    </button>
                  )}
                </span>
                <input value={fields.copyright} onChange={set('copyright')} placeholder={`© ${year} Your name`} maxLength={300} />
              </label>
            </div>
          </fieldset>

          <fieldset>
            <legend>Date &amp; location</legend>
            <label className="me-field">
              <span>Date taken</span>
              <input type="datetime-local" step="1" value={fields.dateTaken} onChange={set('dateTaken')} />
            </label>
            <div className="me-row">
              <label className="me-field">
                <span>Latitude</span>
                <input inputMode="decimal" value={fields.lat} onChange={set('lat')} placeholder="55.953251" />
              </label>
              <label className="me-field">
                <span>Longitude</span>
                <input inputMode="decimal" value={fields.lon} onChange={set('lon')} placeholder="-3.188267" />
              </label>
            </div>
            <div className="me-inline">
              <button type="button" className="mc-btn mc-btn-ghost mc-btn-sm" onClick={useMyLocation} disabled={locating}>
                {locating ? 'Locating…' : 'Use my current location'}
              </button>
              {latOk && (
                <a className="me-link" href={`https://www.openstreetmap.org/?mlat=${fields.lat}&mlon=${fields.lon}#map=15/${fields.lat}/${fields.lon}`} target="_blank" rel="noreferrer noopener">
                  Check on map ↗
                </a>
              )}
              {(fields.lat || fields.lon) && (
                <button type="button" className="me-link" onClick={() => setFields((p) => ({ ...p, lat: '', lon: '' }))}>Remove location</button>
              )}
            </div>
            <p className="me-hint">Tip: paste “lat, lon” from a map into either box.</p>
          </fieldset>

          <fieldset>
            <legend>AI disclosure</legend>
            <label className="me-field">
              <span>Was AI used to make this image?</span>
              <select value={fields.aiSource} onChange={set('aiSource')}>
                <option value="">Not specified</option>
                <option value="ai">Yes, generated with AI</option>
                <option value="ai-edit">Yes, edited with AI</option>
              </select>
            </label>
            {fields.aiSource && (
              <label className="me-field">
                <span>AI tool <em>optional</em></span>
                <input value={fields.aiTool} onChange={set('aiTool')} placeholder="e.g. Midjourney, Adobe Firefly" maxLength={200} />
              </label>
            )}
            {info && ['ai', 'ai-edit'].includes(info.ai.verdict.level) && (
              <p className="me-hint">AI markers were found in the original, so this is pre-filled.</p>
            )}
          </fieldset>

          <div className="me-note">
            Everything else is removed, including camera details, serial numbers, software, thumbnails and C2PA data.
            Orientation and color profile are kept. Camera and capture settings can’t be edited.
          </div>

          {error && <p className="mc-error me-msg">{error}</p>}

          <div className="me-actions">
            <button type="submit" className="mc-btn" disabled={status === 'loading' || status === 'saving'}>
              {status === 'saving' ? 'Saving…' : 'Save & download'}
            </button>
            <button type="button" className="mc-btn mc-btn-ghost" onClick={() => setFields(EMPTY)}>Clear all fields</button>
          </div>

          {output && status === 'saved' && (
            <div className="me-done">
              <strong>Saved: {editedName(file.name)}</strong> · {formatBytes(output.size)}
              <p className="mc-muted">Read back from the new file:</p>
              <div className="mc-group">
                <table>
                  <tbody>
                    {Object.entries(LABELS).map(([k, label]) => {
                      const v = k === 'location' ? (output.check.current.lat ? `${output.check.current.lat}, ${output.check.current.lon}` : '') : k === 'ai' ? output.check.ai.verdict.title : output.check.current[k];
                      return v ? (<tr key={k}><th>{label}</th><td>{k === 'dateTaken' ? v.replace('T', ' ') : v}</td></tr>) : null;
                    })}
                  </tbody>
                </table>
              </div>
              <a className="me-link" href={output.url} download={editedName(file.name)}>Download again</a>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
