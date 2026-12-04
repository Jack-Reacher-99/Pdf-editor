import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import PptxGenJS from 'pptxgenjs';
import { AlignmentType, Document, HeadingLevel, ImageRun, PageBreak, Packer, Paragraph, TextRun as DocxRun } from 'docx';
import { PDFDocument, PDFFont, StandardFonts, rgb, type PDFPage } from '@cantoo/pdf-lib';
import { canvasToBytes, closePdf, loadPdf, renderPageToCanvas, type PDFDocumentProxy } from './pdfjs';
import { getFontInfo, getPageText, groupBlocks, type TextRun } from './text';
import { sanitizeWinAnsi } from './fonts';
import { PAPER } from './pageops';

type Progress = (p: number, msg?: string) => void;

export type ExportFormat = 'docx' | 'xlsx' | 'csv' | 'pptx' | 'png' | 'jpg' | 'webp' | 'txt' | 'html' | 'md' | 'json' | 'svg';

export const EXPORT_FORMATS: { id: ExportFormat; label: string; ext: string; group: string }[] = [
  { id: 'docx', label: 'Microsoft Word', ext: 'docx', group: 'Office' },
  { id: 'xlsx', label: 'Microsoft Excel', ext: 'xlsx', group: 'Office' },
  { id: 'pptx', label: 'Microsoft PowerPoint', ext: 'pptx', group: 'Office' },
  { id: 'csv', label: 'CSV table', ext: 'csv', group: 'Data' },
  { id: 'json', label: 'Structured JSON', ext: 'json', group: 'Data' },
  { id: 'png', label: 'PNG images', ext: 'png', group: 'Image' },
  { id: 'jpg', label: 'JPEG images', ext: 'jpg', group: 'Image' },
  { id: 'webp', label: 'WebP images', ext: 'webp', group: 'Image' },
  { id: 'svg', label: 'SVG (embedded raster + text)', ext: 'svg', group: 'Image' },
  { id: 'txt', label: 'Plain text', ext: 'txt', group: 'Text' },
  { id: 'md', label: 'Markdown', ext: 'md', group: 'Text' },
  { id: 'html', label: 'HTML web page', ext: 'html', group: 'Text' },
];

export interface ConvertOptions {
  pages?: number[]; // 0-based; default all
  dpi?: number;
  quality?: number;
  docxMode?: 'flow' | 'exact';
  xlsxOneSheet?: boolean;
  pptxMode?: 'picture' | 'text';
}

export interface ConvertResult {
  blob: Blob;
  ext: string;
}

const pagesOf = (pdf: PDFDocumentProxy, o: ConvertOptions) => o.pages ?? Array.from({ length: pdf.numPages }, (_, i) => i);

async function runsWithFonts(pdf: PDFDocumentProxy, i: number) {
  const page = await pdf.getPage(i + 1);
  await page.getOperatorList(); // makes font objects available
  const pt = await getPageText(page, i);
  const vp = page.getViewport({ scale: 1 });
  const font = (r: TextRun) => {
    const fi = getFontInfo(page, r.fontId);
    let family = r.family;
    if (fi?.data) family = fontkitFamily(fi.data) ?? family;
    return { bold: !!fi?.bold, italic: !!fi?.italic, family };
  };
  return { page, pt, vp, font };
}

let fkCache: any;
function fontkitFamily(data: Uint8Array): string | null {
  try {
    if (!fkCache) return null;
    const f = fkCache.create(data);
    return (f.familyName || f.postscriptName || '').replace(/^[A-Z]{6}\+/, '') || null;
  } catch {
    return null;
  }
}
import('@pdf-lib/fontkit').then((m) => (fkCache = (m as any).default ?? m));

function officeFamily(family: string) {
  const f = family.toLowerCase();
  if (f === 'serif') return 'Times New Roman';
  if (f === 'sans-serif') return 'Arial';
  if (f === 'monospace') return 'Courier New';
  return family.replace(/[-,](Bold|Italic|Regular|Oblique|BoldItalic|MT|PS).*$/i, '').replace(/MT$|PS$/, '') || 'Arial';
}

