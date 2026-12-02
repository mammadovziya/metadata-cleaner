/*
 * Metadata inspector, AI checker and cleaner. Pure browser JS, zero dependencies.
 *
 * JPEG, PNG and WebP are cleaned LOSSLESSLY: metadata segments/chunks are
 * dropped byte-for-byte, so pixels are never re-encoded. Other formats the
 * browser can decode (HEIC on Safari, AVIF, TIFF, BMP) are re-encoded via canvas.
 */

import { codedError } from './common.js';

/** PDF (%PDF- near the start) or a ZIP container (DOCX/XLSX/PPTX/ODT…). Cheap check so documents.js loads only when needed. */
function detectDocument(b) {
  const head = b.subarray(0, 1024);
  for (let i = 0; i + 5 <= head.length; i++) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) return 'pdf';
  }
  return b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4 ? 'zip' : null;
}

/* ----------------------------- small helpers ----------------------------- */

const ascii = (b, off, len) => {
  let s = '';
  const end = Math.min(off + len, b.length);
  for (let i = off; i < end; i++) s += String.fromCharCode(b[i]);
  return s;
};
const startsWith = (b, str, off = 0) => ascii(b, off, str.length) === str;
const utf8 = new TextDecoder('utf-8');
const truncate = (s, n = 600) => (s.length > n ? s.slice(0, n) + '…' : s);
const isPrintable = (bytes) => bytes.length > 0 && bytes.every((c) => c === 0 || c === 9 || c === 10 || c === 13 || (c >= 32 && c < 127) || c >= 160);
const decodeXml = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&amp;/g, '&');

export const formatBytes = (n) => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes, start = 0, end = bytes.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function inflate(bytes) {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** Shared state collected while parsing one file. */
function makeCtx() {
  return {
    findings: [], // [{name, items:[{label,value}]}] — everything found (and removed)
    kept: [],
    texts: [], // [{source, text}] — every piece of text, for AI keyword scanning
    exif: null, // raw EXIF values by key
    gps: null,
    dims: null,
    c2pa: null, // {generator, size, text}
    pngText: {},
    thumbnail: null, // Uint8Array JPEG
  };
}
const sizeItem = (n) => [{ label: 'Size', value: formatBytes(n) }];

/* ------------------------------ EXIF parsing ----------------------------- */

const ORIENTATION = { 1: 'Normal', 2: 'Mirrored', 3: 'Rotated 180°', 4: 'Mirrored, rotated 180°', 5: 'Mirrored, rotated 90°', 6: 'Rotated 90° CW', 7: 'Mirrored, rotated 270°', 8: 'Rotated 90° CCW' };
const IFD0_TAGS = [
  [0x010e, 'description', 'Description'],
  [0x010f, 'make', 'Camera make'],
  [0x0110, 'model', 'Camera model'],
  [0x0112, 'orientation', 'Orientation'],
  [0x011a, 'xres', 'X resolution'],
  [0x011b, 'yres', 'Y resolution'],
  [0x0131, 'software', 'Software'],
  [0x0132, 'modified', 'Modified date'],
  [0x013b, 'artist', 'Artist'],
  [0x013c, 'host', 'Host computer'],
  [0x8298, 'copyright', 'Copyright'],
  [0x9c9b, 'xpTitle', 'Title'],
  [0x9c9c, 'xpComment', 'Comment'],
  [0x9c9d, 'xpAuthor', 'Author'],
  [0x9c9e, 'xpKeywords', 'Keywords'],
  [0x9c9f, 'xpSubject', 'Subject'],
];
const EXIF_TAGS = [
  [0x829a, 'exposure', 'Exposure time'],
  [0x829d, 'fnumber', 'Aperture'],
  [0x8827, 'iso', 'ISO'],
  [0x9000, 'exifVersion', 'EXIF version'],
  [0x9003, 'dateTaken', 'Date taken'],
  [0x9004, 'dateDigitized', 'Date digitized'],
  [0x9010, 'tz', 'Time zone'],
  [0x9011, 'tzTaken', 'Time zone (taken)'],
  [0x9204, 'bias', 'Exposure bias'],
  [0x9209, 'flash', 'Flash'],
  [0x920a, 'focal', 'Focal length'],
  [0x927c, 'makerNote', 'Maker notes'],
  [0x9286, 'userComment', 'User comment'],
  [0xa001, 'colorSpace', 'Color space'],
  [0xa002, 'pixelX', 'Pixel width'],
  [0xa003, 'pixelY', 'Pixel height'],
  [0xa403, 'wb', 'White balance'],
  [0xa405, 'focal35', 'Focal length (35mm)'],
  [0xa420, 'uniqueId', 'Unique image ID'],
  [0xa430, 'owner', 'Camera owner'],
  [0xa431, 'serial', 'Camera serial number'],
  [0xa432, 'lensSpec', 'Lens specification'],
  [0xa433, 'lensMake', 'Lens make'],
  [0xa434, 'lensModel', 'Lens model'],
  [0xa435, 'lensSerial', 'Lens serial number'],
];
const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

function formatExif(key, v) {
  if (v == null) return null;
  if (v instanceof Uint8Array) {
    if (key.startsWith('xp')) return new TextDecoder('utf-16le').decode(v).replace(/\0+$/, '');
    if (key === 'userComment') return utf8.decode(v.subarray(8)).replace(/\0+$/, '').trim() || null;
    if (key === 'exifVersion') return ascii(v, 0, 4);
    if (key === 'makerNote') return `${formatBytes(v.length)} of manufacturer data`;
    if (isPrintable(v)) return utf8.decode(v).replace(/\0+$/, '').trim() || null;
    return `${formatBytes(v.length)} of binary data`;
  }
  switch (key) {
    case 'exposure':
      return v > 0 && v < 1 ? `1/${Math.round(1 / v)} s` : `${v} s`;
    case 'fnumber':
      return `f/${(+v).toFixed(1)}`;
    case 'focal':
    case 'focal35':
      return `${Math.round(v * 10) / 10} mm`;
    case 'bias':
      return `${v > 0 ? '+' : ''}${(+v).toFixed(1)} EV`;
    case 'flash':
      return v & 1 ? 'Fired' : 'Did not fire';
    case 'colorSpace':
      return v === 1 ? 'sRGB' : v === 65535 ? 'Uncalibrated' : String(v);
    case 'wb':
      return v === 0 ? 'Auto' : 'Manual';
    case 'orientation':
      return ORIENTATION[v] || String(v);
    case 'lensSpec':
      return Array.isArray(v) ? `${v[0]}–${v[1]} mm, f/${v[2]}–${v[3]}` : String(v);
  }
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'number') return String(Math.round(v * 1000) / 1000);
  return String(v);
}

