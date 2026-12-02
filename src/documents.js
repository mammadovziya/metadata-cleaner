/*
 * Document metadata cleaner — PDF, Office Open XML (DOCX/XLSX/PPTX) and
 * OpenDocument (ODT/ODS/ODP). Zero dependencies.
 *
 * PDF: metadata is blanked IN PLACE (same byte length), so the cross-reference
 * table stays valid and page content is never touched. Every revision is
 * cleaned, including Info dictionaries left behind by incremental saves.
 *
 * Office / OpenDocument: the ZIP is rewritten. Untouched parts are copied
 * byte for byte; only the property files and author attributes change.
 */
import {
  codedError, crc32, deflate, inflate, readZip, requireStreams,
  truncate, unescapeXml, utf8, writeZip, xmpSummary, zipEntryBytes,
} from './common.js';

/* ---------------------------------- PDF ---------------------------------- */

const latin1 = new TextDecoder('latin1'); // 1 char per byte, so string offsets = byte offsets
const isWs = (c) => c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;

function skipWs(s, i) {
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (c === 37) while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++; // % comment
    else if (isWs(c)) i++;
    else break;
  }
  return i;
}
function stringEnd(s, i) {
  for (let d = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === '(') d++;
    else if (c === ')' && --d === 0) return i + 1;
  }
  return s.length;
}
/** s[i] must be "<<"; returns index just past the matching ">>", or -1. */
function dictEnd(s, i) {
  let depth = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '<' && s[i + 1] === '<') { depth++; i += 2; }
    else if (c === '>' && s[i + 1] === '>') { i += 2; if (--depth === 0) return i; }
    else if (c === '(') i = stringEnd(s, i);
    else if (c === '<') { const j = s.indexOf('>', i); if (j < 0) return -1; i = j + 1; }
    else if (c === '%') i = skipWs(s, i);
    else i++;
  }
  return -1;
}

function pdfStringBytes(raw) {
  // raw is the literal string including its parentheses
  const out = [];
  for (let i = 1; i < raw.length - 1; i++) {
    let c = raw.charCodeAt(i);
    if (c !== 92) { out.push(c & 0xff); continue; }
    const n = raw[++i];
    const map = { n: 10, r: 13, t: 9, b: 8, f: 12 };
    if (n in map) out.push(map[n]);
    else if (n === '\r') { if (raw[i + 1] === '\n') i++; }
    else if (n === '\n') { /* line continuation */ }
    else if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(raw[i + 1])) oct += raw[++i];
      out.push(parseInt(oct, 8) & 0xff);
    } else out.push(n.charCodeAt(0));
  }
  return new Uint8Array(out);
}
function decodePdfText(bytes) {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return utf8.decode(bytes.subarray(3));
  return latin1.decode(bytes);
}
function pdfDate(v) {
  const m = v.match(/^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?/);
  if (!m) return v;
  return `${m[1]}-${m[2] || '01'}-${m[3] || '01'}${m[4] ? ` ${m[4]}:${m[5] || '00'}` : ''}`;
}
const INFO_LABELS = {
  Title: 'Title', Author: 'Author', Subject: 'Subject', Keywords: 'Keywords',
  Creator: 'Created with', Producer: 'PDF producer', CreationDate: 'Created', ModDate: 'Modified',
};

/** Read the string entries of a PDF dictionary (s[start..end] is "<< ... >>"). */
function readInfo(s, start, end) {
  const items = [];
  let i = start + 2;
  while (i < end - 2) {
    i = skipWs(s, i);
    if (s[i] !== '/') { i++; continue; }
    let j = i + 1;
    while (j < end && !/[\s/<>()[\]{}%]/.test(s[j])) j++;
    const key = s.slice(i + 1, j).replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
    i = skipWs(s, j);
    let value = null;
    if (s[i] === '(') {
      const e = stringEnd(s, i);
      value = decodePdfText(pdfStringBytes(s.slice(i, e)));
      i = e;
    } else if (s[i] === '<' && s[i + 1] !== '<') {
      const e = s.indexOf('>', i);
      const hex = s.slice(i + 1, e).replace(/\s/g, '');
      const bytes = new Uint8Array(Math.ceil(hex.length / 2));
      for (let k = 0; k < bytes.length; k++) bytes[k] = parseInt(hex.substr(k * 2, 2).padEnd(2, '0'), 16);
      value = decodePdfText(bytes);
      i = e + 1;
    }
    value = value?.replace(/\0/g, '').trim();
    if (value && key !== 'Trapped') {
      if (key === 'CreationDate' || key === 'ModDate') value = pdfDate(value);
      items.push({ label: INFO_LABELS[key] || key, value: truncate(value) });
    }
  }
  return items;
}

