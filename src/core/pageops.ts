import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFNumber, StandardFonts, degrees, rgb, type PDFPage } from '@cantoo/pdf-lib';
import type { PDFDocumentProxy } from './pdfjs';
import { loadPdf, renderPageToCanvas, canvasToBytes } from './pdfjs';
import { col, loadLib } from './export';
import { FontEmbedder } from './fonts';
import { frameOf, rectToPdfBox, toPdf } from './geom';
import type { PdfObject, Rect, TextStyle } from '../types';

export interface OpResult {
  bytes: Uint8Array;
  /** newOrder[i] = old page index that now lives at i, or null for brand new pages */
  order: (number | null)[];
  rotated?: Record<number, number>; // old index -> clockwise delta
}

const save = (d: PDFDocument) => d.save({ useObjectStreams: true });

function identity(n: number) {
  return Array.from({ length: n }, (_, i) => i);
}

export async function rotatePages(bytes: Uint8Array, indices: number[], delta: number): Promise<OpResult> {
  const doc = await loadLib(bytes);
  const rotated: Record<number, number> = {};
  for (const i of indices) {
    const p = doc.getPage(i);
    p.setRotation(degrees((((p.getRotation().angle + delta) % 360) + 360) % 360));
    rotated[i] = delta;
  }
  return { bytes: await save(doc), order: identity(doc.getPageCount()), rotated };
}

/** Rebuild the page sequence: each entry is an existing index (duplicates allowed). */
export async function reorderPages(bytes: Uint8Array, order: number[]): Promise<OpResult> {
  const doc = await loadLib(bytes);
  const pages = doc.getPages();
  const used = new Set<number>();
  const seq: PDFPage[] = [];
  for (const idx of order) {
    if (used.has(idx)) {
      const [copy] = await doc.copyPages(doc, [idx]);
      seq.push(copy);
    } else {
      used.add(idx);
      seq.push(pages[idx]);
    }
  }
  for (let i = doc.getPageCount() - 1; i >= 0; i--) doc.removePage(i);
  for (const p of seq) doc.addPage(p);
  return { bytes: await save(doc), order: [...order] };
}

export async function deletePages(bytes: Uint8Array, indices: number[]): Promise<OpResult> {
  const doc = await loadLib(bytes);
  const n = doc.getPageCount();
  const del = new Set(indices);
  if (del.size >= n) throw new Error('A PDF must keep at least one page.');
  [...del].sort((a, b) => b - a).forEach((i) => doc.removePage(i));
  return { bytes: await save(doc), order: identity(n).filter((i) => !del.has(i)) };
}

export async function insertBlank(bytes: Uint8Array, at: number, count = 1, size?: [number, number]): Promise<OpResult> {
  const doc = await loadLib(bytes);
  const n = doc.getPageCount();
  const ref = doc.getPage(Math.min(Math.max(0, at - 1), n - 1));
  const s = size ?? [ref.getWidth(), ref.getHeight()];
  for (let k = 0; k < count; k++) doc.insertPage(at + k, s);
  const order: (number | null)[] = identity(n);
  order.splice(at, 0, ...Array(count).fill(null));
  return { bytes: await save(doc), order };
}

export async function insertFromPdf(bytes: Uint8Array, at: number, other: Uint8Array, pick?: number[]): Promise<OpResult> {
  const doc = await loadLib(bytes);
  const src = await loadLib(other);
  const idx = pick ?? identity(src.getPageCount());
  const copies = await doc.copyPages(src, idx);
  copies.forEach((p, k) => doc.insertPage(at + k, p));
  const order: (number | null)[] = identity(doc.getPageCount() - copies.length);
  order.splice(at, 0, ...Array(copies.length).fill(null));
  return { bytes: await save(doc), order };
}

export async function replacePage(bytes: Uint8Array, at: number, other: Uint8Array, otherIndex = 0): Promise<OpResult> {
  const doc = await loadLib(bytes);
  const src = await loadLib(other);
  const [copy] = await doc.copyPages(src, [otherIndex]);
  doc.removePage(at);
  doc.insertPage(at, copy);
  const order: (number | null)[] = identity(doc.getPageCount());
  order[at] = null;
  return { bytes: await save(doc), order };
}