/** Parse a raw TIFF/EXIF block. Returns { fields, raw, gps, orientation, thumbnail } or null. */
export function parseExif(input) {
  let b = input;
  if (startsWith(b, 'Exif\0\0')) b = b.subarray(6);
  if (b.length < 8) return null;
  const le = b[0] === 0x49 && b[1] === 0x49;
  if (!le && !(b[0] === 0x4d && b[1] === 0x4d)) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o) => dv.getUint16(o, le);
  const u32 = (o) => dv.getUint32(o, le);
  const i32 = (o) => dv.getInt32(o, le);

  const readVal = (type, count, o) => {
    switch (type) {
      case 2:
        return utf8.decode(b.subarray(o, o + count)).replace(/\0+$/, '').trim();
      case 3:
        return count === 1 ? u16(o) : Array.from({ length: Math.min(count, 8) }, (_, i) => u16(o + i * 2));
      case 4:
        return count === 1 ? u32(o) : Array.from({ length: Math.min(count, 8) }, (_, i) => u32(o + i * 4));
      case 5:
      case 10: {
        const arr = [];
        for (let i = 0; i < Math.min(count, 8); i++) {
          const n = type === 5 ? u32(o + i * 8) : i32(o + i * 8);
          const d = type === 5 ? u32(o + i * 8 + 4) : i32(o + i * 8 + 4);
          arr.push(d ? n / d : 0);
        }
        return count === 1 ? arr[0] : arr;
      }
      case 1:
      case 7:
        return b.subarray(o, o + count);
      default:
        return null;
    }
  };

  const seen = new Set();
  const readIfd = (off) => {
    const tags = new Map();
    if (!off || off + 2 > b.length || seen.has(off)) return { tags, next: 0 };
    seen.add(off);
    const n = u16(off);
    for (let k = 0; k < n; k++) {
      const e = off + 2 + k * 12;
      if (e + 12 > b.length) break;
      const tag = u16(e);
      const type = u16(e + 2);
      const count = u32(e + 4);
      const size = (TYPE_SIZE[type] || 1) * count;
      const vo = size <= 4 ? e + 8 : u32(e + 8);
      if (vo + size > b.length) continue;
      tags.set(tag, readVal(type, count, vo));
    }
    const np = off + 2 + n * 12;
    return { tags, next: np + 4 <= b.length ? u32(np) : 0 };
  };

  const fields = [];
  const raw = {};
  const collect = (tags, table) => {
    for (const [tag, key, label] of table) {
      if (!tags.has(tag)) continue;
      const value = formatExif(key, tags.get(tag));
      if (value === null || value === '') continue;
      raw[key] = value;
      fields.push({ label, value: truncate(value) });
    }
  };

  const ifd0 = readIfd(u32(4));
  const orientation = typeof ifd0.tags.get(0x0112) === 'number' ? ifd0.tags.get(0x0112) : 1;
  collect(ifd0.tags, IFD0_TAGS);
  if (ifd0.tags.has(0x8769)) collect(readIfd(ifd0.tags.get(0x8769)).tags, EXIF_TAGS);

  let gps = null;
  if (ifd0.tags.has(0x8825)) {
    const g = readIfd(ifd0.tags.get(0x8825)).tags;
    const dms = (a) => (Array.isArray(a) ? a[0] + (a[1] || 0) / 60 + (a[2] || 0) / 3600 : typeof a === 'number' ? a : null);
    const lat = dms(g.get(2));
    const lon = dms(g.get(4));
    if (lat !== null && lon !== null && (lat !== 0 || lon !== 0)) {
      gps = { lat: (g.get(1) === 'S' ? -1 : 1) * lat, lon: (g.get(3) === 'W' ? -1 : 1) * lon };
      const alt = g.get(6);
      if (typeof alt === 'number') gps.alt = (g.get(5) instanceof Uint8Array && g.get(5)[0] === 1 ? -1 : 1) * alt;
    } else if (g.size) {
      gps = { partial: true };
    }
    const t = g.get(7);
    const d = g.get(29);
    if (gps && (Array.isArray(t) || d)) {
      const time = Array.isArray(t) ? t.map((x) => String(Math.floor(x)).padStart(2, '0')).join(':') : '';
      gps.time = `${d || ''} ${time} UTC`.trim();
    }
    if (typeof g.get(17) === 'number') gps.direction = Math.round(g.get(17));
  }

  // IFD1 = embedded thumbnail
  let thumbnail = null;
  if (ifd0.next) {
    const ifd1 = readIfd(ifd0.next).tags;
    const off = ifd1.get(0x0201);
    const len = ifd1.get(0x0202);
    if (typeof off === 'number' && typeof len === 'number' && off + len <= b.length) {
      thumbnail = b.slice(off, off + len);
      fields.push({ label: 'Embedded thumbnail', value: `${formatBytes(len)} preview image` });
    }
  }

  return { fields, raw, gps, orientation, thumbnail };
}

/** Minimal TIFF block holding only the Orientation tag (big-endian). */
function orientationTiff(orientation) {
  return new Uint8Array([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
}

function handleExif(ctx, bytes) {
  const exif = parseExif(bytes);
  if (!exif) {
    ctx.findings.push({ name: 'EXIF', items: sizeItem(bytes.length) });
    return null;
  }
  ctx.exif = { ...(ctx.exif || {}), ...exif.raw };
  ctx.gps = ctx.gps || exif.gps;
  if (exif.orientation > 1) ctx.orientation = exif.orientation;
  ctx.thumbnail = ctx.thumbnail || exif.thumbnail;
  ctx.findings.push({ name: 'EXIF', items: exif.fields });
  for (const f of exif.fields) ctx.texts.push({ source: `EXIF ${f.label}`, text: f.value });
  return exif;
}

/* ---------------------------------- XMP ---------------------------------- */

const XMP_LABELS = {
  'xmp:CreatorTool': 'Creator tool',
  'xmp:CreateDate': 'Create date',
  'xmp:ModifyDate': 'Modify date',
  'xmp:MetadataDate': 'Metadata date',
  'dc:creator': 'Creator',
  'dc:rights': 'Rights',
  'dc:title': 'Title',
  'dc:description': 'Description',
  'dc:subject': 'Keywords',
  'Iptc4xmpExt:DigitalSourceType': 'Digital source type',
  'photoshop:Credit': 'Credit',
  'photoshop:Source': 'Source',
  'photoshop:City': 'City',
  'photoshop:Country': 'Country',
  'xmpMM:DocumentID': 'Document ID',
  'xmpMM:OriginalDocumentID': 'Original document ID',
  'xmpMM:InstanceID': 'Instance ID',
};

function parseXmp(text) {
  const items = [];
  const seen = new Set();
  const push = (name, value) => {
    value = decodeXml(value).trim();
    if (!value || seen.has(name)) return;
    seen.add(name);
    items.push({ label: XMP_LABELS[name] || name, value: truncate(value) });
  };
  const skipNs = new Set(['xmlns', 'rdf', 'x', 'xml', 'stEvt', 'stRef']);
  for (const m of text.matchAll(/\s([A-Za-z][\w-]*):([A-Za-z][\w-]*)="([^"]*)"/g)) {
    if (!skipNs.has(m[1])) push(`${m[1]}:${m[2]}`, m[3]);
  }
  for (const m of text.matchAll(/<([A-Za-z][\w-]*):([A-Za-z][\w-]*)(?:\s[^>]*)?>\s*<rdf:(?:Seq|Alt|Bag)>([\s\S]*?)<\/rdf:(?:Seq|Alt|Bag)>/g)) {
    if (skipNs.has(m[1])) continue;
    const values = [...m[3].matchAll(/<rdf:li[^>]*>([^<]*)<\/rdf:li>/g)].map((x) => x[1].trim()).filter(Boolean);
    if (values.length) push(`${m[1]}:${m[2]}`, values.join(', '));
  }
  for (const m of text.matchAll(/<([A-Za-z][\w-]*):([A-Za-z][\w-]*)(?:\s[^>]*)?>([^<]+)<\/\1:\2>/g)) {
    if (!skipNs.has(m[1])) push(`${m[1]}:${m[2]}`, m[3]);
  }
  const src = text.match(/DigitalSourceType(?:="|>)\s*([^"<\s]+)/);
  if (src && !seen.has('Iptc4xmpExt:DigitalSourceType')) push('Iptc4xmpExt:DigitalSourceType', src[1]);
  if (/<(?:xmpMM|photoshop):History>|stEvt:action/.test(text)) {
    const actions = [...text.matchAll(/stEvt:(?:softwareAgent)="([^"]+)"/g)].map((m) => m[1]);
    items.push({ label: 'Edit history', value: actions.length ? [...new Set(actions)].join(', ') : 'Present' });
  }
  return items.slice(0, 80);
}