const XMP_EMPTY_HEAD = '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta>';
const XMP_EMPTY_TAIL = '<?xpacket end="w"?>';

async function cleanPdf(b) {
  const s = latin1.decode(b);
  if (/\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(s)) throw codedError('encrypted');
  const out = b.slice();
  const blank = (from, to) => out.fill(0x20, from, to);

  // Index every "N G obj" in the raw file (all revisions).
  const objs = new Map();
  for (const m of s.matchAll(/(?<![\d.])(\d+)\s+(\d+)\s+obj\b/g)) {
    const key = `${m[1]} ${m[2]}`;
    if (!objs.has(key)) objs.set(key, []);
    objs.get(key).push(m.index + m[0].length);
  }
  // Info references from every trailer and cross-reference stream.
  const infoKeys = new Set([...s.matchAll(/\/Info\s+(\d+)\s+(\d+)\s+R/g)].map((m) => `${m[1]} ${m[2]}`));

  const infoItems = [];
  const seenItem = new Set();
  const addItems = (items) => {
    for (const it of items) {
      const k = `${it.label}\0${it.value}`;
      if (!seenItem.has(k)) { seenItem.add(k); infoItems.push(it); }
    }
  };
  const handled = new Set();

  // 1) Info dictionaries stored as plain objects: replace with an empty "<<  >>".
  for (const key of [...infoKeys].reverse()) {
    for (const pos of [...(objs.get(key) || [])].reverse()) { // newest revision first
      const st = skipWs(s, pos);
      if (s[st] !== '<' || s[st + 1] !== '<') continue;
      const en = dictEnd(s, st);
      if (en < 0) continue;
      addItems(readInfo(s, st, en));
      blank(st + 2, en - 2);
      handled.add(key);
    }
  }
  // Rare: Info written inline in the trailer.
  for (const m of s.matchAll(/\/Info\s*<</g)) {
    const st = m.index + m[0].length - 2;
    const en = dictEnd(s, st);
    if (en > 0) { addItems(readInfo(s, st, en)); blank(st + 2, en - 2); }
  }

  // 2) Walk every stream: XMP metadata packets, and object streams that may hold Info.
  const xmpItems = [];
  let xmpCount = 0;
  const pendingInfo = [...infoKeys].filter((k) => !handled.has(k)).map((k) => Number(k.split(' ')[0]));

  for (const [, positions] of objs) {
    for (const pos of positions) {
      const st = skipWs(s, pos);
      if (s[st] !== '<' || s[st + 1] !== '<') continue;
      const en = dictEnd(s, st);
      if (en < 0) continue;
      const dict = s.slice(st, en);
      const isXmp = /\/Type\s*\/Metadata\b/.test(dict) && /\/Subtype\s*\/XML\b/.test(dict);
      const isObjStm = pendingInfo.length > 0 && /\/Type\s*\/ObjStm\b/.test(dict);
      if (!isXmp && !isObjStm) continue;

      const kw = skipWs(s, en);
      if (!s.startsWith('stream', kw)) continue;
      let ds = kw + 6;
      if (s[ds] === '\r') ds++;
      if (s[ds] === '\n') ds++;
      let len = -1;
      const lm = dict.match(/\/Length\s+(\d+)(?:\s+(\d+)\s+R)?/);
      if (lm && !lm[2]) len = Number(lm[1]);
      else if (lm) {
        const p = objs.get(`${lm[1]} ${lm[2]}`)?.at(-1);
        const n = p != null ? s.slice(p, p + 40).match(/^\s*(\d+)/) : null;
        if (n) len = Number(n[1]);
      }
      if (len < 0 || !/^\s*endstream/.test(s.slice(ds + len, ds + len + 20))) {
        const e = s.indexOf('endstream', ds);
        if (e < 0) continue;
        len = e - ds;
        while (len > 0 && (s[ds + len - 1] === '\n' || s[ds + len - 1] === '\r')) len--;
      }
      const filter = dict.match(/\/Filter\s*(\/\w+|\[[^\]]*\])/);
      const flate = filter && /^(\/FlateDecode|\[\s*\/FlateDecode\s*\])$/.test(filter[1]);
      if (filter && !flate) continue; // unknown encoding: leave it alone
      const raw = b.subarray(ds, ds + len);
      const data = flate ? await inflate(raw) : raw;
      if (!data) continue;

      if (isXmp) {
        xmpCount++;
        xmpItems.splice(0, xmpItems.length, ...xmpSummary(data)); // keep the latest revision's
        // Drop the filter so the replacement can be stored as plain text.
        if (filter) {
          const fs = st + dict.indexOf(filter[0]);
          blank(fs, fs + filter[0].length);
          const dp = dict.match(/\/DecodeParms\s*<<[^>]*>>/);
          if (dp) { const ps = st + dict.indexOf(dp[0]); blank(ps, ps + dp[0].length); }
        }
        const pad = len - XMP_EMPTY_HEAD.length - XMP_EMPTY_TAIL.length;
        const repl = pad >= 0 ? XMP_EMPTY_HEAD + ' '.repeat(pad) + XMP_EMPTY_TAIL : ' '.repeat(len);
        for (let k = 0; k < len; k++) out[ds + k] = repl.charCodeAt(k);
        continue;
      }

      // Object stream: blank Info dictionaries inside, then recompress to the same length.
      if (!flate || /\/DecodeParms/.test(dict)) continue;
      const first = Number(dict.match(/\/First\s+(\d+)/)?.[1]);
      const n = Number(dict.match(/\/N\s+(\d+)/)?.[1]);
      if (!first || !n) continue;
      const text = latin1.decode(data);
      const nums = text.slice(0, first).trim().split(/\s+/).map(Number);
      const inner = data.slice();
      let changed = false;
      for (let k = 0; k < n; k++) {
        if (!pendingInfo.includes(nums[k * 2])) continue;
        const p = skipWs(text, first + nums[k * 2 + 1]);
        if (text[p] !== '<' || text[p + 1] !== '<') continue;
        const e = dictEnd(text, p);
        if (e < 0) continue;
        addItems(readInfo(text, p, e));
        inner.fill(0x20, p + 2, e - 2);
        changed = true;
      }
      if (!changed) continue;
      const packed = await deflate(inner);
      if (packed.length > len) throw codedError('corrupt');
      out.set(packed, ds);
      out.fill(0x20, ds + packed.length, ds + len); // trailing padding after the zlib stream is ignored by readers
    }
  }

  const findings = [];
  if (infoItems.length) findings.push({ name: 'Document info', items: infoItems });
  if (xmpCount) {
    findings.push({ name: xmpCount > 1 ? `XMP metadata (${xmpCount} packets)` : 'XMP metadata', items: xmpItems });
  }
  return { bytes: out, findings };
}