export async function extractPages(bytes: Uint8Array, indices: number[]): Promise<Uint8Array> {
  const src = await loadLib(bytes);
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, indices);
  pages.forEach((p) => out.addPage(p));
  out.setProducer('Vellora PDF Studio');
  return save(out);
}

export async function mergePdfs(files: Uint8Array[]): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  for (const b of files) {
    const src = await loadLib(b);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  out.setProducer('Vellora PDF Studio');
  return save(out);
}

/** Parse "1-3, 5, 8-" style ranges into 0-based index groups. */
export function parseRanges(spec: string, total: number): number[][] {
  const groups: number[][] = [];
  for (const part of spec.split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    if (m) {
      const a = m[1] ? parseInt(m[1], 10) : 1;
      const b = m[2] ? parseInt(m[2], 10) : total;
      const g: number[] = [];
      for (let i = Math.max(1, a); i <= Math.min(total, b); i++) g.push(i - 1);
      if (g.length) groups.push(g);
    } else if (/^\d+$/.test(part)) {
      const v = parseInt(part, 10);
      if (v >= 1 && v <= total) groups.push([v - 1]);
    }
  }
  return groups;
}

export async function splitPdf(
  bytes: Uint8Array,
  mode: { kind: 'every'; n: number } | { kind: 'ranges'; spec: string } | { kind: 'bookmarks'; starts: number[] },
): Promise<Uint8Array[]> {
  const src = await loadLib(bytes);
  const total = src.getPageCount();
  let groups: number[][] = [];
  if (mode.kind === 'every') {
    for (let i = 0; i < total; i += mode.n) groups.push(identity(Math.min(mode.n, total - i)).map((k) => k + i));
  } else if (mode.kind === 'ranges') groups = parseRanges(mode.spec, total);
  else {
    const s = [...new Set([0, ...mode.starts])].sort((a, b) => a - b);
    s.forEach((st, i) => groups.push(identity((s[i + 1] ?? total) - st).map((k) => k + st)));
  }
  const out: Uint8Array[] = [];
  for (const g of groups) out.push(await extractPages(bytes, g));
  return out;
}

export async function cropPages(bytes: Uint8Array, indices: number[], viewRect: Rect, applyMedia = false): Promise<OpResult> {
  const doc = await loadLib(bytes);
  for (const i of indices) {
    const p = doc.getPage(i);
    const f = frameOf(p);
    const r = { x: Math.max(0, viewRect.x), y: Math.max(0, viewRect.y), w: Math.min(viewRect.w, f.viewW - viewRect.x), h: Math.min(viewRect.h, f.viewH - viewRect.y) };
    const [llx, lly, urx, ury] = rectToPdfBox(f, r);
    p.setCropBox(llx, lly, urx - llx, ury - lly);
    if (applyMedia) p.setMediaBox(llx, lly, urx - llx, ury - lly);
  }
  return { bytes: await save(doc), order: identity(doc.getPageCount()) };
}

export const PAPER: Record<string, [number, number]> = {
  A3: [841.89, 1190.55],
  A4: [595.28, 841.89],
  A5: [419.53, 595.28],
  Letter: [612, 792],
  Legal: [612, 1008],
  Tabloid: [792, 1224],
  Executive: [522, 756],
};

export async function resizePages(bytes: Uint8Array, indices: number[], size: [number, number], fit: 'scale' | 'canvas'): Promise<OpResult> {
  const doc = await loadLib(bytes);
  for (const i of indices) {
    const p = doc.getPage(i);
    const { width, height } = p.getSize();
    let [W, H] = size;
    if ((width > height) !== (W > H)) [W, H] = [H, W];
    if (fit === 'scale') {
      const s = Math.min(W / width, H / height);
      p.scaleContent(s, s);
      p.scaleAnnotations(s, s);
      const dx = (W - width * s) / 2;
      const dy = (H - height * s) / 2;
      p.translateContent(dx, dy);
    } else {
      p.translateContent((W - width) / 2, (H - height) / 2);
    }
    p.setMediaBox(0, 0, W, H);
    p.setCropBox(0, 0, W, H);
  }
  return { bytes: await save(doc), order: identity(doc.getPageCount()) };
}

// ---------------------------------------------------------------- stamping

export type Position = 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br';