function handleXmp(ctx, bytes) {
  const text = typeof bytes === 'string' ? bytes : utf8.decode(bytes);
  const items = parseXmp(text);
  items.push({ label: 'Size', value: formatBytes(text.length) });
  ctx.findings.push({ name: 'XMP', items });
  ctx.texts.push({ source: 'XMP', text });
}

/* ---------------------------------- IPTC --------------------------------- */

const IPTC_NAMES = { 5: 'Title', 25: 'Keywords', 55: 'Date created', 80: 'Author (by-line)', 85: 'Author title', 90: 'City', 92: 'Sub-location', 95: 'State / province', 101: 'Country', 105: 'Headline', 110: 'Credit', 115: 'Source', 116: 'Copyright', 120: 'Caption', 122: 'Caption writer' };

function parseIptc(p) {
  // p = APP13 payload starting with "Photoshop 3.0\0"
  const values = new Map();
  let i = 14;
  while (i + 12 <= p.length && startsWith(p, '8BIM', i)) {
    const id = (p[i + 4] << 8) | p[i + 5];
    const nameLen = p[i + 6];
    const o = i + 6 + ((nameLen + 2) & ~1);
    if (o + 4 > p.length) break;
    const size = ((p[o] << 24) | (p[o + 1] << 16) | (p[o + 2] << 8) | p[o + 3]) >>> 0;
    const data = p.subarray(o + 4, o + 4 + size);
    if (id === 0x0404) {
      let j = 0;
      while (j + 5 <= data.length && data[j] === 0x1c) {
        const rec = data[j + 1];
        const ds = data[j + 2];
        const len = (data[j + 3] << 8) | data[j + 4];
        if (len & 0x8000) break;
        if (rec === 2 && IPTC_NAMES[ds]) {
          const v = utf8.decode(data.subarray(j + 5, j + 5 + len)).trim();
          if (v) values.set(IPTC_NAMES[ds], [...(values.get(IPTC_NAMES[ds]) || []), v]);
        }
        j += 5 + len;
      }
    }
    i = o + 4 + size + (size & 1);
  }
  return [...values].map(([label, v]) => ({ label, value: truncate(v.join(', ')) }));
}

/* ------------------------- C2PA content credentials ---------------------- */

/** Read the CBOR text string that follows `key` inside a C2PA manifest. */
function cborTextAfter(bytes, latin, key, from = 0) {
  const k = latin.indexOf(key, from);
  if (k < 0) return null;
  let p = k + key.length;
  const h = bytes[p];
  if (h >> 5 !== 3) return null;
  let len = h & 0x1f;
  p++;
  if (len === 24) len = bytes[p++];
  else if (len === 25) { len = (bytes[p] << 8) | bytes[p + 1]; p += 2; }
  else if (len > 23) return null;
  return utf8.decode(bytes.subarray(p, p + len));
}

function handleC2pa(ctx, bytes) {
  const latin = ascii(bytes, 0, bytes.length);
  const generator =
    cborTextAfter(bytes, latin, 'claim_generator') ||
    cborTextAfter(bytes, latin, 'name', Math.max(0, latin.indexOf('claim_generator_info')));
  const signer = latin.match(/(OpenAI|Adobe|Google|Microsoft|Truepic|Samsung|Leica|Nikon|Sony|Canon|Meta|Shutterstock|Getty)[\w .,-]{0,40}/);
  const actions = [...new Set(latin.match(/c2pa\.[a-z_.]+/g) || [])].filter((a) => !a.startsWith('c2pa.hash') && !a.startsWith('c2pa.signature') && a !== 'c2pa.claim');
  const items = [];
  if (generator) items.push({ label: 'Made with', value: generator.replace(/_/g, ' ') });
  if (signer) items.push({ label: 'Issuer', value: signer[0].trim() });
  if (actions.length) items.push({ label: 'Recorded actions', value: actions.join(', ') });
  const src = latin.match(/digitalsourcetype\/(\w+)/i);
  if (src) items.push({ label: 'Digital source type', value: src[1] });
  items.push({ label: 'Size', value: formatBytes(bytes.length) });
  ctx.c2pa = { generator, items };
  ctx.findings.push({ name: 'Content Credentials (C2PA)', items });
  const strings = latin.match(/[\x20-\x7e]{4,}/g) || [];
  ctx.texts.push({ source: 'C2PA', text: strings.join(' ') });
}

/* --------------------------------- JPEG ---------------------------------- */

const APP_NAMES = { 0xe3: 'APP3 data', 0xec: 'Ducky (Photoshop “Save for Web”)' };

