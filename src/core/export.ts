import {
  BlendMode,
  LineCapStyle,
  PDFArray,
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFFont,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOptionList,
  PDFPage,
  PDFRadioGroup,
  PDFRef,
  PDFString,
  PDFTextField,
  StandardFonts,
  degrees,
  rgb,
} from '@cantoo/pdf-lib';
import type { Bookmark, DocMeta, PdfObject, Pt, TextStyle } from '../types';
import { FontEmbedder } from './fonts';
import { removeTextInBoxes, type Box } from './content';
import { PageFrame, cloudPoints, frameOf, hexToRgb01, rectToPdfBox, toPdf } from './geom';

export const col = (hex: string) => {
  const c = hexToRgb01(hex);
  return rgb(c.r, c.g, c.b);
};

export async function loadLib(bytes: Uint8Array, password?: string) {
  return PDFDocument.load(bytes, { ignoreEncryption: !password, password, updateMetadata: false, throwOnInvalidObject: false } as any);
}

export interface ExportOptions {
  flattenForms?: boolean;
  objectStreams?: boolean;
  includeObjects?: boolean;
}

export async function buildPdf(
  bytes: Uint8Array,
  objects: PdfObject[],
  formValues: Record<string, string | boolean>,
  bookmarks: Bookmark[] | null,
  meta: DocMeta | null,
  opts: ExportOptions = {},
): Promise<Uint8Array> {
  const doc = await loadLib(bytes);
  const fonts = new FontEmbedder(doc);
  const pages = doc.getPages();

  await applyFormValues(doc, formValues);

  if (opts.includeObjects !== false) {
    // stable z-order: covers/edits first, drawing & markup after
    const order = (o: PdfObject) => (o.type === 'whiteout' ? 0 : o.type === 'textedit' ? 1 : o.type === 'highlight' ? 2 : 3);
    const sorted = [...objects].filter((o) => !o.hidden).sort((a, b) => order(a) - order(b));
    // Truly remove the original glyphs under text edits / whiteouts from the content stream
    const boxesByPage = new Map<number, Box[]>();
    for (const o of sorted) {
      if (o.type !== 'textedit' && o.type !== 'whiteout') continue;
      const page = pages[o.page];
      if (!page) continue;
      const r = o.type === 'textedit' ? o.cover : o.rect;
      const list = boxesByPage.get(o.page) ?? [];
      list.push(rectToPdfBox(frameOf(page), r));
      boxesByPage.set(o.page, list);
    }
    for (const [pi, boxes] of boxesByPage) {
      try {
        removeTextInBoxes(doc, pages[pi], boxes);
      } catch (e) {
        console.warn('content edit failed; falling back to cover only', e);
      }
    }
    for (const o of sorted) {
      const page = pages[o.page];
      if (!page) continue;
      await drawObject(doc, page, frameOf(page), o, fonts, pages);
    }
  }

  if (opts.flattenForms) {
    try {
      doc.getForm().flatten();
    } catch (e) {
      console.warn('flatten failed', e);
    }
  }

  if (bookmarks) writeOutline(doc, bookmarks);
  if (meta) applyMeta(doc, meta);
  doc.setModificationDate(new Date());
  doc.setProducer('Vellora PDF Studio');
  return doc.save({ useObjectStreams: opts.objectStreams ?? true });
}

export function applyMeta(doc: PDFDocument, meta: DocMeta) {
  doc.setTitle(meta.title || '', { showInWindowTitleBar: true });
  doc.setAuthor(meta.author || '');
  doc.setSubject(meta.subject || '');
  doc.setKeywords(meta.keywords ? meta.keywords.split(/[,;]\s*/) : []);
  doc.setCreator(meta.creator || 'Vellora PDF Studio');
}

async function applyFormValues(doc: PDFDocument, values: Record<string, string | boolean>) {
  const names = Object.keys(values);
  if (!names.length) return;
  let form;
  try {
    form = doc.getForm();
  } catch {
    return;
  }
  for (const name of names) {
    const v = values[name];
    try {
      const f = form.getField(name);
      if (f instanceof PDFTextField) f.setText(String(v ?? ''));
      else if (f instanceof PDFCheckBox) (v === true || v === 'true' || v === 'On' ? f.check() : f.uncheck());
      else if (f instanceof PDFRadioGroup) (v ? f.select(String(v)) : f.clear());
      else if (f instanceof PDFDropdown) (v ? f.select(String(v)) : f.clear());
      else if (f instanceof PDFOptionList) (v ? f.select(String(v).split('\u0001')) : f.clear());
    } catch (e) {
      console.warn('form field', name, e);
    }
  }
  try {
    const helv = await doc.embedFont(StandardFonts.Helvetica);
    form.updateFieldAppearances(helv);
  } catch (e) {
    console.warn('appearance update failed', e);
  }
}

