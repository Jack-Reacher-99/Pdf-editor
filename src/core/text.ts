import { pdfjs, type PDFPageProxy } from './pdfjs';
import type { Rect, SearchHit } from '../types';

export interface RawItem {
  str: string;
  x: number; // left, view space scale 1
  baseline: number;
  w: number;
  size: number;
  ascent: number;
  descent: number;
  angle: number;
  fontId: string;
  family: string;
  eol: boolean;
}

export interface TextRun {
  id: string;
  page: number;
  text: string;
  x: number;
  y: number; // top
  w: number;
  h: number;
  baseline: number;
  size: number;
  fontId: string;
  family: string; // generic css family from pdf.js style (serif / sans-serif / monospace)
}

export interface PageText {
  items: RawItem[];
  runs: TextRun[];
  plain: string;
  /** char index → item index and offset within item, for search hit geometry */
  map: { item: number; off: number }[];
}

const cache = new WeakMap<PDFPageProxy, Promise<PageText>>();

export function getPageText(page: PDFPageProxy, pageIndex: number): Promise<PageText> {
  let p = cache.get(page);
  if (!p) {
    p = extract(page, pageIndex);
    cache.set(page, p);
  }
  return p;
}

async function extract(page: PDFPageProxy, pageIndex: number): Promise<PageText> {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items: RawItem[] = [];
  for (const it of content.items as any[]) {
    if (typeof it.str !== 'string') continue;
    const style = content.styles[it.fontName] ?? ({} as any);
    const tx = pdfjs.Util.transform(viewport.transform, it.transform);
    const size = Math.hypot(tx[2], tx[3]);
    const angle = Math.atan2(tx[1], tx[0]);
    const ascent = style.ascent ?? 0.8;
    const descent = style.descent ?? -0.2;
    items.push({
      str: it.str,
      x: tx[4],
      baseline: tx[5],
      w: (style.vertical ? it.height : it.width) * viewport.scale,
      size,
      ascent: ascent > 0 ? ascent : 0.8,
      descent: descent < 0 ? descent : -0.2,
      angle,
      fontId: it.fontName,
      family: style.fontFamily ?? 'sans-serif',
      eol: !!it.hasEOL,
    });
  }

  // plain text + char map
  let plain = '';
  const map: { item: number; off: number }[] = [];
  items.forEach((it, i) => {
    for (let k = 0; k < it.str.length; k++) {
      plain += it.str[k];
      map.push({ item: i, off: k });
    }
    if (it.eol) {
      plain += '\n';
      map.push({ item: i, off: it.str.length });
    }
  });

  return { items, runs: groupRuns(items, pageIndex), plain, map };
}

/** Merge raw items into editable line runs that share font, size and baseline. */
export function groupRuns(items: RawItem[], pageIndex: number): TextRun[] {
  const horiz = items.filter((i) => i.str.trim().length > 0 && Math.abs(i.angle) < 0.02 && i.size > 0.5);
  horiz.sort((a, b) => (Math.abs(a.baseline - b.baseline) < a.size * 0.3 ? a.x - b.x : a.baseline - b.baseline));
  const runs: TextRun[] = [];
  let cur: { items: RawItem[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const its = cur.items;
    const first = its[0];
    let text = '';
    let end = first.x;
    for (const it of its) {
      if (text && it.x - end > first.size * 0.12 && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' ';
      text += it.str;
      end = Math.max(end, it.x + it.w);
    }
    const top = first.baseline - first.size * first.ascent;
    const h = first.size * (first.ascent - first.descent);
    runs.push({
      id: `p${pageIndex}r${runs.length}`,
      page: pageIndex,
      text: text.replace(/\s+$/, ''),
      x: first.x,
      y: top,
      w: end - first.x,
      h,
      baseline: first.baseline,
      size: first.size,
      fontId: first.fontId,
      family: first.family,
    });
    cur = null;
  };
  for (const it of horiz) {
    if (cur) {
      const last = cur.items[cur.items.length - 1];
      const lastEnd = last.x + last.w;
      const sameLine = Math.abs(last.baseline - it.baseline) < last.size * 0.25;
      const sameFont = last.fontId === it.fontId && Math.abs(last.size - it.size) < last.size * 0.08;
      const gap = it.x - lastEnd;
      if (sameLine && sameFont && gap < last.size * 1.2 && gap > -last.size) {
        cur.items.push(it);
        continue;
      }
      flush();
    }
    cur = { items: [it] };
  }
  flush();
  return runs;
}

export function charRect(pt: PageText, item: number, from: number, to: number): Rect {
  const it = pt.items[item];
  const len = Math.max(1, it.str.length);
  const cw = it.w / len;
  return {
    x: it.x + cw * from,
    y: it.baseline - it.size * it.ascent,
    w: Math.max(1, cw * (to - from)),
    h: it.size * (it.ascent - it.descent),
  };
}

export function searchPage(
  pt: PageText,
  page: number,
  query: string,
  opts: { caseSensitive?: boolean; wholeWord?: boolean; regex?: boolean } = {},
): SearchHit[] {
  if (!query) return [];
  let re: RegExp;
  try {
    const src = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = new RegExp(opts.wholeWord ? `\\b${src}\\b` : src, opts.caseSensitive ? 'g' : 'gi');
  } catch {
    return [];
  }
  const hits: SearchHit[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(pt.plain))) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    const start = m.index;
    const end = start + m[0].length;
    const rects: Rect[] = [];
    let i = start;
    while (i < end) {
      const c = pt.map[i];
      if (!c) break;
      let j = i;
      while (j + 1 < end && pt.map[j + 1] && pt.map[j + 1].item === c.item) j++;
      const it = pt.items[c.item];
      if (it && c.off < it.str.length) rects.push(charRect(pt, c.item, c.off, Math.min(it.str.length, pt.map[j].off + 1)));
      i = j + 1;
    }
    const ctxStart = Math.max(0, start - 30);
    hits.push({
      page,
      rects,
      context: (ctxStart > 0 ? '…' : '') + pt.plain.slice(ctxStart, end + 40).replace(/\s+/g, ' '),
    });
    if (hits.length > 2000) break;
  }
  return hits;
}