export interface WatermarkOpts {
  kind: 'text' | 'image';
  text?: string;
  image?: string; // data url
  style: TextStyle;
  opacity: number;
  rotation: number;
  position: Position;
  scale: number; // image scale relative to page width (0-1)
  behind: boolean;
  pages: number[];
  tile?: boolean;
}

function anchorXY(pos: Position, W: number, H: number, w: number, h: number, margin: number) {
  const col = pos[1];
  const row = pos[0];
  const x = col === 'l' ? margin : col === 'r' ? W - w - margin : (W - w) / 2;
  const y = row === 't' ? margin : row === 'b' ? H - h - margin : (H - h) / 2;
  return { x, y };
}

async function dataUrlBytes(src: string) {
  const [head, b64] = src.split(',');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, jpeg: /jpe?g/.test(head) };
}

/** Move the most recently appended content stream(s) to the front so they render behind. */
function sendLastContentToBack(page: PDFPage, added: number) {
  const contents = page.node.normalizedEntries().Contents;
  if (!contents || added <= 0) return;
  const n = contents.size();
  const tail = [];
  for (let i = n - added; i < n; i++) tail.push(contents.get(i));
  for (let i = 0; i < added; i++) contents.remove(n - added);
  tail.reverse().forEach((t) => contents.insert(0, t));
}

function contentCount(page: PDFPage) {
  return page.node.normalizedEntries().Contents?.size() ?? 0;
}

export async function addWatermark(bytes: Uint8Array, o: WatermarkOpts): Promise<Uint8Array> {
  const doc = await loadLib(bytes);
  const fonts = new FontEmbedder(doc);
  const img = o.kind === 'image' && o.image ? await dataUrlBytes(o.image) : null;
  const embedded = img ? (img.jpeg ? await doc.embedJpg(img.bytes) : await doc.embedPng(img.bytes)) : null;
  for (const i of o.pages) {
    const page = doc.getPage(i);
    const f = frameOf(page);
    const before = contentCount(page);
    const place = (w: number, h: number, draw: (x: number, y: number) => void) => {
      if (o.tile) {
        const sx = w * 1.6 + 40;
        const sy = h * 3 + 60;
        for (let y = -sy / 2; y < f.viewH + sy; y += sy) for (let x = -sx / 2; x < f.viewW + sx; x += sx) draw(x, y);
      } else {
        const { x, y } = anchorXY(o.position, f.viewW, f.viewH, w, h, 36);
        draw(x, y);
      }
    };
    if (o.kind === 'text' && o.text) {
      const { font, text } = await fonts.get(o.style, o.text);
      const w = font.widthOfTextAtSize(text, o.style.size);
      const h = o.style.size;
      place(w, h, (x, y) => {
        // rotate about the text centre
        const ang = (-o.rotation * Math.PI) / 180;
        const cx = x + w / 2;
        const cy = y + h / 2;
        const ox = -w / 2;
        const oy = h * 0.35;
        const sx = cx + ox * Math.cos(ang) - oy * Math.sin(ang);
        const sy = cy + ox * Math.sin(ang) + oy * Math.cos(ang);
        const p = toPdf(f, sx, sy);
        page.drawText(text, { x: p.x, y: p.y, size: o.style.size, font, color: col(o.style.color), opacity: o.opacity, rotate: degrees(f.rot + o.rotation) });
      });
    } else if (embedded) {
      const w = f.viewW * o.scale;
      const h = (w * embedded.height) / embedded.width;
      place(w, h, (x, y) => {
        const p = toPdf(f, x, y + h);
        page.drawImage(embedded, { x: p.x, y: p.y, width: w, height: h, opacity: o.opacity, rotate: degrees(f.rot + o.rotation) });
      });
    }
    if (o.behind) sendLastContentToBack(page, contentCount(page) - before);
  }
  return save(doc);
}

export interface HeaderFooterOpts {
  slots: Partial<Record<'tl' | 'tc' | 'tr' | 'bl' | 'bc' | 'br', string>>;
  style: TextStyle;
  margin: number;
  startNumber: number;
  pages: number[];
  fileName: string;
}

/** Tokens: {page} {pages} {date} {time} {file} {bates} {roman} */
export function expandTokens(t: string, pageNo: number, total: number, file: string) {
  const now = new Date();
  return t
    .replace(/\{page\}/g, String(pageNo))
    .replace(/\{pages\}/g, String(total))
    .replace(/\{roman\}/g, toRoman(pageNo))
    .replace(/\{date\}/g, now.toLocaleDateString())
    .replace(/\{time\}/g, now.toLocaleTimeString())
    .replace(/\{file\}/g, file);
}

