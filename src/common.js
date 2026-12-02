/* Small helpers shared by the image and document cleaners. */

export const ascii = (b, off, len) => {
  let s = '';
  const end = Math.min(off + len, b.length);
  for (let i = off; i < end; i++) s += String.fromCharCode(b[i]);
  return s;
};
export const startsWith = (b, str, off = 0) => ascii(b, off, str.length) === str;
export const utf8 = new TextDecoder('utf-8');
export const truncate = (s, n = 400) => (s.length > n ? s.slice(0, n) + '…' : s);

/** Error carrying a code the UI can translate (see err* keys in locales.js). */
export const codedError = (code) => Object.assign(new Error(code), { code });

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
export function crc32(bytes, start = 0, end = bytes.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function concat(parts) {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function pipe(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const hasStreams = () => typeof DecompressionStream !== 'undefined' && typeof CompressionStream !== 'undefined';

/** zlib inflate; returns null on failure or when unsupported. */
export async function inflate(bytes, format = 'deflate') {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    return await pipe(bytes, new DecompressionStream(format));
  } catch {
    return null;
  }
}
export async function deflate(bytes, format = 'deflate') {
  if (!hasStreams()) throw codedError('old');
  return pipe(bytes, new CompressionStream(format));
}
export function requireStreams() {
  if (!hasStreams()) throw codedError('old');
}

export const unescapeXml = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

export function xmpSummary(bytes) {
  const text = typeof bytes === 'string' ? bytes : utf8.decode(bytes);
  const items = [];
  const grab = (label, re) => {
    const m = text.match(re);
    if (m && m[1].trim()) items.push({ label, value: truncate(unescapeXml(m[1].trim()), 200) });
  };
  grab('Creator tool', /CreatorTool(?:="|>)([^"<]+)/);
  grab('Creator', /<dc:creator>[\s\S]*?<rdf:li[^>]*>([^<]+)/);
  grab('Title', /<dc:title>[\s\S]*?<rdf:li[^>]*>([^<]+)/);
  grab('Rights', /<dc:rights>[\s\S]*?<rdf:li[^>]*>([^<]+)/);
  grab('Producer', /pdf:Producer(?:="|>)([^"<]+)/);
  grab('Create date', /CreateDate(?:="|>)([^"<]+)/);
  grab('Modify date', /ModifyDate(?:="|>)([^"<]+)/);
  grab('Document ID', /DocumentID(?:="|>)([^"<]+)/);
  if (/photoshop:History|xmpMM:History/.test(text)) items.push({ label: 'Edit history', value: 'Editing history present' });
  if (/GPSLatitude/.test(text)) items.push({ label: 'Location', value: 'GPS coordinates in XMP' });
  items.push({ label: 'Size', value: formatBytes(typeof bytes === 'string' ? bytes.length : bytes.length) });
  return items;
}

/* ---------------------------------- ZIP ---------------------------------- */

const rd16 = (b, o) => b[o] | (b[o + 1] << 8);
const rd32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** Read a ZIP's entries (raw, still compressed) from its central directory. */
export function readZip(b) {
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 5 && b[i + 3] === 6) { eocd = i; break; }
  }
  if (eocd < 0) throw codedError('corrupt');
  const count = rd16(b, eocd + 10);
  const cdOff = rd32(b, eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff) throw codedError('unsupported'); // ZIP64
  const entries = [];
  let p = cdOff;
  for (let k = 0; k < count; k++) {
    if (p + 46 > b.length || rd32(b, p) !== 0x02014b50) throw codedError('corrupt');
    const flags = rd16(b, p + 8);
    const nlen = rd16(b, p + 28);
    const lo = rd32(b, p + 42);
    const csize = rd32(b, p + 20);
    if (flags & 1) throw codedError('encrypted');
    if (lo + 30 > b.length || rd32(b, lo) !== 0x04034b50) throw codedError('corrupt');
    const ds = lo + 30 + rd16(b, lo + 26) + rd16(b, lo + 28);
    if (ds + csize > b.length) throw codedError('corrupt');
    const nameBytes = b.slice(p + 46, p + 46 + nlen);
    entries.push({
      name: utf8.decode(nameBytes),
      nameBytes,
      method: rd16(b, p + 10),
      crc: rd32(b, p + 16),
      usize: rd32(b, p + 24),
      data: b.subarray(ds, ds + csize),
    });
    p += 46 + nlen + rd16(b, p + 30) + rd16(b, p + 32);
  }
  return entries;
}

export async function zipEntryBytes(e) {
  if (e.method === 0) return e.data;
  if (e.method !== 8) throw codedError('unsupported');
  const out = await inflate(e.data, 'deflate-raw');
  if (!out) throw codedError('corrupt');
  return out;
}

/**
 * Write a ZIP. Entries: { nameBytes, method, crc, usize, data } where data is
 * already in its final (stored or raw-deflated) form. Timestamps are fixed to
 * 1980-01-01 unless `date` is given, and no extra fields or comments are written.
 */
export function writeZip(entries, { date, type = 'application/zip' } = {}) {
  let dosTime = 0;
  let dosDate = (1 << 5) | 1;
  if (date) {
    dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    dosDate = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  }
  const local = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = e.nameBytes;
    const flags = name.some((c) => c > 0x7f) ? 0x0800 : 0;
    const lh = new Uint8Array(30 + name.length);
    const l = new DataView(lh.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint16(6, flags, true);
    l.setUint16(8, e.method, true);
    l.setUint16(10, dosTime, true);
    l.setUint16(12, dosDate, true);
    l.setUint32(14, e.crc, true);
    l.setUint32(18, e.data.length, true);
    l.setUint32(22, e.usize, true);
    l.setUint16(26, name.length, true);
    lh.set(name, 30);

    const ch = new Uint8Array(46 + name.length);
    const c = new DataView(ch.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, flags, true);
    c.setUint16(10, e.method, true);
    c.setUint16(12, dosTime, true);
    c.setUint16(14, dosDate, true);
    c.setUint32(16, e.crc, true);
    c.setUint32(20, e.data.length, true);
    c.setUint32(24, e.usize, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    ch.set(name, 46);

    local.push(lh, e.data);
    central.push(ch);
    offset += lh.length + e.data.length;
  }
  const cd = concat(central);
  const end = new Uint8Array(22);
  const v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, entries.length, true);
  v.setUint16(10, entries.length, true);
  v.setUint32(12, cd.length, true);
  v.setUint32(16, offset, true);
  return new Blob([...local, cd, end], { type });
}