function median(nums: number[]) {
  if (!nums.length) return 11;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export async function exportPdf(bytes: Uint8Array, fmt: ExportFormat, o: ConvertOptions = {}, progress?: Progress): Promise<ConvertResult> {
  const pdf = await loadPdf(bytes);
  try {
    switch (fmt) {
      case 'docx':
        return { blob: await toDocx(pdf, o, progress), ext: 'docx' };
      case 'xlsx':
      case 'csv':
        return toSheet(pdf, o, fmt, progress);
      case 'pptx':
        return { blob: await toPptx(pdf, o, progress), ext: 'pptx' };
      case 'png':
      case 'jpg':
      case 'webp':
        return toImages(pdf, o, fmt, progress);
      case 'svg':
        return toSvg(pdf, o, progress);
      case 'txt':
        return { blob: new Blob([await toText(pdf, o)], { type: 'text/plain' }), ext: 'txt' };
      case 'md':
        return { blob: new Blob([await toMarkdown(pdf, o)], { type: 'text/markdown' }), ext: 'md' };
      case 'html':
        return { blob: new Blob([await toHtml(pdf, o, progress)], { type: 'text/html' }), ext: 'html' };
      case 'json':
        return { blob: new Blob([await toJson(pdf, o)], { type: 'application/json' }), ext: 'json' };
    }
  } finally {
    closePdf(pdf);
  }
}

export async function toText(pdf: PDFDocumentProxy, o: ConvertOptions = {}) {
  const out: string[] = [];
  for (const i of pagesOf(pdf, o)) {
    const page = await pdf.getPage(i + 1);
    const pt = await getPageText(page, i);
    out.push(groupBlocks(pt.runs).map((b) => b.lines.map((l) => l.text).join('\n')).join('\n\n'));
  }
  return out.join('\n\n\f\n\n');
}

async function toMarkdown(pdf: PDFDocumentProxy, o: ConvertOptions) {
  const out: string[] = [];
  for (const i of pagesOf(pdf, o)) {
    const { pt, font } = await runsWithFonts(pdf, i);
    const blocks = groupBlocks(pt.runs);
    const body = median(blocks.map((b) => b.size));
    for (const b of blocks) {
      const text = b.lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const f = font(b.lines[0]);
      if (b.size > body * 1.6) out.push(`# ${text}`);
      else if (b.size > body * 1.3) out.push(`## ${text}`);
      else if (b.size > body * 1.1 || (f.bold && text.length < 90)) out.push(`### ${text}`);
      else if (/^[•●▪◦\-–*]\s*/.test(text)) out.push(`- ${text.replace(/^[•●▪◦\-–*]\s*/, '')}`);
      else if (/^\d+[.)]\s/.test(text)) out.push(text);
      else out.push(f.italic ? `*${text}*` : text);
    }
    out.push('\n---\n');
  }
  return out.join('\n\n');
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

async function toHtml(pdf: PDFDocumentProxy, o: ConvertOptions, progress?: Progress) {
  const pages: string[] = [];
  const list = pagesOf(pdf, o);
  for (const [k, i] of list.entries()) {
    const { pt, font } = await runsWithFonts(pdf, i);
    const blocks = groupBlocks(pt.runs);
    const body = median(blocks.map((b) => b.size));
    const parts: string[] = [];
    for (const b of blocks) {
      const f = font(b.lines[0]);
      const text = esc(b.lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim());
      if (!text) continue;
      const style = `font-family:'${officeFamily(f.family)}';font-size:${(b.size * 1.333).toFixed(1)}px;${f.bold ? 'font-weight:700;' : ''}${f.italic ? 'font-style:italic;' : ''}`;
      const tag = b.size > body * 1.6 ? 'h1' : b.size > body * 1.3 ? 'h2' : b.size > body * 1.1 ? 'h3' : 'p';
      parts.push(`<${tag} style="${style}">${text}</${tag}>`);
    }
    pages.push(`<section class="page" id="page-${i + 1}">\n${parts.join('\n')}\n</section>`);
    progress?.((k + 1) / list.length);
  }
  const title = esc(((await pdf.getMetadata().catch(() => null))?.info as any)?.Title || 'Converted document');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>body{background:#eef0f4;margin:0;padding:24px;font-family:Arial,sans-serif;color:#1d2230}
.page{background:#fff;max-width:820px;margin:0 auto 24px;padding:56px 64px;box-shadow:0 2px 14px rgba(0,0,0,.08);border-radius:6px}
p{line-height:1.45;margin:0 0 .7em}h1,h2,h3{line-height:1.2;margin:.4em 0 .5em}</style>
</head><body>
${pages.join('\n')}
<footer style="text-align:center;color:#888;font-size:12px">Converted with Vellora PDF Studio</footer>
</body></html>`;
}

async function toJson(pdf: PDFDocumentProxy, o: ConvertOptions) {
  const meta = await pdf.getMetadata().catch(() => null);
  const pages = [];
  for (const i of pagesOf(pdf, o)) {
    const { pt, vp, font } = await runsWithFonts(pdf, i);
    pages.push({
      page: i + 1,
      width: vp.width,
      height: vp.height,
      runs: pt.runs.map((r) => ({ text: r.text, x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.w.toFixed(2), h: +r.h.toFixed(2), size: +r.size.toFixed(2), ...font(r) })),
    });
  }
  return JSON.stringify({ info: meta?.info ?? {}, pages }, null, 2);
}

async function toDocx(pdf: PDFDocumentProxy, o: ConvertOptions, progress?: Progress): Promise<Blob> {
  const list = pagesOf(pdf, o);
  const sections: any[] = [];
  for (const [k, i] of list.entries()) {
    const { page, pt, vp, font } = await runsWithFonts(pdf, i);
    const children: Paragraph[] = [];
    if (o.docxMode === 'exact') {
      const canvas = await renderPageToCanvas(page, (o.dpi ?? 150) / 72);
      const png = await canvasToBytes(canvas, 'image/png');
      children.push(
        new Paragraph({
          children: [new ImageRun({ type: 'png', data: png, transformation: { width: vp.width * 1.333 - 2, height: vp.height * 1.333 - 2 } } as any)],
        }),
      );
    } else {
      const blocks = groupBlocks(pt.runs);
      const body = median(blocks.map((b) => b.size));
      const left = Math.min(...blocks.map((b) => b.x), 72);
      for (const b of blocks) {
        const f = font(b.lines[0]);
        const text = b.lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const center = Math.abs(b.x + b.w / 2 - vp.width / 2) < 12 && b.w < vp.width * 0.7;
        children.push(
          new Paragraph({
            heading: b.size > body * 1.6 ? HeadingLevel.HEADING_1 : b.size > body * 1.3 ? HeadingLevel.HEADING_2 : undefined,
            alignment: center ? AlignmentType.CENTER : AlignmentType.LEFT,
            indent: { left: Math.max(0, Math.round((b.x - left) * 20)) },
            spacing: { after: Math.round(b.size * 8) },
            children: [
              new DocxRun({
                text,
                bold: f.bold,
                italics: f.italic,
                size: Math.round(b.size * 2),
                font: officeFamily(f.family),
                color: '000000',
              }),
            ],
          }),
        );
      }
      if (!children.length) children.push(new Paragraph({ children: [new DocxRun('')] }));
    }
    sections.push({
      properties: {
        page: {
          size: { width: Math.round(vp.width * 20), height: Math.round(vp.height * 20) },
          margin: o.docxMode === 'exact' ? { top: 0, bottom: 0, left: 0, right: 0 } : { top: 1080, bottom: 1080, left: 1080, right: 1080 },
        },
      },
      children,
    });
    progress?.((k + 1) / list.length, `Page ${i + 1}`);
  }
  const doc = new Document({ creator: 'Vellora PDF Studio', sections });
  void PageBreak;
  return Packer.toBlob(doc);
}

async function toSheet(pdf: PDFDocumentProxy, o: ConvertOptions, fmt: 'xlsx' | 'csv', progress?: Progress): Promise<ConvertResult> {
  const wb = XLSX.utils.book_new();
  const all: (string | number)[][] = [];
  const list = pagesOf(pdf, o);
  for (const [k, i] of list.entries()) {
    const page = await pdf.getPage(i + 1);
    const pt = await getPageText(page, i);
    const rows = tableFromRuns(pt.runs);
    if (fmt === 'csv' || o.xlsxOneSheet) all.push(...rows, []);
    else XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), `Page ${i + 1}`);
    progress?.((k + 1) / list.length);
  }
  if (fmt === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(XLSX.utils.aoa_to_sheet(all));
    return { blob: new Blob([csv], { type: 'text/csv' }), ext: 'csv' };
  }
  if (o.xlsxOneSheet) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(all), 'Document');
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  return { blob: new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), ext: 'xlsx' };
}

/** Rebuild a grid from positioned runs: rows by baseline, columns by clustered x starts. */
export function tableFromRuns(runs: TextRun[]): (string | number)[][] {
  const sorted = [...runs].sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const rows: TextRun[][] = [];
  for (const r of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last[0].baseline - r.baseline) < r.size * 0.4) last.push(r);
    else rows.push([r]);
  }
  const xs = sorted.map((r) => r.x).sort((a, b) => a - b);
  const cols: number[] = [];
  for (const x of xs) if (!cols.length || x - cols[cols.length - 1] > 14) cols.push(x);
  const colOf = (x: number) => {
    let best = 0;
    for (let c = 0; c < cols.length; c++) if (cols[c] <= x + 3) best = c;
    return best;
  };
  return rows.map((row) => {
    const cells: (string | number)[] = Array(cols.length).fill('');
    for (const r of row.sort((a, b) => a.x - b.x)) {
      const c = colOf(r.x);
      const t = r.text.trim();
      const num = /^-?[\d,]*\.?\d+%?$/.test(t) && !/^0\d/.test(t) ? parseFloat(t.replace(/,/g, '')) : NaN;
      cells[c] = cells[c] ? `${cells[c]} ${t}` : Number.isFinite(num) && !t.endsWith('%') ? num : t;
    }
    while (cells.length && cells[cells.length - 1] === '') cells.pop();
    return cells;
  });
}

async function toPptx(pdf: PDFDocumentProxy, o: ConvertOptions, progress?: Progress): Promise<Blob> {
  const pptx = new PptxGenJS();
  const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
  const W = first.width / 72;
  const H = first.height / 72;
  pptx.defineLayout({ name: 'PDF', width: W, height: H });
  pptx.layout = 'PDF';
  const list = pagesOf(pdf, o);
  for (const [k, i] of list.entries()) {
    const { page, pt, vp, font } = await runsWithFonts(pdf, i);
    const slide = pptx.addSlide();
    const sx = W / (vp.width / 72);
    const sy = H / (vp.height / 72);
    if (o.pptxMode === 'text') {
      for (const r of pt.runs) {
        const f = font(r);
        slide.addText(r.text, {
          x: (r.x / 72) * sx,
          y: (r.y / 72) * sy,
          w: Math.max(0.3, (r.w / 72) * sx * 1.08),
          h: (r.h / 72) * sy,
          fontSize: r.size,
          fontFace: officeFamily(f.family),
          bold: f.bold,
          italic: f.italic,
          margin: 0,
          valign: 'top',
          color: '000000',
        });
      }
    } else {
      const canvas = await renderPageToCanvas(page, (o.dpi ?? 150) / 72);
      slide.addImage({ data: canvas.toDataURL('image/png'), x: 0, y: 0, w: W, h: H });
      slide.addNotes(pt.runs.map((r) => r.text).join(' '));
    }
    progress?.((k + 1) / list.length);
  }
  const out = (await pptx.write({ outputType: 'blob' })) as Blob;
  return out;
}

async function toImages(pdf: PDFDocumentProxy, o: ConvertOptions, fmt: 'png' | 'jpg' | 'webp', progress?: Progress): Promise<ConvertResult> {
  const list = pagesOf(pdf, o);
  const mime = fmt === 'jpg' ? 'image/jpeg' : `image/${fmt}`;
  const blobs: Blob[] = [];
  for (const [k, i] of list.entries()) {
    const page = await pdf.getPage(i + 1);
    const c = await renderPageToCanvas(page, (o.dpi ?? 150) / 72);
    blobs.push(new Blob([await canvasToBytes(c, mime, o.quality ?? 0.9)], { type: mime }));
    progress?.((k + 1) / list.length);
  }
  if (blobs.length === 1) return { blob: blobs[0], ext: fmt };
  const zip = new JSZip();
  blobs.forEach((b, k) => zip.file(`page-${String(list[k] + 1).padStart(3, '0')}.${fmt}`, b));
  return { blob: await zip.generateAsync({ type: 'blob' }), ext: 'zip' };
}

async function toSvg(pdf: PDFDocumentProxy, o: ConvertOptions, progress?: Progress): Promise<ConvertResult> {
  const list = pagesOf(pdf, o);
  const files: { name: string; svg: string }[] = [];
  for (const [k, i] of list.entries()) {
    const page = await pdf.getPage(i + 1);
    const vp = page.getViewport({ scale: 1 });
    const pt = await getPageText(page, i);
    const c = await renderPageToCanvas(page, (o.dpi ?? 150) / 72);
    const text = pt.runs
      .map((r) => `<text x="${r.x.toFixed(2)}" y="${r.baseline.toFixed(2)}" font-size="${r.size.toFixed(2)}" textLength="${r.w.toFixed(2)}" lengthAdjust="spacingAndGlyphs" fill="transparent">${esc(r.text)}</text>`)
      .join('\n');
    files.push({
      name: `page-${String(i + 1).padStart(3, '0')}.svg`,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${vp.width}" height="${vp.height}" viewBox="0 0 ${vp.width} ${vp.height}">\n<image width="${vp.width}" height="${vp.height}" xlink:href="${c.toDataURL('image/png')}"/>\n${text}\n</svg>`,
    });
    progress?.((k + 1) / list.length);
  }
  if (files.length === 1) return { blob: new Blob([files[0].svg], { type: 'image/svg+xml' }), ext: 'svg' };
  const zip = new JSZip();
  files.forEach((f) => zip.file(f.name, f.svg));
  return { blob: await zip.generateAsync({ type: 'blob' }), ext: 'zip' };
}