function cleanJpeg(b, opts, ctx) {
  const out = [b.subarray(0, 2)];
  const jumbf = [];
  let exif = null;
  let jfifIndex = -1;
  let i = 2;

  while (i < b.length - 1) {
    if (b[i] !== 0xff) throw codedError('corrupt');
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xd9) { out.push(b.subarray(i, i + 2)); i += 2; break; }
    if ((m >= 0xd0 && m <= 0xd7) || m === 0x01) { out.push(b.subarray(i, i + 2)); i += 2; continue; }

    const len = (b[i + 2] << 8) | b[i + 3];
    const segEnd = i + 2 + len;
    if (len < 2 || segEnd > b.length) throw codedError('corrupt');
    const seg = b.subarray(i, segEnd);
    const p = b.subarray(i + 4, segEnd);
    let keep = true;

    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && !ctx.dims) {
      ctx.dims = { h: (p[1] << 8) | p[2], w: (p[3] << 8) | p[4] };
    } else if (m === 0xe0) {
      if (startsWith(p, 'JFIF\0')) jfifIndex = out.length;
      else { keep = false; ctx.findings.push({ name: 'JFXX thumbnail', items: sizeItem(len) }); }
    } else if (m === 0xe1) {
      keep = false;
      if (startsWith(p, 'Exif\0\0')) exif = handleExif(ctx, p) || exif;
      else if (startsWith(p, 'http://ns.adobe.com/xap/1.0/')) handleXmp(ctx, p.subarray(29));
      else if (startsWith(p, 'http://ns.adobe.com/xmp/extension/')) ctx.findings.push({ name: 'Extended XMP', items: sizeItem(len) });
      else ctx.findings.push({ name: 'APP1 data', items: sizeItem(len) });
    } else if (m === 0xe2 && startsWith(p, 'ICC_PROFILE\0')) {
      if (opts.keepIcc) { if (!ctx.kept.includes('Color profile')) ctx.kept.push('Color profile'); }
      else { keep = false; ctx.findings.push({ name: 'ICC color profile', items: sizeItem(len) }); }
    } else if (m === 0xe2 && startsWith(p, 'MPF\0')) {
      keep = false;
      ctx.findings.push({ name: 'Multi-picture data (MPF)', items: [{ label: 'Info', value: 'Extra embedded images / depth maps' }] });
    } else if (m === 0xeb) {
      keep = false;
      jumbf.push(p.subarray(8)); // skip JPEG-XT box header (CI, En, Z)
    } else if (m === 0xed) {
      keep = false;
      const items = startsWith(p, 'Photoshop 3.0') ? parseIptc(p) : [];
      items.push(...sizeItem(len));
      ctx.findings.push({ name: 'IPTC / Photoshop', items });
      for (const it of items) ctx.texts.push({ source: `IPTC ${it.label}`, text: it.value });
    } else if (m === 0xee && startsWith(p, 'Adobe')) {
      // APP14 Adobe carries the colour transform flag — must be kept.
    } else if (m >= 0xe2 && m <= 0xef) {
      keep = false;
      ctx.findings.push({ name: APP_NAMES[m] || `APP${m - 0xe0} data`, items: sizeItem(len) });
    } else if (m === 0xfe) {
      keep = false;
      const text = utf8.decode(p).replace(/\0+$/, '');
      ctx.findings.push({ name: 'Comment', items: [{ label: 'Text', value: truncate(text) || '(empty)' }] });
      ctx.texts.push({ source: 'JPEG comment', text });
    }

    if (keep) out.push(seg);
    i = segEnd;

    if (m === 0xda) {
      let j = i;
      while (j < b.length - 1) {
        if (b[j] === 0xff) {
          const n = b[j + 1];
          if (n !== 0x00 && !(n >= 0xd0 && n <= 0xd7) && n !== 0xff) break;
        }
        j++;
      }
      if (j >= b.length - 1) j = b.length;
      out.push(b.subarray(i, j));
      i = j;
    }
  }

  if (jumbf.length) handleC2pa(ctx, concat(jumbf));
  if (b.length - i > 2) ctx.findings.push({ name: 'Data after end of image', items: sizeItem(b.length - i) });

  const orientation = exif?.orientation || 1;
  if (opts.keepOrientation && orientation > 1 && orientation <= 8) {
    const tiff = orientationTiff(orientation);
    const len = 2 + 6 + tiff.length;
    const app1 = concat([new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff]), new TextEncoder().encode('Exif\0\0'), tiff]);
    out.splice(jfifIndex >= 0 ? jfifIndex + 1 : 1, 0, app1);
    ctx.kept.push('Orientation');
  }
  return concat(out);
}

/* ---------------------------------- PNG ---------------------------------- */

const PNG_KEEP = new Set(['tRNS', 'gAMA', 'cHRM', 'sRGB', 'sBIT', 'pHYs', 'bKGD', 'acTL', 'fcTL', 'fdAT', 'cICP', 'mDCv', 'cLLi']);

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let k = 0; k < 4; k++) out[4 + k] = type.charCodeAt(k);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

async function cleanPng(b, opts, ctx) {
  const out = [b.subarray(0, 8)];
  const text = [];
  let orientation = 1;
  let i = 8;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);

  while (i + 12 <= b.length) {
    const len = dv.getUint32(i);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (end > b.length) throw codedError('corrupt');
    const data = b.subarray(i + 8, i + 8 + len);
    const chunk = b.subarray(i, end);

    if (type === 'IHDR') ctx.dims = { w: dv.getUint32(i + 8), h: dv.getUint32(i + 12) };

    if (type.charCodeAt(0) < 97) {
      out.push(chunk);
      if (type === 'IEND') { i = end; break; }
    } else if (PNG_KEEP.has(type)) {
      out.push(chunk);
    } else if (type === 'iCCP') {
      if (opts.keepIcc) { out.push(chunk); ctx.kept.push('Color profile'); }
      else ctx.findings.push({ name: 'ICC color profile', items: sizeItem(len) });
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const z = data.indexOf(0);
      const key = ascii(data, 0, z);
      let value;
      if (type === 'tEXt') value = utf8.decode(data.subarray(z + 1));
      else if (type === 'zTXt') {
        const raw = await inflate(data.subarray(z + 2));
        value = raw ? utf8.decode(raw) : '(compressed text)';
      } else {
        const compressed = data[z + 1] === 1;
        let p = data.indexOf(0, z + 3) + 1;
        p = data.indexOf(0, p) + 1;
        const raw = compressed ? await inflate(data.subarray(p)) : data.subarray(p);
        value = raw ? utf8.decode(raw) : '(compressed text)';
      }
      if (key === 'XML:com.adobe.xmp') handleXmp(ctx, value);
      else {
        ctx.pngText[key] = value;
        ctx.texts.push({ source: `PNG ${key}`, text: value });
        text.push({ label: key || 'Text', value: truncate(value) });
      }
    } else if (type === 'eXIf') {
      const exif = handleExif(ctx, data);
      if (exif) orientation = exif.orientation;
    } else if (type === 'caBX') {
      handleC2pa(ctx, data);
    } else if (type === 'tIME') {
      const y = (data[0] << 8) | data[1];
      const pad = (n) => String(n).padStart(2, '0');
      text.push({ label: 'Last modified', value: `${y}-${pad(data[2])}-${pad(data[3])} ${pad(data[4])}:${pad(data[5])}` });
    } else {
      ctx.findings.push({ name: `“${type}” chunk`, items: sizeItem(len) });
    }
    i = end;
  }
  if (text.length) ctx.findings.unshift({ name: 'PNG text', items: text });
  if (i < b.length) ctx.findings.push({ name: 'Data after end of image', items: sizeItem(b.length - i) });

  if (opts.keepOrientation && orientation > 1 && orientation <= 8) {
    out.splice(2, 0, pngChunk('eXIf', orientationTiff(orientation)));
    ctx.kept.push('Orientation');
  }
  return concat(out);
}

/* ---------------------------------- WebP --------------------------------- */