export function toRoman(n: number) {
  const m: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let s = '';
  for (const [v, r] of m) while (n >= v) {
    s += r;
    n -= v;
  }
  return s;
}

export async function addHeaderFooter(bytes: Uint8Array, o: HeaderFooterOpts): Promise<Uint8Array> {
  const doc = await loadLib(bytes);
  const fonts = new FontEmbedder(doc);
  const total = doc.getPageCount();
  for (const [k, i] of o.pages.entries()) {
    const page = doc.getPage(i);
    const f = frameOf(page);
    for (const [slot, tpl] of Object.entries(o.slots)) {
      if (!tpl) continue;
      const str = expandTokens(tpl, o.startNumber + k, total + o.startNumber - 1, o.fileName);
      const { font, text } = await fonts.get(o.style, str);
      const w = font.widthOfTextAtSize(text, o.style.size);
      const x = slot[1] === 'l' ? o.margin : slot[1] === 'r' ? f.viewW - o.margin - w : (f.viewW - w) / 2;
      const y = slot[0] === 't' ? o.margin + o.style.size : f.viewH - o.margin;
      const p = toPdf(f, x, y);
      page.drawText(text, { x: p.x, y: p.y, size: o.style.size, font, color: col(o.style.color), rotate: degrees(f.rot) });
    }
  }
  return save(doc);
}

export async function addBates(bytes: Uint8Array, prefix: string, start: number, digits: number, suffix: string, position: Position, style: TextStyle): Promise<Uint8Array> {
  const doc = await loadLib(bytes);
  const fonts = new FontEmbedder(doc);
  for (let i = 0; i < doc.getPageCount(); i++) {
    const page = doc.getPage(i);
    const f = frameOf(page);
    const label = `${prefix}${String(start + i).padStart(digits, '0')}${suffix}`;
    const { font, text } = await fonts.get(style, label);
    const w = font.widthOfTextAtSize(text, style.size);
    const { x, y } = anchorXY(position, f.viewW, f.viewH, w, style.size, 24);
    const p = toPdf(f, x, y + style.size);
    page.drawText(text, { x: p.x, y: p.y, size: style.size, font, color: col(style.color), rotate: degrees(f.rot) });
  }
  return save(doc);
}

export async function addBackground(bytes: Uint8Array, color: string, pages: number[], opacity = 1): Promise<Uint8Array> {
  const doc = await loadLib(bytes);
  for (const i of pages) {
    const page = doc.getPage(i);
    const before = contentCount(page);
    const b = page.getMediaBox();
    page.drawRectangle({ x: b.x, y: b.y, width: b.width, height: b.height, color: col(color), opacity });
    sendLastContentToBack(page, contentCount(page) - before);
  }
  return save(doc);
}

// ---------------------------------------------------------------- redaction

/**
 * True redaction: every page carrying redaction marks is rasterised with the
 * marked areas painted out, so the underlying text/vector data is destroyed.
 */
export async function applyRedactions(bytes: Uint8Array, objects: PdfObject[], dpi = 200, pdf?: PDFDocumentProxy): Promise<OpResult> {
  const reds = objects.filter((o) => o.type === 'redact') as Extract<PdfObject, { type: 'redact' }>[];
  const byPage = new Map<number, typeof reds>();
  reds.forEach((r) => byPage.set(r.page, [...(byPage.get(r.page) ?? []), r]));
  const proxy = pdf ?? (await loadPdf(bytes));
  const doc = await loadLib(bytes);
  const scale = dpi / 72;
  for (const [pi, marks] of byPage) {
    const pg = await proxy.getPage(pi + 1);
    const canvas = await renderPageToCanvas(pg, scale, { annotations: true, intent: 'print' });
    const ctx = canvas.getContext('2d')!;
    for (const m of marks) {
      ctx.fillStyle = m.fill;
      ctx.fillRect(m.rect.x * scale, m.rect.y * scale, m.rect.w * scale, m.rect.h * scale);
      if (m.overlayText) {
        ctx.fillStyle = '#ffffff';
        ctx.font = `${Math.min(m.rect.h * 0.6, 14) * scale}px Helvetica, Arial, sans-serif`;
        ctx.textBaseline = 'middle';
        ctx.fillText(m.overlayText, (m.rect.x + 3) * scale, (m.rect.y + m.rect.h / 2) * scale, (m.rect.w - 6) * scale);
      }
    }
    const png = await canvasToBytes(canvas, 'image/jpeg', 0.92);
    const img = await doc.embedJpg(png);
    const vw = canvas.width / scale;
    const vh = canvas.height / scale;
    const np = doc.insertPage(pi, [vw, vh]);
    np.drawImage(img, { x: 0, y: 0, width: vw, height: vh });
    doc.removePage(pi + 1);
  }
  // scrub metadata that may leak redacted content
  doc.setKeywords([]);
  doc.setSubject('');
  return { bytes: await save(doc), order: identity(doc.getPageCount()) };
}