// ====================================================================== create PDF from other formats

export interface RichRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  mono?: boolean;
  size?: number;
  color?: string;
}
export type RichBlock =
  | { kind: 'h1' | 'h2' | 'h3' | 'h4' | 'p' | 'li' | 'oli' | 'quote' | 'pre'; runs: RichRun[]; index?: number; align?: 'left' | 'center' | 'right' }
  | { kind: 'table'; rows: string[][]; header?: boolean }
  | { kind: 'img'; bytes: Uint8Array; mime: string; width?: number }
  | { kind: 'hr' }
  | { kind: 'pagebreak' };

export interface LayoutOptions {
  paper: keyof typeof PAPER;
  margin: number;
  family: 'Helvetica' | 'Times' | 'Courier';
  baseSize: number;
  landscape?: boolean;
}

const FAMILIES = {
  Helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  Times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  Courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

/** A small flow-layout engine that typesets rich blocks into PDF pages. */
export async function layoutRich(blocks: RichBlock[], o: LayoutOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fam = await Promise.all(FAMILIES[o.family].map((f) => doc.embedFont(f)));
  const mono = await Promise.all(FAMILIES.Courier.map((f) => doc.embedFont(f)));
  let [W, H] = PAPER[o.paper];
  if (o.landscape) [W, H] = [H, W];
  const M = o.margin;
  const maxW = W - M * 2;
  let page: PDFPage = doc.addPage([W, H]);
  let y = M; // top-down cursor
  const newPage = () => {
    page = doc.addPage([W, H]);
    y = M;
  };
  const fontFor = (r: RichRun) => (r.mono ? mono : fam)[(r.bold ? 1 : 0) + (r.italic ? 2 : 0)];
  const ensure = (h: number) => {
    if (y + h > H - M) newPage();
  };

  const drawRuns = (runs: RichRun[], size: number, indent = 0, align: 'left' | 'center' | 'right' = 'left', lineGap = 1.35, color = '#111111') => {
    type Piece = { text: string; font: PDFFont; size: number; run: RichRun; w: number };
    const words: Piece[] = [];
    for (const r of runs) {
      const font = fontFor(r);
      const sz = r.size ?? size;
      for (const tok of r.text.split(/(\s+)/)) {
        if (!tok) continue;
        const t = sanitizeWinAnsi(font, tok.replace(/\t/g, '    '));
        words.push({ text: t, font, size: sz, run: r, w: font.widthOfTextAtSize(t, sz) });
      }
    }
    const lines: Piece[][] = [];
    let line: Piece[] = [];
    let lw = 0;
    const avail = maxW - indent;
    for (const w of words) {
      if (w.text.includes('\n')) {
        lines.push(line);
        line = [];
        lw = 0;
        continue;
      }
      const isSpace = /^\s+$/.test(w.text);
      if (lw + w.w > avail && line.length && !isSpace) {
        lines.push(line);
        line = [];
        lw = 0;
      }
      if (isSpace && !line.length) continue;
      line.push(w);
      lw += w.w;
    }
    if (line.length) lines.push(line);
    for (const ln of lines) {
      while (ln.length && /^\s+$/.test(ln[ln.length - 1].text)) ln.pop();
      const lh = Math.max(size, ...ln.map((p) => p.size)) * lineGap;
      ensure(lh);
      const total = ln.reduce((s, p) => s + p.w, 0);
      let x = M + indent + (align === 'center' ? (avail - total) / 2 : align === 'right' ? avail - total : 0);
      const base = y + lh * 0.78;
      for (const p of ln) {
        const c = hex(p.run.color ?? color);
        page.drawText(p.text, { x, y: H - base, size: p.size, font: p.font, color: c });
        if (p.run.underline) page.drawLine({ start: { x, y: H - base - 1.5 }, end: { x: x + p.w, y: H - base - 1.5 }, thickness: 0.6, color: c });
        x += p.w;
      }
      y += lh;
    }
  };

  for (const b of blocks) {
    switch (b.kind) {
      case 'pagebreak':
        newPage();
        break;
      case 'hr':
        ensure(14);
        page.drawLine({ start: { x: M, y: H - y - 6 }, end: { x: W - M, y: H - y - 6 }, thickness: 0.7, color: rgb(0.7, 0.72, 0.78) });
        y += 14;
        break;
      case 'img': {
        try {
          let bytes = b.bytes;
          let jpeg = /jpe?g/.test(b.mime);
          if (!jpeg && !/png/.test(b.mime)) {
            const bmp = await createImageBitmap(new Blob([bytes.slice()], { type: b.mime }));
            const c = document.createElement('canvas');
            c.width = bmp.width;
            c.height = bmp.height;
            c.getContext('2d')!.drawImage(bmp, 0, 0);
            bytes = await canvasToBytes(c);
            jpeg = false;
          }
          const img = jpeg ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
          let w = Math.min(maxW, b.width ?? img.width * 0.75);
          let h = (w * img.height) / img.width;
          if (h > H - M * 2) {
            h = H - M * 2;
            w = (h * img.width) / img.height;
          }
          ensure(h + 8);
          page.drawImage(img, { x: M, y: H - y - h, width: w, height: h });
          y += h + 8;
        } catch {
          /* skip unsupported image */
        }
        break;
      }
      case 'table': {
        const ncol = Math.max(1, ...b.rows.map((r) => r.length));
        const cw = maxW / ncol;
        const size = o.baseSize * 0.85;
        for (const [ri, row] of b.rows.entries()) {
          const font = ri === 0 && b.header ? fam[1] : fam[0];
          const cellLines = Array.from({ length: ncol }, (_, ci) => wrapSimple(sanitizeWinAnsi(font, String(row[ci] ?? '')), font, size, cw - 6));
          const rh = Math.max(1, ...cellLines.map((l) => l.length)) * size * 1.3 + 6;
          ensure(rh);
          for (let ci = 0; ci < ncol; ci++) {
            const x = M + ci * cw;
            page.drawRectangle({ x, y: H - y - rh, width: cw, height: rh, borderColor: rgb(0.75, 0.77, 0.82), borderWidth: 0.5, color: ri === 0 && b.header ? rgb(0.93, 0.94, 0.97) : undefined });
            cellLines[ci].forEach((t, li) => page.drawText(t, { x: x + 3, y: H - y - 3 - size * (li + 1) * 1.3 + size * 0.25, size, font, color: rgb(0.1, 0.1, 0.12) }));
          }
          y += rh;
        }
        y += 8;
        break;
      }
      default: {
        const sz = { h1: 2, h2: 1.6, h3: 1.3, h4: 1.1, p: 1, li: 1, oli: 1, quote: 1, pre: 0.88 }[b.kind] * o.baseSize;
        const runs = b.kind.startsWith('h') ? b.runs.map((r) => ({ ...r, bold: true })) : b.kind === 'pre' ? b.runs.map((r) => ({ ...r, mono: true })) : b.kind === 'quote' ? b.runs.map((r) => ({ ...r, italic: true })) : b.runs;
        if (b.kind.startsWith('h')) y += sz * 0.4;
        if (b.kind === 'li' || b.kind === 'oli') {
          const bullet = b.kind === 'li' ? '•' : `${b.index ?? 1}.`;
          ensure(sz * 1.35);
          page.drawText(bullet, { x: M + 8, y: H - y - sz * 1.05, size: sz, font: fam[0], color: rgb(0.1, 0.1, 0.12) });
          drawRuns(runs, sz, 26, 'left');
        } else if (b.kind === 'quote') {
          const y0 = y;
          drawRuns(runs, sz, 18, 'left', 1.35, '#444a55');
          page.drawRectangle({ x: M + 4, y: H - y, width: 3, height: y - y0, color: rgb(0.75, 0.6, 0.25) });
        } else if (b.kind === 'pre') {
          drawRuns(runs, sz, 10, 'left', 1.25, '#222');
        } else drawRuns(runs, sz, 0, b.align ?? 'left', b.kind.startsWith('h') ? 1.25 : 1.4);
        y += sz * (b.kind === 'li' || b.kind === 'oli' ? 0.2 : 0.6);
      }
    }
  }
  doc.setProducer('Vellora PDF Studio');
  return doc.save({ useObjectStreams: true });
}

function wrapSimple(text: string, font: PDFFont, size: number, w: number) {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const t = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(t, size) > w && line) {
      out.push(line);
      line = word;
    } else line = t;
  }
  out.push(line);
  return out;
}