function cleanWebp(b, opts, ctx) {
  const out = [];
  let vp8x = null;
  let i = 12;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const riffEnd = Math.min(b.length, 8 + dv.getUint32(4, true));

  while (i + 8 <= riffEnd) {
    const fourcc = ascii(b, i, 4);
    const size = dv.getUint32(i + 4, true);
    const end = i + 8 + size + (size & 1);
    if (i + 8 + size > b.length) throw codedError('corrupt');
    const chunk = b.subarray(i, Math.min(end, b.length));
    const d = b.subarray(i + 8, i + 8 + size);

    if (fourcc === 'VP8X') ctx.dims = { w: 1 + (d[4] | (d[5] << 8) | (d[6] << 16)), h: 1 + (d[7] | (d[8] << 8) | (d[9] << 16)) };
    else if (fourcc === 'VP8 ' && !ctx.dims) ctx.dims = { w: (d[6] | (d[7] << 8)) & 0x3fff, h: (d[8] | (d[9] << 8)) & 0x3fff };
    else if (fourcc === 'VP8L' && !ctx.dims) ctx.dims = { w: 1 + (((d[2] & 0x3f) << 8) | d[1]), h: 1 + (((d[4] & 0x0f) << 10) | (d[3] << 2) | ((d[2] & 0xc0) >> 6)) };

    if (fourcc === 'EXIF') handleExif(ctx, d);
    else if (fourcc === 'XMP ') handleXmp(ctx, d);
    else if (fourcc === 'C2PA') handleC2pa(ctx, d);
    else if (fourcc === 'ICCP' && !opts.keepIcc) ctx.findings.push({ name: 'ICC color profile', items: sizeItem(size) });
    else {
      if (fourcc === 'ICCP') ctx.kept.push('Color profile');
      const copy = chunk.slice();
      if (fourcc === 'VP8X') vp8x = copy;
      out.push(copy);
    }
    i = end;
  }

  if (vp8x) {
    let flags = vp8x[8] & ~0x0c;
    if (!opts.keepIcc) flags &= ~0x20;
    vp8x[8] = flags;
  }
  const body = concat(out);
  const header = b.slice(0, 12);
  new DataView(header.buffer).setUint32(4, body.length + 4, true);
  return concat([header, body]);
}

/* ------------------------------ AI checker ------------------------------- */

const AI_TOOLS = [
  [/midjourney/i, 'Midjourney'],
  [/dall[-·‧]e|dalle[- ]?[23]\b/i, 'DALL·E'],
  [/chatgpt|gpt-4o|gpt-image/i, 'ChatGPT (OpenAI)'],
  [/\bopenai\b/i, 'OpenAI'],
  [/stable[\s_-]?diffusion|\bsdxl\b|\bsd ?3(\.5)?\b/i, 'Stable Diffusion'],
  [/automatic1111|stable-diffusion-webui/i, 'Stable Diffusion WebUI'],
  [/comfyui/i, 'ComfyUI'],
  [/invokeai/i, 'InvokeAI'],
  [/novelai/i, 'NovelAI'],
  [/fooocus/i, 'Fooocus'],
  [/dreamstudio|stability\.?ai/i, 'Stability AI'],
  [/firefly/i, 'Adobe Firefly'],
  [/generative (fill|expand)/i, 'Adobe Generative Fill'],
  [/\bimagen\s?\d|google imagen/i, 'Google Imagen'],
  [/\bgemini\b/i, 'Google Gemini'],
  [/bing image creator|image creator from microsoft|microsoft designer|designer\.microsoft/i, 'Microsoft Designer / Bing'],
  [/leonardo\.?ai/i, 'Leonardo.Ai'],
  [/ideogram/i, 'Ideogram'],
  [/black forest labs|\bflux(\.1|-1|\s?(pro|dev|schnell))\b/i, 'FLUX'],
  [/runwayml|runway gen/i, 'Runway'],
  [/playground\s?ai|playgroundai/i, 'Playground AI'],
  [/nightcafe/i, 'NightCafe'],
  [/\bkrea\b/i, 'Krea'],
  [/\bgrok\b|\bxai\b/i, 'Grok (xAI)'],
  [/recraft/i, 'Recraft'],
  [/tensor\.art/i, 'Tensor.Art'],
  [/civitai/i, 'Civitai'],
  [/dreamina|jimeng/i, 'Dreamina'],
  [/\bkling\b/i, 'Kling'],
  [/meta ai|imagine with meta/i, 'Meta AI'],
  [/galaxy ai|generative edit/i, 'Samsung Galaxy AI'],
];

const AI_DIMS = new Set([512, 768, 832, 896, 1024, 1152, 1216, 1280, 1344, 1536, 1792, 2048]);

const cameraName = (ex) => {
  if (!ex.model) return ex.make || '';
  return ex.make && !ex.model.toLowerCase().startsWith(ex.make.toLowerCase().split(' ')[0]) ? `${ex.make} ${ex.model}` : ex.model;
};