// ---------------------------------------------------------------- compression

export interface CompressOpts {
  level: 'lossless' | 'balanced' | 'strong';
  imageQuality: number; // 0-1
  maxImageDim: number;
  dpi: number; // strong mode
  stripMetadata: boolean;
}

export async function compressPdf(bytes: Uint8Array, o: CompressOpts, onProgress?: (p: number) => void): Promise<Uint8Array> {
  if (o.level === 'strong') {
    const proxy = await loadPdf(bytes);
    const out = await PDFDocument.create();
    for (let i = 1; i <= proxy.numPages; i++) {
      const pg = await proxy.getPage(i);
      const canvas = await renderPageToCanvas(pg, o.dpi / 72);
      const jpg = await out.embedJpg(await canvasToBytes(canvas, 'image/jpeg', o.imageQuality));
      const vp = pg.getViewport({ scale: 1 });
      const p = out.addPage([vp.width, vp.height]);
      p.drawImage(jpg, { x: 0, y: 0, width: vp.width, height: vp.height });
      onProgress?.(i / proxy.numPages);
    }
    return save(out);
  }
  const doc = await loadLib(bytes);
  if (o.level === 'balanced') {
    const objs = doc.context.enumerateIndirectObjects();
    let k = 0;
    for (const [ref, obj] of objs) {
      k++;
      if (!(obj instanceof PDFRawStream)) continue;
      const d = obj.dict;
      if (d.get(PDFName.of('Subtype'))?.toString() !== '/Image') continue;
      const filter = d.get(PDFName.of('Filter'))?.toString() ?? '';
      if (!filter.includes('DCTDecode') || filter.includes('[')) continue;
      const cs = d.get(PDFName.of('ColorSpace'))?.toString() ?? '';
      if (cs.includes('CMYK')) continue;
      try {
        const blob = new Blob([obj.contents.slice()], { type: 'image/jpeg' });
        const bmp = await createImageBitmap(blob);
        const s = Math.min(1, o.maxImageDim / Math.max(bmp.width, bmp.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(bmp.width * s));
        c.height = Math.max(1, Math.round(bmp.height * s));
        c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
        const nb = await canvasToBytes(c, 'image/jpeg', o.imageQuality);
        if (nb.length < obj.contents.length) {
          const nd = d.clone(doc.context);
          nd.set(PDFName.of('Width'), PDFNumber.of(c.width));
          nd.set(PDFName.of('Height'), PDFNumber.of(c.height));
          nd.set(PDFName.of('Length'), PDFNumber.of(nb.length));
          nd.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
          nd.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
          nd.delete(PDFName.of('DecodeParms'));
          nd.delete(PDFName.of('Decode'));
          doc.context.assign(ref, PDFRawStream.of(nd, nb));
        }
      } catch {
        /* leave image untouched */
      }
      if (k % 20 === 0) onProgress?.(k / objs.length);
    }
  }
  if (o.stripMetadata) {
    const cat = doc.catalog;
    cat.delete(PDFName.of('Metadata'));
    // scripts, auto-run actions and embedded files
    cat.delete(PDFName.of('OpenAction'));
    cat.delete(PDFName.of('AA'));
    const names = cat.lookup(PDFName.of('Names'));
    if (names instanceof PDFDict) {
      names.delete(PDFName.of('JavaScript'));
      names.delete(PDFName.of('EmbeddedFiles'));
    }
    for (const page of doc.getPages()) {
      page.node.delete(PDFName.of('AA'));
      const annots = page.node.Annots();
      if (!annots) continue;
      for (let k = annots.size() - 1; k >= 0; k--) {
        const a = annots.lookup(k);
        if (!(a instanceof PDFDict)) continue;
        a.delete(PDFName.of('AA'));
        const act = a.lookup(PDFName.of('A'));
        if (act instanceof PDFDict && String(act.lookup(PDFName.of('S'))) === '/JavaScript') a.delete(PDFName.of('A'));
        if (String(a.lookup(PDFName.of('Subtype'))) === '/FileAttachment') annots.remove(k);
      }
    }
    doc.setTitle('');
    doc.setAuthor('');
    doc.setKeywords([]);
    doc.setSubject('');
    doc.setCreator('');
    doc.setProducer('');
  }
  return save(doc);
}

// ---------------------------------------------------------------- security

export interface ProtectOpts {
  userPassword?: string;
  ownerPassword?: string;
  algorithm: 'AES-256' | 'AES-128' | 'RC4-128';
  printing: false | 'lowResolution' | 'highResolution';
  modifying: boolean;
  copying: boolean;
  annotating: boolean;
  fillingForms: boolean;
  contentAccessibility: boolean;
  documentAssembly: boolean;
}

export async function protectPdf(bytes: Uint8Array, o: ProtectOpts): Promise<Uint8Array> {
  const doc = await loadLib(bytes);
  (doc as any).encrypt({
    userPassword: o.userPassword || '',
    ownerPassword: o.ownerPassword || o.userPassword || Math.random().toString(36).slice(2) + 'Vx',
    algorithm: o.algorithm,
    permissions: {
      printing: o.printing,
      modifying: o.modifying,
      copying: o.copying,
      annotating: o.annotating,
      fillingForms: o.fillingForms,
      contentAccessibility: o.contentAccessibility,
      documentAssembly: o.documentAssembly,
    },
  });
  return doc.save({ useObjectStreams: false });
}

/** Decrypt an encrypted PDF (password must be right) and return plain bytes. */
export async function decryptPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { password, ignoreEncryption: false } as any);
  return doc.save({ useObjectStreams: true });
}