function hex(h: string) {
  const n = parseInt(h.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

// ---------------------------------------------------------------- parsers

export function textToBlocks(text: string): RichBlock[] {
  return text.split(/\r?\n/).map((l) => (l.trim() === '' ? { kind: 'p', runs: [{ text: ' ' }] } : { kind: 'p', runs: [{ text: l }] }));
}

function inlineMd(s: string): RichRun[] {
  const out: RichRun[] = [];
  const re = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*]+\*|_[^_]+_|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    const t = m[0];
    if (t.startsWith('**') || t.startsWith('__')) out.push({ text: t.slice(2, -2), bold: true });
    else if (t.startsWith('`')) out.push({ text: t.slice(1, -1), mono: true });
    else if (t.startsWith('[')) out.push({ text: t.slice(1, t.indexOf(']')), underline: true, color: '#1a56db' });
    else out.push({ text: t.slice(1, -1), italic: true });
    last = m.index + t.length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out.length ? out : [{ text: ' ' }];
}

export function markdownToBlocks(md: string): RichBlock[] {
  const blocks: RichBlock[] = [];
  const lines = md.split(/\r?\n/);
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'p', runs: inlineMd(para.join(' ')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^```/.test(l)) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]);
      blocks.push({ kind: 'pre', runs: [{ text: code.join('\n') }] });
      continue;
    }
    const h = l.match(/^(#{1,4})\s+(.*)/);
    if (h) {
      flush();
      blocks.push({ kind: (['h1', 'h2', 'h3', 'h4'] as const)[h[1].length - 1], runs: inlineMd(h[2]) });
    } else if (/^\s*[-*+]\s+/.test(l)) {
      flush();
      blocks.push({ kind: 'li', runs: inlineMd(l.replace(/^\s*[-*+]\s+/, '')) });
    } else if (/^\s*\d+[.)]\s+/.test(l)) {
      flush();
      blocks.push({ kind: 'oli', index: parseInt(l, 10), runs: inlineMd(l.replace(/^\s*\d+[.)]\s+/, '')) });
    } else if (/^>\s?/.test(l)) {
      flush();
      blocks.push({ kind: 'quote', runs: inlineMd(l.replace(/^>\s?/, '')) });
    } else if (/^(-{3,}|\*{3,})$/.test(l.trim())) {
      flush();
      blocks.push({ kind: 'hr' });
    } else if (/^\|.*\|$/.test(l.trim())) {
      flush();
      const rows: string[][] = [];
      while (i < lines.length && /^\|.*\|$/.test(lines[i].trim())) {
        if (!/^\|[\s:|-]+\|$/.test(lines[i].trim())) rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
        i++;
      }
      i--;
      blocks.push({ kind: 'table', rows, header: true });
    } else if (!l.trim()) flush();
    else para.push(l.trim());
  }
  flush();
  return blocks;
}

export function htmlToBlocks(html: string): RichBlock[] {
  const dom = new DOMParser().parseFromString(html, 'text/html');
  const blocks: RichBlock[] = [];
  const runsOf = (el: Node, inherit: RichRun = { text: '' }): RichRun[] => {
    const out: RichRun[] = [];
    el.childNodes.forEach((n) => {
      if (n.nodeType === 3) {
        const t = (n.textContent ?? '').replace(/\s+/g, ' ');
        if (t) out.push({ ...inherit, text: t });
      } else if (n.nodeType === 1) {
        const e = n as HTMLElement;
        const tag = e.tagName.toLowerCase();
        if (tag === 'br') out.push({ ...inherit, text: '\n' });
        else
          out.push(
            ...runsOf(e, {
              ...inherit,
              bold: inherit.bold || tag === 'b' || tag === 'strong' || /bold|[6-9]00/.test(e.style.fontWeight),
              italic: inherit.italic || tag === 'i' || tag === 'em',
              underline: inherit.underline || tag === 'u' || tag === 'a',
              mono: inherit.mono || tag === 'code',
              color: tag === 'a' ? '#1a56db' : inherit.color,
            }),
          );
      }
    });
    return out;
  };
  const walk = (el: Element) => {
    for (const c of Array.from(el.children)) {
      const tag = c.tagName.toLowerCase();
      if (['script', 'style', 'head', 'noscript'].includes(tag)) continue;
      if (/^h[1-6]$/.test(tag)) blocks.push({ kind: (['h1', 'h2', 'h3', 'h4', 'h4', 'h4'] as const)[+tag[1] - 1], runs: runsOf(c) });
      else if (tag === 'p') blocks.push({ kind: 'p', runs: runsOf(c), align: ((c as HTMLElement).style.textAlign as any) || undefined });
      else if (tag === 'ul' || tag === 'ol') Array.from(c.children).forEach((li, k) => blocks.push({ kind: tag === 'ul' ? 'li' : 'oli', index: k + 1, runs: runsOf(li) }));
      else if (tag === 'blockquote') blocks.push({ kind: 'quote', runs: runsOf(c) });
      else if (tag === 'pre') blocks.push({ kind: 'pre', runs: [{ text: c.textContent ?? '' }] });
      else if (tag === 'hr') blocks.push({ kind: 'hr' });
      else if (tag === 'table') {
        const rows = Array.from(c.querySelectorAll('tr')).map((tr) => Array.from(tr.querySelectorAll('td,th')).map((td) => td.textContent?.trim() ?? ''));
        blocks.push({ kind: 'table', rows, header: !!c.querySelector('th') });
      } else if (c.children.length) walk(c);
      else if (c.textContent?.trim()) blocks.push({ kind: 'p', runs: runsOf(c) });
    }
  };
  walk(dom.body);
  return blocks;
}

/** Minimal DOCX reader: paragraphs, headings, bold/italic/underline runs, lists, tables and images. */
export async function docxToBlocks(bytes: Uint8Array): Promise<RichBlock[]> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('Not a valid .docx file');
  const relsXml = (await zip.file('word/_rels/document.xml.rels')?.async('string')) ?? '';
  const rels = new Map<string, string>();
  relsXml.replace(/<Relationship[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g, (_, id, t) => {
    rels.set(id, t);
    return '';
  });
  const dom = new DOMParser().parseFromString(xml, 'application/xml');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const body = dom.getElementsByTagNameNS(W, 'body')[0];
  const blocks: RichBlock[] = [];
  const attr = (el: Element | undefined | null, name: string) => el?.getAttributeNS(W, name) ?? el?.getAttribute('w:' + name) ?? null;
  const child = (el: Element, name: string) => Array.from(el.children).find((c) => c.localName === name);

  const para = async (p: Element) => {
    const pPr = child(p, 'pPr');
    const style = attr(pPr ? child(pPr, 'pStyle') : null, 'val') ?? '';
    const isList = !!(pPr && child(pPr, 'numPr'));
    const jc = attr(pPr ? child(pPr, 'jc') : null, 'val');
    const runs: RichRun[] = [];
    for (const r of Array.from(p.getElementsByTagNameNS(W, 'r'))) {
      const rPr = child(r, 'rPr');
      const flag = (n: string) => {
        const e = rPr ? child(rPr, n) : null;
        return !!e && attr(e, 'val') !== '0' && attr(e, 'val') !== 'false';
      };
      const sz = attr(rPr ? child(rPr, 'sz') : null, 'val');
      const color = attr(rPr ? child(rPr, 'color') : null, 'val');
      for (const c of Array.from(r.children)) {
        if (c.localName === 't') runs.push({ text: c.textContent ?? '', bold: flag('b'), italic: flag('i'), underline: flag('u'), size: sz ? +sz / 2 : undefined, color: color && color !== 'auto' ? '#' + color : undefined });
        else if (c.localName === 'tab') runs.push({ text: '    ' });
        else if (c.localName === 'br') {
          if (attr(c, 'type') === 'page') blocks.push({ kind: 'pagebreak' });
          else runs.push({ text: '\n' });
        } else if (c.localName === 'drawing') {
          const blip = c.getElementsByTagName('a:blip')[0];
          const rid = blip?.getAttribute('r:embed');
          const target = rid ? rels.get(rid) : null;
          const f = target ? zip.file('word/' + target.replace(/^\/?word\//, '')) : null;
          if (f) {
            const ext = (target!.split('.').pop() || 'png').toLowerCase();
            const extent = c.getElementsByTagName('wp:extent')[0];
            const cx = extent ? +extent.getAttribute('cx')! / 12700 : undefined;
            blocks.push({ kind: 'img', bytes: await f.async('uint8array'), mime: `image/${ext === 'jpg' ? 'jpeg' : ext}`, width: cx });
          }
        }
      }
    }
    const m = style.match(/Heading(\d)|Title/i);
    const kind = m ? (m[0].toLowerCase() === 'title' ? 'h1' : (['h1', 'h2', 'h3', 'h4'] as const)[Math.min(3, +m[1] - 1)]) : isList ? 'li' : /Quote/i.test(style) ? 'quote' : 'p';
    blocks.push({ kind, runs: runs.length ? runs : [{ text: ' ' }], align: jc === 'center' ? 'center' : jc === 'right' || jc === 'end' ? 'right' : undefined } as RichBlock);
  };

  for (const el of Array.from(body.children)) {
    if (el.localName === 'p') await para(el);
    else if (el.localName === 'tbl') {
      const rows = Array.from(el.getElementsByTagNameNS(W, 'tr')).map((tr) =>
        Array.from(tr.getElementsByTagNameNS(W, 'tc')).map((tc) => Array.from(tc.getElementsByTagNameNS(W, 't')).map((t) => t.textContent).join('')),
      );
      blocks.push({ kind: 'table', rows, header: true });
    }
  }
  return blocks;
}

export function sheetToBlocks(bytes: Uint8Array): RichBlock[] {
  const wb = XLSX.read(bytes, { type: 'array' });
  const blocks: RichBlock[] = [];
  wb.SheetNames.forEach((name, k) => {
    if (k > 0) blocks.push({ kind: 'pagebreak' });
    blocks.push({ kind: 'h2', runs: [{ text: name }] });
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[name], { header: 1, raw: false, defval: '' });
    // chunk very wide/long sheets
    for (let i = 0; i < rows.length; i += 40) blocks.push({ kind: 'table', rows: rows.slice(i, i + 40).map((r) => r.map(String)), header: i === 0 });
  });
  return blocks;
}

export async function pptxToBlocks(bytes: Uint8Array): Promise<RichBlock[]> {
  const zip = await JSZip.loadAsync(bytes);
  const slides = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => +a.match(/\d+/)![0] - +b.match(/\d+/)![0]);
  const blocks: RichBlock[] = [];
  for (const [k, s] of slides.entries()) {
    if (k > 0) blocks.push({ kind: 'pagebreak' });
    const xml = await zip.file(s)!.async('string');
    const dom = new DOMParser().parseFromString(xml, 'application/xml');
    const paras = Array.from(dom.getElementsByTagName('a:p'));
    blocks.push({ kind: 'h4', runs: [{ text: `Slide ${k + 1}`, color: '#888888' }] });
    paras.forEach((p, i) => {
      const t = Array.from(p.getElementsByTagName('a:t')).map((x) => x.textContent).join('');
      if (t.trim()) blocks.push({ kind: i === 0 ? 'h2' : 'li', runs: [{ text: t }] });
    });
  }
  return blocks;
}

export const IMPORTABLE = '.pdf,.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg,.txt,.md,.markdown,.html,.htm,.docx,.xlsx,.xls,.csv,.ods,.pptx,.rtf,.json';

export async function fileToPdf(name: string, bytes: Uint8Array, o: LayoutOptions = { paper: 'A4', margin: 56, family: 'Helvetica', baseSize: 11 }): Promise<Uint8Array> {
  const ext = name.split('.').pop()!.toLowerCase();
  const text = () => new TextDecoder().decode(bytes);
  switch (ext) {
    case 'pdf':
      return bytes;
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'webp':
    case 'gif':
    case 'bmp':
    case 'svg': {
      const { imagesToPdf } = await import('./pageops');
      return imagesToPdf([{ bytes, type: ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}` }], o.paper);
    }
    case 'md':
    case 'markdown':
      return layoutRich(markdownToBlocks(text()), o);
    case 'html':
    case 'htm':
      return layoutRich(htmlToBlocks(text()), o);
    case 'docx':
      return layoutRich(await docxToBlocks(bytes), o);
    case 'xlsx':
    case 'xls':
    case 'csv':
    case 'ods':
      return layoutRich(sheetToBlocks(bytes), { ...o, landscape: true, baseSize: 10 });
    case 'pptx':
      return layoutRich(await pptxToBlocks(bytes), { ...o, landscape: true, baseSize: 16 });
    case 'rtf':
      return layoutRich(textToBlocks(rtfToText(text())), o);
    case 'json':
      return layoutRich([{ kind: 'pre', runs: [{ text: JSON.stringify(JSON.parse(text()), null, 2) }] }], { ...o, family: 'Courier', baseSize: 9 });
    default:
      return layoutRich(textToBlocks(text()), { ...o, family: o.family });
  }
}

function rtfToText(rtf: string) {
  return rtf
    .replace(/\\par[d]?/g, '\n')
    .replace(/\{\\\*[^}]*\}/g, '')
    .replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\[a-z]+-?\d* ?/gi, '')
    .replace(/[{}]/g, '')
    .trim();
}

export { loadPdf };