function analyze(ctx, mime) {
  const evidence = []; // {strength: 'strong'|'medium'|'weak'|'camera', text}
  const add = (strength, text) => {
    if (!evidence.some((e) => e.text === text)) evidence.push({ strength, text });
  };
  const all = ctx.texts.map((t) => t.text).join('\n');
  const ex = ctx.exif || {};
  let generator = ctx.c2pa?.generator ? ctx.c2pa.generator.replace(/_/g, ' ').replace(/\/[\d.]+.*$/, '') : null;
  let edited = false;

  // 1. IPTC digital source type (used by Google, Adobe, Midjourney, OpenAI…)
  if (/compositeWithTrainedAlgorithmicMedia/i.test(all)) {
    edited = true;
    add('strong', 'Digital source type is “composite with trained algorithmic media” (edited with generative AI).');
  } else if (/trainedAlgorithmicMedia/i.test(all)) {
    add('strong', 'Digital source type is “trained algorithmic media”, the IPTC standard label for AI-generated images.');
  } else if (/algorithmicMedia|compositeSynthetic/i.test(all)) {
    add('medium', 'Digital source type says the image was generated by an algorithm.');
  }

  // 2. Generation parameters left by local tools
  const params = ctx.pngText.parameters || (/Steps:\s*\d+.*Sampler:/s.test(ex.userComment || '') ? ex.userComment : null);
  if (params && /Steps:\s*\d+/.test(params)) {
    add('strong', 'Contains Stable Diffusion generation parameters (prompt, steps, sampler, seed).');
    generator = generator || 'Stable Diffusion';
  }
  if (ctx.pngText.workflow || /"class_type"\s*:/.test(ctx.pngText.prompt || '')) {
    add('strong', 'Contains a ComfyUI workflow graph.');
    generator = generator || 'ComfyUI';
  }
  if (ctx.pngText.invokeai_metadata || ctx.pngText['sd-metadata'] || ctx.pngText.Dream) {
    add('strong', 'Contains InvokeAI generation metadata.');
    generator = generator || 'InvokeAI';
  }
  if (/"steps"\s*:\s*\d+/.test(ctx.pngText.Comment || '') || /NovelAI/i.test(ctx.pngText.Software || '')) {
    add('strong', 'Contains NovelAI generation settings.');
    generator = generator || 'NovelAI';
  }
  if (/Job ID:\s*[0-9a-f-]{20,}/i.test(all)) {
    add('strong', 'Contains a Midjourney Job ID.');
    generator = generator || 'Midjourney';
  }

  // 3. Known AI tool names anywhere in the metadata
  for (const t of ctx.texts) {
    for (const [re, name] of AI_TOOLS) {
      if (!re.test(t.text)) continue;
      const strongSource = /Software|Creator|C2PA|XMP|PNG|Make|Model|Host/i.test(t.source);
      add(strongSource ? 'strong' : 'medium', `“${name}” is named in ${t.source}.`);
      if (strongSource) generator = generator || name;
    }
  }

  // 4. C2PA presence
  if (ctx.c2pa) add('medium', `Has Content Credentials (C2PA)${ctx.c2pa.generator ? ` from ${ctx.c2pa.generator.replace(/_/g, ' ')}` : ''}.`);

  // 5. Camera evidence
  const hasCamera = !!(ex.make && ex.model);
  const hasExposure = !!(ex.exposure || ex.fnumber || ex.iso);
  if (hasCamera) add('camera', `Camera: ${cameraName(ex)}${ex.lensModel ? `, ${ex.lensModel}` : ''}.`);
  if (hasExposure) add('camera', `Exposure settings recorded (${[ex.exposure, ex.fnumber, ex.iso && `ISO ${ex.iso}`].filter(Boolean).join(', ')}).`);
  if (ctx.gps && !ctx.gps.partial) add('camera', 'GPS location recorded by the device.');

  // 6. Weak hints
  const d = ctx.dims;
  if (!hasCamera && d && AI_DIMS.has(d.w) && AI_DIMS.has(d.h)) {
    add('weak', `Dimensions ${d.w}×${d.h} match common AI generator output sizes.`);
  }

  const strong = evidence.filter((e) => e.strength === 'strong').length;
  const medium = evidence.filter((e) => e.strength === 'medium').length;
  const weak = evidence.filter((e) => e.strength === 'weak').length;

  let verdict;
  if (strong && (edited || hasCamera)) {
    verdict = { level: 'ai-edit', key: generator ? 'aiEditTool' : 'aiEdit', vars: { tool: generator }, title: 'Edited with AI', subtitle: generator ? `Tool: ${generator}` : 'Generative AI was used on this image.' };
  } else if (strong) {
    verdict = { level: 'ai', key: generator ? 'aiTool' : 'ai', vars: { tool: generator }, title: 'AI-generated', subtitle: generator ? `Made with ${generator}` : 'Strong AI markers in the metadata.' };
  } else if (medium) {
    verdict = { level: 'likely', key: 'likely', title: 'Possible AI involvement', subtitle: 'Some metadata hints at AI or algorithmic generation.' };
  } else if (hasCamera && hasExposure) {
    verdict = { level: 'camera', key: 'camera', vars: { camera: cameraName(ex) }, title: 'Looks like a camera photo', subtitle: `No AI markers. Shot on ${cameraName(ex)}.` };
  } else if (weak) {
    verdict = { level: 'unknown', key: 'inconclusive', title: 'Inconclusive', subtitle: 'No AI markers, but no camera data either.' };
  } else {
    verdict = { level: 'unknown', key: ctx.findings.length ? 'none' : 'noneEmpty', title: 'No AI markers found', subtitle: ctx.findings.length ? 'Nothing in the metadata points to AI.' : 'The file has no metadata to check.' };
  }

  // Prompt / model details
  let prompt = null;
  let model = null;
  let seed = null;
  if (params) {
    prompt = params.split(/\n?Negative prompt:|\nSteps:/)[0].trim();
    model = params.match(/Model:\s*([^,\n]+)/)?.[1] || null;
    seed = params.match(/Seed:\s*(\d+)/)?.[1] || null;
  } else if (ctx.pngText.Description && generator === 'NovelAI') prompt = ctx.pngText.Description;
  else if (/Job ID:/i.test(all)) prompt = all.match(/(?:^|>|\n)([^<>\n]{3,}?)\s*Job ID:/)?.[1]?.trim() || null;

  return { verdict, evidence, generator, prompt: prompt ? truncate(prompt, 500) : null, model, seed };
}

const PERSON_LABELS = new Set(['Author (by-line)', 'Creator', 'Caption writer', 'Author', 'Artist', 'Camera owner']);

function flagsFor(ctx, ai) {
  const ex = ctx.exif || {};
  const all = ctx.texts.map((t) => t.text).join('\n');
  const flags = [];
  const f = (level, label, detail) => flags.push({ level, label, detail });

  if (ai.verdict.level === 'ai' || ai.verdict.level === 'ai-edit') f('ai', ai.verdict.title, ai.generator || 'Detected from metadata');
  if (ctx.gps && !ctx.gps.partial) f('danger', 'Exact location', `${ctx.gps.lat.toFixed(5)}, ${ctx.gps.lon.toFixed(5)}`);
  else if (ctx.gps || /GPSLatitude/.test(all)) f('danger', 'Location data', 'GPS fields present');
  if (ex.serial || ex.lensSerial || ex.uniqueId) f('warn', 'Device serial / ID', ex.serial || ex.lensSerial || ex.uniqueId);
  const person = ex.artist || ex.xpAuthor || ex.owner || ex.copyright || ctx.findings.flatMap((g) => g.items).find((i) => PERSON_LABELS.has(i.label))?.value;
  if (person) f('warn', 'Personal name', person);
  if (ctx.thumbnail) f('warn', 'Hidden thumbnail', 'May show the photo before cropping or edits');
  if (ai.prompt) f('warn', 'AI prompt embedded', 'The text prompt is stored in the file');
  if (ex.host) f('warn', 'Computer name', ex.host);
  if (ex.dateTaken || ex.dateDigitized) f('info', 'Date & time taken', ex.dateTaken || ex.dateDigitized);
  if (ex.make || ex.model) f('info', 'Camera', cameraName(ex));
  const sw = ex.software || all.match(/CreatorTool(?:="|>)([^"<]+)/)?.[1];
  if (sw) f('info', 'Software', sw);
  if (/(xmpMM|photoshop):History|stEvt:action/.test(all)) f('info', 'Edit history', 'Records of past edits');
  if (ctx.c2pa) f('info', 'Content Credentials', ctx.c2pa.generator || 'C2PA manifest');
  if (ex.makerNote) f('info', 'Maker notes', 'Proprietary manufacturer data');
  return flags;
}

/* --------------------------- canvas fallback ----------------------------- */

async function reencode(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw codedError('browser');
  }
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0);
  bitmap.close?.();
  const lossless = /bmp|png|icon/.test(file.type);
  const mime = lossless ? 'image/png' : 'image/jpeg';
  const blob = await new Promise((res) => canvas.toBlob(res, mime, 0.95));
  if (!blob) throw codedError('browser');
  const ctx = makeCtx();
  ctx.dims = { w: canvas.width, h: canvas.height };
  ctx.findings.push({ name: 'All embedded metadata', items: [{ label: 'Method', value: `Re-encoded as ${lossless ? 'PNG' : 'JPEG'}; this format can’t be inspected` }] });
  const ai = analyze(ctx, mime);
  ai.verdict = { level: 'unknown', key: 'notChecked', title: 'Not checked', subtitle: 'Metadata in this format can’t be read in the browser.' };
  return { blob, mime, ext: lossless ? 'png' : 'jpg', format: file.type.split('/')[1]?.toUpperCase() || 'Image', findings: ctx.findings, kept: [], gps: null, dims: ctx.dims, ai, flags: [], thumbnail: null, reencoded: true };
}

/* ---------------------------------- API ---------------------------------- */

export function detectType(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && startsWith(b, 'PNG', 1)) return 'png';
  if (startsWith(b, 'RIFF') && startsWith(b, 'WEBP', 8)) return 'webp';
  if (startsWith(b, 'GIF8')) return 'gif';
  return null;
}

const MIME = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const EXT = { jpeg: 'jpg', png: 'png', webp: 'webp' };

/**
 * Inspect and clean one file.
 * @param {File} file
 * @param {{keepIcc?: boolean, keepOrientation?: boolean}} opts
 */