/* ------------------------- Office / OpenDocument ------------------------- */

const CORE_LABELS = {
  title: 'Title', subject: 'Subject', creator: 'Author', keywords: 'Keywords', description: 'Comments',
  lastModifiedBy: 'Last modified by', revision: 'Revision number', created: 'Created', modified: 'Modified',
  lastPrinted: 'Last printed', category: 'Category', contentStatus: 'Status', identifier: 'Identifier',
  language: 'Language', version: 'Version',
};
const APP_LABELS = {
  Company: 'Company', Manager: 'Manager', Template: 'Template', TotalTime: 'Total editing time (min)',
  Application: 'Application', AppVersion: 'App version', HyperlinkBase: 'Hyperlink base',
};
const ODF_LABELS = {
  'initial-creator': 'Author', creator: 'Last modified by', 'creation-date': 'Created', date: 'Modified',
  generator: 'Application', 'editing-duration': 'Total editing time', 'editing-cycles': 'Revision number',
  'printed-by': 'Printed by', 'print-date': 'Last printed', title: 'Title', subject: 'Subject',
  description: 'Comments', keyword: 'Keywords', language: 'Language',
};

const EMPTY_CORE = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"></cp:coreProperties>';
const EMPTY_CUSTOM = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"></Properties>';

const clean = (v) => truncate(unescapeXml(v.trim()));
// ISO timestamps (2024-01-02T03:04:05Z) read better as 2024-01-02 03:04
const niceDate = (v) => v.replace(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::[\d.]+)?(?:Z|[+-]\d{2}:?\d{2})?$/, '$1 $2');

/** Replace a name-ish attribute, remembering the original value. */
function scrubAttrs(xml, attrs, replacement, people) {
  const re = new RegExp(`(\\s(?:${attrs})=")([^"]*)"`, 'g');
  return xml.replace(re, (m, pre, v) => {
    if (v && v !== replacement) people.add(unescapeXml(v));
    return `${pre}${replacement}"`;
  });
}