/** Group runs into paragraph-like blocks for conversion (Word/HTML/Markdown). */
export interface Block {
  lines: TextRun[];
  size: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function groupBlocks(runs: TextRun[]): Block[] {
  // merge runs on the same baseline into lines first
  const sorted = [...runs].sort((a, b) => (Math.abs(a.baseline - b.baseline) < 2 ? a.x - b.x : a.baseline - b.baseline));
  const lines: TextRun[][] = [];
  for (const r of sorted) {
    const l = lines[lines.length - 1];
    if (l && Math.abs(l[0].baseline - r.baseline) < Math.max(2, r.size * 0.3)) l.push(r);
    else lines.push([r]);
  }
  const blocks: Block[] = [];
  let cur: Block | null = null;
  for (const l of lines) {
    const x = Math.min(...l.map((r) => r.x));
    const right = Math.max(...l.map((r) => r.x + r.w));
    const y = Math.min(...l.map((r) => r.y));
    const bottom = Math.max(...l.map((r) => r.y + r.h));
    const size = Math.max(...l.map((r) => r.size));
    const merged: TextRun = { ...l[0], text: l.map((r) => r.text).join(' '), x, y, w: right - x, h: bottom - y, size };
    if (cur) {
      const gap = y - (cur.y + cur.h);
      if (gap < size * 0.9 && Math.abs(size - cur.size) < 1.5 && Math.abs(x - cur.x) < size * 4) {
        cur.lines.push(merged);
        cur.w = Math.max(cur.x + cur.w, right) - Math.min(cur.x, x);
        cur.x = Math.min(cur.x, x);
        cur.h = bottom - cur.y;
        continue;
      }
    }
    cur = { lines: [merged], size, x, y, w: right - x, h: bottom - y };
    blocks.push(cur);
  }
  return blocks;
}

export interface PdfFontInfo {
  id: string;
  loadedName: string;
  bold: boolean;
  italic: boolean;
  data?: Uint8Array;
  fallbackName: string;
  familyName?: string;
}

/** Look up the pdf.js font object (only available after the page has been rendered). */
export function getFontInfo(page: PDFPageProxy, fontId: string): PdfFontInfo | null {
  try {
    const objs: any = (page as any).commonObjs;
    if (!objs?.has?.(fontId)) return null;
    const f = objs.get(fontId);
    if (!f) return null;
    return {
      id: fontId,
      loadedName: f.loadedName,
      bold: !!f.bold || !!f.black,
      italic: !!f.italic,
      data: f.data ? new Uint8Array(f.data) : undefined,
      fallbackName: f.fallbackName || 'sans-serif',
    };
  } catch {
    return null;
  }
}