export async function cleanFile(file, opts = {}) {
  const o = { keepIcc: true, keepOrientation: true, ...opts };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = detectType(bytes);
  if (type === 'gif') throw codedError('gif');
  if (!type) {
    const doc = detectDocument(bytes);
    if (doc) {
      const { cleanDocument } = await import('./documents.js');
      return cleanDocument(bytes, file, doc);
    }
    if (!file.type.startsWith('image/') && !/\.(heic|heif|avif|tiff?|bmp)$/i.test(file.name)) throw codedError('unsupported');
    return reencode(file);
  }

  const ctx = makeCtx();
  const out = type === 'jpeg' ? cleanJpeg(bytes, o, ctx) : type === 'png' ? await cleanPng(bytes, o, ctx) : cleanWebp(bytes, o, ctx);
  const ai = analyze(ctx, MIME[type]);
  return {
    blob: new Blob([out], { type: MIME[type] }),
    mime: MIME[type],
    ext: EXT[type],
    format: type.toUpperCase(),
    findings: ctx.findings,
    kept: ctx.kept,
    gps: ctx.gps,
    dims: ctx.dims,
    ai,
    flags: flagsFor(ctx, ai),
    thumbnail: ctx.thumbnail ? new Blob([ctx.thumbnail], { type: 'image/jpeg' }) : null,
    current: currentFields(ctx, ai),
    reencoded: false,
  };
}

/* ------------------------------ Editor: read ------------------------------ */

/** Existing descriptive values, used to pre-fill the editor. */
function currentFields(ctx, ai) {
  const ex = ctx.exif || {};
  const find = (...labels) => {
    for (const g of ctx.findings) for (const it of g.items) if (labels.includes(it.label)) return it.value;
    return '';
  };
  const date = (ex.dateTaken || ex.dateDigitized || find('Date created', 'Create date') || '').trim();
  let dateTaken = '';
  const m = date.match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T]?(\d{2})?:?(\d{2})?:?(\d{2})?/);
  if (m) dateTaken = `${m[1]}-${m[2]}-${m[3]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}`;
  const level = ai.verdict.level;
  return {
    title: find('Title') || ex.xpTitle || '',
    description: ex.description || find('Description', 'Caption') || '',
    author: ex.artist || ex.xpAuthor || find('Creator', 'Author (by-line)') || '',
    copyright: ex.copyright || find('Rights', 'Copyright') || '',
    keywords: find('Keywords') || ex.xpKeywords || '',
    dateTaken,
    lat: ctx.gps && !ctx.gps.partial ? ctx.gps.lat.toFixed(6) : '',
    lon: ctx.gps && !ctx.gps.partial ? ctx.gps.lon.toFixed(6) : '',
    aiSource: level === 'ai' ? 'ai' : level === 'ai-edit' ? 'ai-edit' : '',
    aiTool: level === 'ai' || level === 'ai-edit' ? ai.generator || '' : '',
  };
}

/* ------------------------------ Editor: write ----------------------------- */

const te = new TextEncoder();
const be = (n, bytes) => {
  const b = new Uint8Array(bytes);
  for (let i = bytes - 1; i >= 0; i--) { b[i] = n & 0xff; n = Math.floor(n / 256); }
  return b;
};
const tAscii = (tag, s) => { const p = concat([te.encode(s), new Uint8Array(1)]); return { tag, type: 2, count: p.length, p }; };
const tShort = (tag, v) => ({ tag, type: 3, count: 1, p: be(v, 2) });
const tLong = (tag, v) => ({ tag, type: 4, count: 1, p: be(v, 4) });
const tBytes = (tag, arr, type = 1) => ({ tag, type, count: arr.length, p: Uint8Array.from(arr) });
const tRational = (tag, pairs) => ({ tag, type: 5, count: pairs.length, p: concat(pairs.flatMap(([n, d]) => [be(n, 4), be(d, 4)])) });

/** Serialise IFD0 (+ optional EXIF and GPS sub-IFDs) as a big-endian TIFF block. */
function serializeTiff(ifd0, exif, gps) {
  const lists = [ifd0, exif, gps];
  if (exif.length) ifd0.push({ tag: 0x8769, type: 4, count: 1, ptr: 1 });
  if (gps.length) ifd0.push({ tag: 0x8825, type: 4, count: 1, ptr: 2 });
  lists.forEach((l) => l.sort((a, b) => a.tag - b.tag));
  const ifdOff = [];
  let off = 8;
  for (const l of lists) {
    ifdOff.push(l.length ? off : 0);
    if (l.length) off += 2 + l.length * 12 + 4;
  }
  let dataOff = off;
  const extra = [];
  for (const l of lists) for (const e of l) {
    if (e.ptr) e.p = be(ifdOff[e.ptr], 4);
    if (e.p.length > 4) { e.at = dataOff; extra.push(e.p); dataOff += e.p.length + (e.p.length & 1); if (e.p.length & 1) extra.push(new Uint8Array(1)); }
  }
  const out = new Uint8Array(dataOff);
  out.set([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]);
  const dv = new DataView(out.buffer);
  lists.forEach((l, k) => {
    if (!l.length) return;
    let o = ifdOff[k];
    dv.setUint16(o, l.length);
    o += 2;
    for (const e of l) {
      dv.setUint16(o, e.tag);
      dv.setUint16(o + 2, e.type);
      dv.setUint32(o + 4, e.count);
      if (e.p.length > 4) dv.setUint32(o + 8, e.at);
      else out.set(e.p, o + 8);
      o += 12;
    }
    dv.setUint32(o, 0);
  });
  out.set(concat(extra), off);
  return out;
}

const toDms = (v) => {
  const a = Math.abs(v);
  const d = Math.floor(a);
  const m = Math.floor((a - d) * 60);
  const s = ((a - d) * 60 - m) * 60;
  return [[d, 1], [m, 1], [Math.round(s * 10000), 10000]];
};

function exifDate(iso) {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
  return m ? `${m[1]}:${m[2]}:${m[3]} ${m[4]}:${m[5]}:${m[6] || '00'}` : null;
}

function buildExif(f, orientation) {
  const ifd0 = [];
  const exif = [];
  const gps = [];
  if (orientation > 1) ifd0.push(tShort(0x0112, orientation));
  if (f.description) ifd0.push(tAscii(0x010e, f.description));
  if (f.author) ifd0.push(tAscii(0x013b, f.author));
  if (f.copyright) ifd0.push(tAscii(0x8298, f.copyright));
  if (f.aiSource && f.aiTool) ifd0.push(tAscii(0x0131, f.aiTool));
  const d = f.dateTaken && exifDate(f.dateTaken);
  if (d) exif.push(tBytes(0x9000, [...te.encode('0232')], 7), tAscii(0x9003, d), tAscii(0x9004, d));
  if (f.lat !== '' && f.lon !== '' && f.lat != null && f.lon != null) {
    const lat = +f.lat;
    const lon = +f.lon;
    gps.push(tBytes(0x0000, [2, 3, 0, 0]), tAscii(0x0001, lat < 0 ? 'S' : 'N'), tRational(0x0002, toDms(lat)), tAscii(0x0003, lon < 0 ? 'W' : 'E'), tRational(0x0004, toDms(lon)));
  }
  if (!ifd0.length && !exif.length && !gps.length) return null;
  return serializeTiff(ifd0, exif, gps);
}