export async function flattenAll(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await loadLib(bytes);
  try {
    doc.getForm().flatten();
  } catch {
    /* no form */
  }
  return save(doc);
}

export async function rasterizeFlatten(bytes: Uint8Array, dpi = 150): Promise<Uint8Array> {
  return compressPdf(bytes, { level: 'strong', dpi, imageQuality: 0.9, maxImageDim: 4000, stripMetadata: false });
}

export async function imagesToPdf(images: { bytes: Uint8Array; type: string }[], paper: 'fit' | keyof typeof PAPER, margin = 0): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  for (const im of images) {
    let bytes = im.bytes;
    let jpeg = /jpe?g/.test(im.type);
    if (!jpeg && !/png/.test(im.type)) {
      // convert webp/gif/bmp/svg via canvas
      const bmp = await createImageBitmap(new Blob([bytes.slice()], { type: im.type }));
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      c.getContext('2d')!.drawImage(bmp, 0, 0);
      bytes = await canvasToBytes(c, 'image/png');
      jpeg = false;
    }
    const img = jpeg ? await out.embedJpg(bytes) : await out.embedPng(bytes);
    if (paper === 'fit') {
      const p = out.addPage([img.width + margin * 2, img.height + margin * 2]);
      p.drawImage(img, { x: margin, y: margin, width: img.width, height: img.height });
    } else {
      let [W, H] = PAPER[paper];
      if (img.width > img.height) [W, H] = [H, W];
      const s = Math.min((W - margin * 2) / img.width, (H - margin * 2) / img.height);
      const p = out.addPage([W, H]);
      p.drawImage(img, { x: (W - img.width * s) / 2, y: (H - img.height * s) / 2, width: img.width * s, height: img.height * s });
    }
  }
  out.setProducer('Vellora PDF Studio');
  return save(out);
}

export async function blankPdf(size: [number, number] = PAPER.A4, pages = 1) {
  const out = await PDFDocument.create();
  for (let i = 0; i < pages; i++) out.addPage(size);
  out.setProducer('Vellora PDF Studio');
  return save(out);
}

export { StandardFonts, rgb };