function scrubOoxmlPart(name, xml, people) {
  let x = xml;
  if (/^word\//.test(name)) {
    x = scrubAttrs(x, 'w:author|w15:author', 'Author', people);
    x = x.replace(/(\sw:initials=")[^"]*"/g, '$1A"');
    x = x.replace(/\s(?:w:date|w16du:dateUtc)="[^"]*"/g, '');
    x = x.replace(/<w15:presenceInfo\b[^>]*\/>/g, '');
  }
  if (/^xl\/comments[^/]*\.xml$/.test(name)) {
    x = x.replace(/<author>([^<]*)<\/author>/g, (m, v) => { if (v) people.add(unescapeXml(v)); return '<author>Author</author>'; });
  }
  if (/^xl\/persons\//.test(name)) {
    x = scrubAttrs(x, 'displayName', 'Author', people);
    x = x.replace(/(\suserId=")[^"]*"/g, '$1Author"').replace(/(\sproviderId=")[^"]*"/g, '$1None"');
  }
  if (/^ppt\/(commentAuthors|authors)\.xml$/.test(name)) {
    x = scrubAttrs(x, 'name', 'Author', people);
    x = x.replace(/(\sinitials=")[^"]*"/g, '$1A"').replace(/(\suserId=")[^"]*"/g, '$1Author"').replace(/(\sproviderId=")[^"]*"/g, '$1None"');
  }
  return x;
}

async function cleanPackage(b, file) {
  requireStreams();
  const entries = readZip(b);
  const names = new Set(entries.map((e) => e.name));
  let kind = null;
  if (names.has('[Content_Types].xml')) kind = 'ooxml';
  else if (names.has('mimetype')) {
    const mt = utf8.decode(await zipEntryBytes(entries.find((e) => e.name === 'mimetype')));
    if (mt.startsWith('application/vnd.oasis.opendocument')) kind = 'odf';
  }
  if (!kind) throw codedError('unsupported');

  const findings = [];
  const people = new Set();
  const out = [];

  for (const e of entries) {
    const lower = e.name.toLowerCase();
    const isXml = lower.endsWith('.xml');
    const interesting = kind === 'ooxml'
      ? isXml && /^(docprops\/(core|app|custom)\.xml|word\/|xl\/comments|xl\/persons\/|ppt\/(commentauthors|authors)\.xml)/.test(lower)
      : ['meta.xml', 'content.xml', 'styles.xml', 'settings.xml'].includes(e.name);
    if (!interesting) { out.push(e); continue; }

    const original = utf8.decode(await zipEntryBytes(e));
    let x = original;

    if (kind === 'ooxml') {
      if (lower === 'docprops/core.xml') {
        const items = [];
        for (const m of x.matchAll(/<(?:dc|cp|dcterms):(\w+)\b[^>]*>([^<]*)(?=<\/)/g)) {
          if (m[2].trim()) items.push({ label: CORE_LABELS[m[1]] || m[1], value: niceDate(clean(m[2])) });
        }
        if (items.length) findings.push({ name: 'Document properties', items });
        x = EMPTY_CORE;
      } else if (lower === 'docprops/app.xml') {
        const items = [];
        const tags = Object.keys(APP_LABELS).join('|');
        x = x.replace(new RegExp(`<(${tags})>([^<]*)</\\1>|<(${tags})\\s*/>`, 'g'), (m, tag, v) => {
          if (tag && v.trim() && !(tag === 'TotalTime' && v.trim() === '0')) items.push({ label: APP_LABELS[tag], value: clean(v) });
          return '';
        });
        if (items.length) findings.push({ name: 'Application properties', items });
      } else if (lower === 'docprops/custom.xml') {
        const items = [];
        for (const m of x.matchAll(/<property\b[^>]*\bname="([^"]*)"[^>]*>([\s\S]*?)<\/property>/g)) {
          items.push({ label: unescapeXml(m[1]), value: clean(m[2].replace(/<[^>]+>/g, '')) || '(empty)' });
        }
        if (items.length) findings.push({ name: 'Custom properties', items });
        x = EMPTY_CUSTOM;
      } else {
        x = scrubOoxmlPart(lower, x, people);
      }
    } else if (e.name === 'meta.xml') {
      const items = [];
      for (const m of x.matchAll(/<(?:meta|dc):((?!user-defined)[\w-]+)\b[^>]*>([^<]*)<\/(?:meta|dc):\1>/g)) {
        if (m[2].trim()) items.push({ label: ODF_LABELS[m[1]] || m[1], value: niceDate(clean(m[2])) });
      }
      for (const m of x.matchAll(/<meta:user-defined\b[^>]*meta:name="([^"]*)"[^>]*>([^<]*)</g)) {
        items.push({ label: unescapeXml(m[1]), value: clean(m[2]) || '(empty)' });
      }
      if (items.length) findings.push({ name: 'Document properties', items });
      x = x.replace(/(<office:meta\b[^>]*>)[\s\S]*?(<\/office:meta>)/, '$1$2');
    } else if (e.name === 'settings.xml') {
      x = x.replace(/(<config:config-item config:name="(PrinterName|PrinterSetup)"[^>]*>)([^<]*)(<\/config:config-item>)/g, (m, open, key, v, close) => {
        if (key === 'PrinterName' && v.trim()) findings.push({ name: 'Printer', items: [{ label: 'Printer name', value: clean(v) }] });
        return open + close;
      });
    } else {
      x = x.replace(/<dc:creator>([^<]*)<\/dc:creator>/g, (m, v) => { if (v.trim()) people.add(unescapeXml(v.trim())); return '<dc:creator>Author</dc:creator>'; });
      x = x.replace(/<meta:creator-initials>[^<]*<\/meta:creator-initials>/g, '<meta:creator-initials>A</meta:creator-initials>');
    }

    if (x === original) { out.push(e); continue; }
    const raw = new TextEncoder().encode(x);
    out.push({ ...e, method: 8, crc: crc32(raw), usize: raw.length, data: await deflate(raw, 'deflate-raw') });
  }

  people.delete('Author');
  if (people.size) {
    findings.push({ name: 'Comment & revision authors', items: [...people].slice(0, 20).map((p) => ({ label: 'Name', value: truncate(p) })) });
  }

  const blob = writeZip(out, { type: file.type || 'application/octet-stream' });
  return { blob, findings };
}