function svgPathFromPdfPoints(pts: Pt[], closed = false) {
  if (!pts.length) return '';
  let d = `M ${pts[0].x} ${-pts[0].y}`;
  for (let i = 1; i < pts.length; i++) d += ` L ${pts[i].x} ${-pts[i].y}`;
  return closed ? d + ' Z' : d;
}

function smoothPath(pts: Pt[]) {
  if (pts.length < 3) return svgPathFromPdfPoints(pts);
  let d = `M ${pts[0].x} ${-pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    d += ` Q ${pts[i].x} ${-pts[i].y} ${mx} ${-my}`;
  }
  const l = pts[pts.length - 1];
  return d + ` L ${l.x} ${-l.y}`;
}

async function embedImage(doc: PDFDocument, src: string) {
  const [head, b64] = src.split(',');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return head.includes('jpeg') || head.includes('jpg') ? doc.embedJpg(bytes) : doc.embedPng(bytes);
}

/** Word-wrap text to the given width. */
export function wrapText(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (line && font.widthOfTextAtSize(test.trimEnd(), size) > maxW) {
        out.push(line.trimEnd());
        line = w.trimStart();
        // break very long words
        while (font.widthOfTextAtSize(line, size) > maxW && line.length > 1) {
          let k = line.length - 1;
          while (k > 1 && font.widthOfTextAtSize(line.slice(0, k), size) > maxW) k--;
          out.push(line.slice(0, k));
          line = line.slice(k);
        }
      } else line = test;
    }
    out.push(line.trimEnd());
  }
  return out;
}

export async function drawStyledLines(
  page: PDFPage,
  f: PageFrame,
  lines: string[],
  left: number,
  firstBaseline: number,
  boxW: number,
  style: TextStyle,
  fonts: FontEmbedder,
) {
  const lh = style.size * (style.lineHeight ?? 1.2);
  const color = col(style.color);
  for (let i = 0; i < lines.length; i++) {
    const { font, text, fauxBold, fauxItalic } = await fonts.get(style, lines[i]);
    const w = font.widthOfTextAtSize(text, style.size) + (style.letterSpacing ?? 0) * text.length;
    let x = left;
    if (style.align === 'center') x = left + (boxW - w) / 2;
    else if (style.align === 'right') x = left + boxW - w;
    const by = firstBaseline + i * lh;
    const p = toPdf(f, x, by);
    const base = {
      x: p.x,
      y: p.y,
      size: style.size,
      font,
      color,
      rotate: degrees(f.rot),
      ySkew: fauxItalic ? degrees(12) : undefined,
    } as any;
    if (style.letterSpacing) {
      // draw glyph by glyph to honour tracking
      let cx = x;
      for (const ch of text) {
        const pp = toPdf(f, cx, by);
        page.drawText(ch, { ...base, x: pp.x, y: pp.y });
        cx += font.widthOfTextAtSize(ch, style.size) + style.letterSpacing;
      }
    } else {
      page.drawText(text, base);
      if (fauxBold) {
        const p2 = toPdf(f, x + style.size * 0.03, by);
        page.drawText(text, { ...base, x: p2.x, y: p2.y });
      }
    }
    const lineAt = (dy: number) => {
      const a = toPdf(f, x, by + dy);
      const b = toPdf(f, x + w, by + dy);
      page.drawLine({ start: a, end: b, thickness: Math.max(0.5, style.size / 16), color });
    };
    if (style.underline) lineAt(style.size * 0.12);
    if (style.strike) lineAt(-style.size * 0.3);
  }
}

function addAnnot(doc: PDFDocument, page: PDFPage, dict: Record<string, any>) {
  const ref = doc.context.register(doc.context.obj(dict));
  page.node.addAnnot(ref);
  return ref;
}

function addNoteAnnot(doc: PDFDocument, page: PDFPage, f: PageFrame, at: Pt, text: string, color: string, author?: string, icon = 'Comment') {
  const [llx, lly, urx, ury] = rectToPdfBox(f, { x: at.x, y: at.y, w: 20, h: 20 });
  const c = hexToRgb01(color);
  addAnnot(doc, page, {
    Type: 'Annot',
    Subtype: 'Text',
    Rect: [llx, lly, urx, ury],
    Contents: PDFHexString.fromText(text),
    T: PDFHexString.fromText(author || 'Vellora'),
    Name: icon,
    C: [c.r, c.g, c.b],
    F: 4,
    Open: false,
    M: PDFString.fromDate(new Date()),
  });
}

export async function drawObject(doc: PDFDocument, page: PDFPage, f: PageFrame, o: PdfObject, fonts: FontEmbedder, pages: PDFPage[]) {
  const rot = degrees(f.rot);
  switch (o.type) {
    case 'highlight':
      for (const r of o.rects) {
        const p = toPdf(f, r.x, r.y + r.h);
        page.drawRectangle({ x: p.x, y: p.y, width: r.w, height: r.h, color: col(o.color), opacity: o.opacity, rotate: rot, blendMode: BlendMode.Multiply });
      }
      break;
    case 'underline':
    case 'strikeout':
      for (const r of o.rects) {
        const yy = o.type === 'underline' ? r.y + r.h * 0.92 : r.y + r.h * 0.55;
        page.drawLine({ start: toPdf(f, r.x, yy), end: toPdf(f, r.x + r.w, yy), thickness: Math.max(0.8, r.h * 0.07), color: col(o.color), opacity: o.opacity });
      }
      break;
    case 'squiggly':
      for (const r of o.rects) {
        const pts: Pt[] = [];
        const amp = Math.max(1, r.h * 0.06);
        const step = amp * 2;
        for (let x = r.x, i = 0; x <= r.x + r.w; x += step, i++) pts.push(toPdf(f, x, r.y + r.h * 0.94 + (i % 2 ? -amp : amp)));
        page.drawSvgPath(svgPathFromPdfPoints(pts), { x: 0, y: 0, borderColor: col(o.color), borderWidth: Math.max(0.6, r.h * 0.05), borderOpacity: o.opacity });
      }
      break;
    case 'ink':
      for (const path of o.paths) {
        if (path.length < 2) {
          if (path.length === 1) {
            const p = toPdf(f, path[0].x, path[0].y);
            page.drawCircle({ x: p.x, y: p.y, size: o.width / 2, color: col(o.color), opacity: o.opacity });
          }
          continue;
        }
        page.drawSvgPath(smoothPath(path.map((p) => toPdf(f, p.x, p.y))), {
          x: 0,
          y: 0,
          borderColor: col(o.color),
          borderWidth: o.width,
          borderOpacity: o.opacity,
          borderLineCap: LineCapStyle.Round,
          blendMode: o.opacity < 0.7 ? BlendMode.Multiply : undefined,
        });
      }
      break;
    case 'rect': {
      const p = toPdf(f, o.rect.x, o.rect.y + o.rect.h);
      page.drawRectangle({
        x: p.x,
        y: p.y,
        width: o.rect.w,
        height: o.rect.h,
        rotate: rot,
        borderColor: col(o.stroke),
        borderWidth: o.width,
        borderOpacity: o.opacity,
        color: o.fill ? col(o.fill) : undefined,
        opacity: o.fill ? o.opacity : undefined,
        borderDashArray: o.dash ? [o.width * 3, o.width * 2] : undefined,
      });
      break;
    }
    case 'ellipse': {
      const c = toPdf(f, o.rect.x + o.rect.w / 2, o.rect.y + o.rect.h / 2);
      page.drawEllipse({
        x: c.x,
        y: c.y,
        xScale: o.rect.w / 2,
        yScale: o.rect.h / 2,
        rotate: rot,
        borderColor: col(o.stroke),
        borderWidth: o.width,
        borderOpacity: o.opacity,
        color: o.fill ? col(o.fill) : undefined,
        opacity: o.fill ? o.opacity : undefined,
        borderDashArray: o.dash ? [o.width * 3, o.width * 2] : undefined,
      });
      break;
    }
    case 'cloud': {
      const pts = cloudPoints(o.rect).map((p) => toPdf(f, p.x, p.y));
      page.drawSvgPath(svgPathFromPdfPoints(pts, true), {
        x: 0,
        y: 0,
        borderColor: col(o.stroke),
        borderWidth: o.width,
        borderOpacity: o.opacity,
        color: o.fill ? col(o.fill) : undefined,
        opacity: o.fill ? o.opacity : undefined,
      });
      break;
    }
    case 'line':
    case 'arrow':
    case 'measure': {
      const a = toPdf(f, o.a.x, o.a.y);
      const b = toPdf(f, o.b.x, o.b.y);
      page.drawLine({ start: a, end: b, thickness: o.width, color: col(o.stroke), opacity: o.opacity, lineCap: LineCapStyle.Round, dashArray: o.dash ? [o.width * 3, o.width * 2] : undefined });
      const head = (from: Pt, to: Pt) => {
        const ang = Math.atan2(to.y - from.y, to.x - from.x);
        const L = Math.max(8, o.width * 4);
        const p1 = { x: to.x - L * Math.cos(ang - 0.45), y: to.y - L * Math.sin(ang - 0.45) };
        const p2 = { x: to.x - L * Math.cos(ang + 0.45), y: to.y - L * Math.sin(ang + 0.45) };
        page.drawSvgPath(svgPathFromPdfPoints([p1, to, p2], true), { x: 0, y: 0, color: col(o.stroke), opacity: o.opacity, borderWidth: 0 });
      };
      if (o.type === 'arrow') head(a, b);
      if (o.type === 'measure') {
        const tick = (p: Pt, q: Pt) => {
          const ang = Math.atan2(q.y - p.y, q.x - p.x) + Math.PI / 2;
          page.drawLine({ start: { x: p.x + 5 * Math.cos(ang), y: p.y + 5 * Math.sin(ang) }, end: { x: p.x - 5 * Math.cos(ang), y: p.y - 5 * Math.sin(ang) }, thickness: o.width, color: col(o.stroke) });
        };
        tick(a, b);
        tick(b, a);
      }
      if (o.label) {
        const font = await doc.embedFont(StandardFonts.Helvetica);
        const mid = { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 - 4 };
        const w = font.widthOfTextAtSize(o.label, 9);
        const p = toPdf(f, mid.x - w / 2, mid.y);
        page.drawText(o.label, { x: p.x, y: p.y, size: 9, font, color: col(o.stroke), rotate: rot });
      }
      break;
    }
    case 'polygon':
    case 'area': {
      const pts = o.points.map((p) => toPdf(f, p.x, p.y));
      page.drawSvgPath(svgPathFromPdfPoints(pts, o.closed), {
        x: 0,
        y: 0,
        borderColor: col(o.stroke),
        borderWidth: o.width,
        borderOpacity: o.opacity,
        color: o.fill && o.closed ? col(o.fill) : undefined,
        opacity: o.fill ? o.opacity * 0.6 : undefined,
      });
      if (o.label) {
        const font = await doc.embedFont(StandardFonts.HelveticaBold);
        const cx = o.points.reduce((s, p) => s + p.x, 0) / o.points.length;
        const cy = o.points.reduce((s, p) => s + p.y, 0) / o.points.length;
        const w = font.widthOfTextAtSize(o.label, 9);
        const p = toPdf(f, cx - w / 2, cy);
        page.drawText(o.label, { x: p.x, y: p.y, size: 9, font, color: col(o.stroke), rotate: rot });
      }
      break;
    }
    case 'text':
    case 'callout': {
      const r = o.rect;
      if (o.type === 'callout' && o.anchor) {
        page.drawLine({ start: toPdf(f, o.anchor.x, o.anchor.y), end: toPdf(f, r.x, r.y + r.h / 2), thickness: 1, color: col(o.border || o.style.color) });
      }
      if (o.style.bg || o.border) {
        const p = toPdf(f, r.x, r.y + r.h);
        page.drawRectangle({ x: p.x, y: p.y, width: r.w, height: r.h, rotate: rot, color: o.style.bg ? col(o.style.bg) : undefined, borderColor: o.border ? col(o.border) : undefined, borderWidth: o.border ? 1 : 0 });
      }
      const pad = o.border || o.style.bg ? 4 : 0;
      const probe = await fonts.get(o.style, o.text);
      const lines = wrapText(probe.text, probe.font, o.style.size, Math.max(4, r.w - pad * 2));
      const asc = probe.font.heightAtSize(o.style.size, { descender: false });
      await drawStyledLines(page, f, lines, r.x + pad, r.y + pad + asc, r.w - pad * 2, o.style, fonts);
      break;
    }
    case 'textedit': {
      const c = o.cover;
      const p = toPdf(f, c.x - 0.8, c.y + c.h + 0.8);
      page.drawRectangle({ x: p.x, y: p.y, width: c.w + 1.6, height: c.h + 1.6, color: col(o.coverColor), rotate: rot });
      if (o.text.trim()) {
        const lines = o.text.split('\n');
        await drawStyledLines(page, f, lines, o.rect.x, o.baseline, o.rect.w, o.style, fonts);
      }
      break;
    }
    case 'whiteout': {
      const p = toPdf(f, o.rect.x, o.rect.y + o.rect.h);
      page.drawRectangle({ x: p.x, y: p.y, width: o.rect.w, height: o.rect.h, color: col(o.color), rotate: rot });
      break;
    }
    case 'note':
      addNoteAnnot(doc, page, f, o.at, o.text, o.color, o.author, o.icon);
      return;
    case 'stamp': {
      const r = o.rect;
      const c = col(o.color);
      const p = toPdf(f, r.x, r.y + r.h);
      page.drawRectangle({ x: p.x, y: p.y, width: r.w, height: r.h, rotate: rot, borderColor: c, borderWidth: Math.max(1.5, r.h * 0.05), opacity: 0, borderOpacity: 0.9 });
      const bold = await doc.embedFont(StandardFonts.HelveticaBold);
      const reg = await doc.embedFont(StandardFonts.Helvetica);
      const label = o.label.toUpperCase();
      let size = r.h * (o.sub ? 0.42 : 0.55);
      while (bold.widthOfTextAtSize(label, size) > r.w * 0.9 && size > 4) size -= 0.5;
      const lw = bold.widthOfTextAtSize(label, size);
      const by = o.sub ? r.y + r.h * 0.52 : r.y + r.h / 2 + size * 0.35;
      const tp = toPdf(f, r.x + (r.w - lw) / 2, by);
      page.drawText(label, { x: tp.x, y: tp.y, size, font: bold, color: c, rotate: rot, opacity: 0.9 });
      if (o.sub) {
        let ss = r.h * 0.2;
        while (reg.widthOfTextAtSize(o.sub, ss) > r.w * 0.9 && ss > 3) ss -= 0.5;
        const sw = reg.widthOfTextAtSize(o.sub, ss);
        const sp = toPdf(f, r.x + (r.w - sw) / 2, r.y + r.h * 0.82);
        page.drawText(o.sub, { x: sp.x, y: sp.y, size: ss, font: reg, color: c, rotate: rot, opacity: 0.9 });
      }
      break;
    }
    case 'image':
    case 'signature': {
      const img = await embedImage(doc, o.src);
      const p = toPdf(f, o.rect.x, o.rect.y + o.rect.h);
      page.drawImage(img, { x: p.x, y: p.y, width: o.rect.w, height: o.rect.h, rotate: rot, opacity: o.opacity });
      break;
    }
    case 'link': {
      const box = rectToPdfBox(f, o.rect);
      const dict: Record<string, any> = { Type: 'Annot', Subtype: 'Link', Rect: box, Border: [0, 0, 0], F: 4 };
      if (o.url) dict.A = { Type: 'Action', S: 'URI', URI: PDFString.of(o.url) };
      else if (o.toPage != null && pages[o.toPage]) dict.Dest = [pages[o.toPage].ref, 'XYZ', null, null, null];
      addAnnot(doc, page, dict);
      return;
    }
    case 'field':
      await createField(doc, page, f, o);
      return;
    case 'redact':
      return; // only materialised by "Apply redactions"
  }
  if (o.comment && o.type !== 'textedit') {
    const b = 'rect' in o ? (o as any).rect : null;
    if (b) addNoteAnnot(doc, page, f, { x: b.x + b.w, y: b.y - 10 }, o.comment, '#f5b301', o.author);
  }
}

async function createField(doc: PDFDocument, page: PDFPage, f: PageFrame, o: Extract<PdfObject, { type: 'field' }>) {
  const form = doc.getForm();
  const [llx, lly, urx, ury] = rectToPdfBox(f, o.rect);
  const geom = { x: llx, y: lly, width: urx - llx, height: ury - lly, borderWidth: 1, borderColor: rgb(0.45, 0.5, 0.6), backgroundColor: rgb(0.93, 0.95, 1) };
  let name = o.name || 'Field';
  let n = 1;
  const exists = (nm: string) => {
    try {
      form.getField(nm);
      return true;
    } catch {
      return false;
    }
  };
  if (o.kind !== 'radio') while (exists(name)) name = `${o.name}_${n++}`;
  try {
    switch (o.kind) {
      case 'text':
      case 'date':
      case 'multiline':
      case 'signature': {
        const tf = form.createTextField(name);
        if (o.kind === 'multiline') tf.enableMultiline();
        if (o.value) tf.setText(o.value);
        tf.addToPage(page, geom);
        if (o.fontSize) tf.setFontSize(o.fontSize);
        if (o.required) tf.enableRequired();
        if (o.kind === 'signature') {
          const font = await doc.embedFont(StandardFonts.HelveticaOblique);
          const p = toPdf(f, o.rect.x + 4, o.rect.y + o.rect.h - 4);
          page.drawText('Sign here', { x: p.x, y: p.y, size: 7, font, color: rgb(0.4, 0.45, 0.55), rotate: degrees(f.rot) });
        }
        break;
      }
      case 'check': {
        const cb = form.createCheckBox(name);
        cb.addToPage(page, geom);
        if (o.value === 'true') cb.check();
        break;
      }
      case 'radio': {
        const group = o.group || 'RadioGroup';
        let rg: PDFRadioGroup;
        try {
          rg = form.getRadioGroup(group);
        } catch {
          rg = form.createRadioGroup(group);
        }
        rg.addOptionToPage(o.name || `Choice${Date.now() % 1000}`, page, geom);
        break;
      }
      case 'dropdown': {
        const dd = form.createDropdown(name);
        dd.addOptions(o.options?.length ? o.options : ['Option 1', 'Option 2']);
        dd.addToPage(page, geom);
        if (o.value) dd.select(o.value);
        break;
      }
    }
  } catch (e) {
    console.warn('create field failed', e);
  }
}

/** Replace the document outline with the given flat (level-annotated) bookmark list. */
export function writeOutline(doc: PDFDocument, bms: Bookmark[]) {
  const ctx = doc.context;
  const pages = doc.getPages();
  if (!bms.length) {
    doc.catalog.delete(PDFName.of('Outlines'));
    return;
  }
  interface Node {
    b: Bookmark;
    children: Node[];
    ref: PDFRef;
  }
  const root: Node[] = [];
  const stack: Node[] = [];
  for (const b of bms) {
    const node: Node = { b, children: [], ref: ctx.nextRef() };
    while (stack.length && stack[stack.length - 1].b.level >= b.level) stack.pop();
    if (stack.length) stack[stack.length - 1].children.push(node);
    else root.push(node);
    stack.push(node);
  }
  const outlinesRef = ctx.nextRef();
  const count = (ns: Node[]): number => ns.reduce((s, n) => s + 1 + count(n.children), 0);
  const emit = (nodes: Node[], parent: PDFRef) => {
    nodes.forEach((n, i) => {
      const pg = pages[Math.min(Math.max(0, n.b.page), pages.length - 1)];
      const d: Record<string, any> = {
        Title: PDFHexString.fromText(n.b.title),
        Parent: parent,
        Dest: [pg.ref, 'XYZ', null, null, null],
      };
      if (i > 0) d.Prev = nodes[i - 1].ref;
      if (i < nodes.length - 1) d.Next = nodes[i + 1].ref;
      if (n.children.length) {
        d.First = n.children[0].ref;
        d.Last = n.children[n.children.length - 1].ref;
        d.Count = PDFNumber.of(-count(n.children));
      }
      ctx.assign(n.ref, ctx.obj(d));
      emit(n.children, n.ref);
    });
  };
  emit(root, outlinesRef);
  ctx.assign(
    outlinesRef,
    ctx.obj({ Type: 'Outlines', First: root[0].ref, Last: root[root.length - 1].ref, Count: PDFNumber.of(count(root)) }),
  );
  doc.catalog.set(PDFName.of('Outlines'), outlinesRef);
  doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
}

export function hasAnnotsArray(page: PDFPage) {
  return page.node.lookupMaybe(PDFName.of('Annots'), PDFArray) != null;
}