const xmlEsc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const DST = {
  ai: 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
  'ai-edit': 'http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia',
};

function buildXmp(f) {
  const alt = (tag, v) => (v ? `<${tag}><rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(v)}</rdf:li></rdf:Alt></${tag}>` : '');
  const keywords = (f.keywords || '').split(',').map((k) => k.trim()).filter(Boolean);
  const attrs = [];
  if (DST[f.aiSource]) attrs.push(`Iptc4xmpExt:DigitalSourceType="${DST[f.aiSource]}"`);
  if (f.aiSource && f.aiTool) attrs.push(`xmp:CreatorTool="${xmlEsc(f.aiTool)}"`);
  if (f.dateTaken) attrs.push(`photoshop:DateCreated="${xmlEsc(f.dateTaken)}"`);
  const body = [
    alt('dc:title', f.title),
    alt('dc:description', f.description),
    f.author ? `<dc:creator><rdf:Seq><rdf:li>${xmlEsc(f.author)}</rdf:li></rdf:Seq></dc:creator>` : '',
    alt('dc:rights', f.copyright),
    keywords.length ? `<dc:subject><rdf:Bag>${keywords.map((k) => `<rdf:li>${xmlEsc(k)}</rdf:li>`).join('')}</rdf:Bag></dc:subject>` : '',
  ].join('');
  if (!attrs.length && !body) return null;
  return te.encode(
    '<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
      '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" ' +
      'xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/"' +
      (attrs.length ? ' ' + attrs.join(' ') : '') + '>' + body +
      '</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>',
  );
}

function injectJpeg(b, tiff, xmp) {
  let at = 2;
  if (b[2] === 0xff && b[3] === 0xe0) at = 4 + ((b[4] << 8) | b[5]);
  const app1 = (payload) => {
    const len = payload.length + 2;
    if (len > 0xffff) throw new Error('Metadata is too large for a JPEG segment. Shorten the text fields.');
    return concat([new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff]), payload]);
  };
  const segs = [];
  if (tiff) segs.push(app1(concat([te.encode('Exif\0\0'), tiff])));
  if (xmp) segs.push(app1(concat([te.encode('http://ns.adobe.com/xap/1.0/\0'), xmp])));
  return concat([b.subarray(0, at), ...segs, b.subarray(at)]);
}

function injectPng(b, tiff, xmp) {
  const parts = [];
  if (tiff) parts.push(pngChunk('eXIf', tiff));
  if (xmp) parts.push(pngChunk('iTXt', concat([te.encode('XML:com.adobe.xmp'), new Uint8Array([0, 0, 0, 0, 0]), xmp])));
  return concat([b.subarray(0, 33), ...parts, b.subarray(33)]);
}

function injectWebp(b, tiff, xmp, dims) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const chunks = [];
  let i = 12;
  let hasAlpha = false;
  while (i + 8 <= b.length) {
    const fourcc = ascii(b, i, 4);
    const size = dv.getUint32(i + 4, true);
    const end = Math.min(b.length, i + 8 + size + (size & 1));
    if (fourcc === 'ALPH') hasAlpha = true;
    if (fourcc === 'VP8L' && (b[i + 8 + 4] >> 4) & 1) hasAlpha = true;
    chunks.push({ fourcc, bytes: b.slice(i, end) });
    i = end;
  }
  const flagBits = (tiff ? 0x08 : 0) | (xmp ? 0x04 : 0);
  if (chunks[0]?.fourcc === 'VP8X') chunks[0].bytes[8] |= flagBits;
  else {
    const p = new Uint8Array(10);
    p[0] = flagBits | (hasAlpha ? 0x10 : 0);
    const w = dims.w - 1;
    const h = dims.h - 1;
    p.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 4);
    chunks.unshift({ bytes: concat([te.encode('VP8X'), new Uint8Array([10, 0, 0, 0]), p]) });
  }
  const riffChunk = (fourcc, data) => {
    const head = new Uint8Array(8);
    head.set(te.encode(fourcc));
    new DataView(head.buffer).setUint32(4, data.length, true);
    return concat([head, data, data.length & 1 ? new Uint8Array(1) : new Uint8Array(0)]);
  };
  if (tiff) chunks.push({ bytes: riffChunk('EXIF', tiff) });
  if (xmp) chunks.push({ bytes: riffChunk('XMP ', xmp) });
  const body = concat(chunks.map((c) => c.bytes));
  const header = b.slice(0, 12);
  new DataView(header.buffer).setUint32(4, body.length + 4, true);
  return concat([header, body]);
}

/**
 * Write descriptive metadata into an image. All existing metadata is removed
 * first (orientation and colour profile are kept); only the given fields are written.
 * Camera / capture fields are intentionally not supported.
 * @param {File|Blob} file
 * @param {{title?, description?, author?, copyright?, keywords?, dateTaken?, lat?, lon?, aiSource?, aiTool?}} fields
 */
export async function writeMetadata(file, fields) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = detectType(bytes);
  if (!type || type === 'gif') throw new Error('The editor supports JPEG, PNG and WebP images.');
  const f = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
  if (f.lat !== '' || f.lon !== '') {
    if (f.lat === '' || f.lon === '' || isNaN(+f.lat) || isNaN(+f.lon) || Math.abs(+f.lat) > 90 || Math.abs(+f.lon) > 180) {
      throw new Error('Location needs a valid latitude (−90 to 90) and longitude (−180 to 180).');
    }
  }
  const ctx = makeCtx();
  const o = { keepIcc: true, keepOrientation: false };
  const clean = type === 'jpeg' ? cleanJpeg(bytes, o, ctx) : type === 'png' ? await cleanPng(bytes, o, ctx) : cleanWebp(bytes, o, ctx);
  const tiff = buildExif(f, ctx.orientation || 1);
  const xmp = buildXmp(f);
  const out = type === 'jpeg' ? injectJpeg(clean, tiff, xmp) : type === 'png' ? injectPng(clean, tiff, xmp) : injectWebp(clean, tiff, xmp, ctx.dims);
  return new Blob([out], { type: MIME[type] });
}

/** Build an uncompressed ZIP from [{name, data: Uint8Array}]. */
export function makeZip(files) {
  const enc = new TextEncoder();
  const local = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const lh = new Uint8Array(30 + name.length);
    const l = new DataView(lh.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, 0x0800, true);
    l.setUint16(10, dosTime, true);
    l.setUint16(12, dosDate, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, f.data.length, true);
    l.setUint32(22, f.data.length, true);
    l.setUint16(26, name.length, true);
    lh.set(name, 30);

    const ch = new Uint8Array(46 + name.length);
    const c = new DataView(ch.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x0800, true);
    c.setUint16(12, dosTime, true);
    c.setUint16(14, dosDate, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, f.data.length, true);
    c.setUint32(24, f.data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    ch.set(name, 46);

    local.push(lh, f.data);
    central.push(ch);
    offset += lh.length + f.data.length;
  }
  const cd = concat(central);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, cd.length, true);
  e.setUint32(16, offset, true);
  return new Blob([...local, cd, end], { type: 'application/zip' });
}