/* ---------------------------------- API ---------------------------------- */

export function detectDocument(b) {
  if (latin1.decode(b.subarray(0, 1024)).includes('%PDF-')) return 'pdf';
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4) return 'zip';
  return null;
}

const FORMAT = { pdf: 'PDF', docx: 'Word', docm: 'Word', xlsx: 'Excel', xlsm: 'Excel', pptx: 'PowerPoint', pptm: 'PowerPoint', odt: 'OpenDocument text', ods: 'OpenDocument sheet', odp: 'OpenDocument slides', odg: 'OpenDocument drawing' };
const PERSON = new Set(['Author', 'Last modified by', 'Manager', 'Printed by']);

function docFlags(findings) {
  const flags = [];
  const rows = findings.flatMap((g) => g.items.map((i) => ({ ...i, group: g.name })));
  const first = (pred) => rows.find(pred)?.value;
  const person = first((r) => PERSON.has(r.label));
  if (person) flags.push({ level: 'warn', label: 'Personal name', detail: person });
  const reviewers = rows.filter((r) => r.group === 'Comment & revision authors').map((r) => r.value);
  if (reviewers.length) flags.push({ level: 'warn', label: 'Comment & revision authors', detail: reviewers.join(', ') });
  const company = first((r) => r.label === 'Company');
  if (company) flags.push({ level: 'warn', label: 'Company', detail: company });
  const printer = first((r) => r.label === 'Printer name');
  if (printer) flags.push({ level: 'warn', label: 'Printer name', detail: printer });
  const created = first((r) => r.label === 'Created');
  if (created) flags.push({ level: 'info', label: 'Created', detail: created });
  const sw = first((r) => ['Created with', 'PDF producer', 'Application', 'Creator tool'].includes(r.label));
  if (sw) flags.push({ level: 'info', label: 'Software', detail: sw });
  const custom = findings.find((g) => g.name === 'Custom properties');
  if (custom) flags.push({ level: 'info', label: 'Custom properties', detail: custom.items.map((i) => i.label).join(', ') });
  return flags;
}

export async function cleanDocument(bytes, file, kind) {
  const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] || (kind === 'pdf' ? 'pdf' : 'zip')).toLowerCase();
  let blob;
  let findings;
  if (kind === 'pdf') {
    const r = await cleanPdf(bytes);
    blob = new Blob([r.bytes], { type: 'application/pdf' });
    findings = r.findings;
  } else {
    ({ blob, findings } = await cleanPackage(bytes, file));
  }
  return {
    blob,
    mime: blob.type,
    ext: kind === 'pdf' ? 'pdf' : ext,
    format: kind === 'pdf' ? 'PDF' : FORMAT[ext] || ext.toUpperCase(),
    findings,
    kept: [],
    gps: null,
    dims: null,
    ai: null,
    flags: docFlags(findings),
    thumbnail: null,
    reencoded: false,
    document: true,
  };
}
