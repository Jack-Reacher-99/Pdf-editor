import type { PDFPage } from '@cantoo/pdf-lib';
import type { PdfObject, Pt, Rect } from '../types';

export interface PageFrame {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  rot: number; // 0, 90, 180, 270
  viewW: number;
  viewH: number;
}

export function frameOf(page: PDFPage): PageFrame {
  const box = page.getCropBox();
  const rot = (((page.getRotation().angle % 360) + 360) % 360) as number;
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.width;
  const y1 = box.y + box.height;
  const swap = rot === 90 || rot === 270;
  return { x0, y0, x1, y1, rot, viewW: swap ? box.height : box.width, viewH: swap ? box.width : box.height };
}

/** Convert a point in page view space (top-left origin, rotation applied) to PDF user space. */
export function toPdf(f: PageFrame, x: number, y: number): Pt {
  switch (f.rot) {
    case 90:
      return { x: f.x0 + y, y: f.y0 + x };
    case 180:
      return { x: f.x1 - x, y: f.y0 + y };
    case 270:
      return { x: f.x1 - y, y: f.y1 - x };
    default:
      return { x: f.x0 + x, y: f.y1 - y };
  }
}

/** Axis aligned PDF rectangle [llx, lly, urx, ury] for a view rect. */
export function rectToPdfBox(f: PageFrame, r: Rect): [number, number, number, number] {
  const a = toPdf(f, r.x, r.y);
  const b = toPdf(f, r.x + r.w, r.y + r.h);
  return [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];
}

export function normRect(a: Pt, b: Pt): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

export function hexToRgb01(hex: string): { r: number; g: number; b: number } {
  let h = (hex || '#000000').replace('#', '').trim();
  if (h.startsWith('rgb')) {
    const m = hex.match(/\d+(\.\d+)?/g) || ['0', '0', '0'];
    return { r: +m[0] / 255, g: +m[1] / 255, b: +m[2] / 255 };
  }
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

export function uid(prefix = 'o') {
  return prefix + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

export function objBounds(o: PdfObject): Rect {
  switch (o.type) {
    case 'highlight':
    case 'underline':
    case 'strikeout':
    case 'squiggly': {
      const xs = o.rects.flatMap((r) => [r.x, r.x + r.w]);
      const ys = o.rects.flatMap((r) => [r.y, r.y + r.h]);
      return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    }
    case 'ink': {
      const pts = o.paths.flat();
      if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 };
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const pad = o.width / 2;
      return { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, w: Math.max(...xs) - Math.min(...xs) + pad * 2, h: Math.max(...ys) - Math.min(...ys) + pad * 2 };
    }
    case 'line':
    case 'arrow':
    case 'measure':
      return normRect(o.a, o.b);
    case 'polygon':
    case 'area': {
      const xs = o.points.map((p) => p.x);
      const ys = o.points.map((p) => p.y);
      return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    }
    case 'note':
      return { x: o.at.x, y: o.at.y, w: 22, h: 22 };
    case 'textedit':
      return o.rect;
    default:
      return (o as { rect: Rect }).rect;
  }
}

/** Apply a point mapping to every coordinate of an object (used for move, scale, rotate). */
export function mapObject<T extends PdfObject>(o: T, fn: (p: Pt) => Pt, scaleLen = 1): T {
  const mr = (r: Rect): Rect => normRect(fn({ x: r.x, y: r.y }), fn({ x: r.x + r.w, y: r.y + r.h }));
  const c: any = structuredClone(o);
  switch (c.type) {
    case 'highlight':
    case 'underline':
    case 'strikeout':
    case 'squiggly':
      c.rects = c.rects.map(mr);
      break;
    case 'ink':
      c.paths = c.paths.map((p: Pt[]) => p.map(fn));
      break;
    case 'line':
    case 'arrow':
    case 'measure':
      c.a = fn(c.a);
      c.b = fn(c.b);
      break;
    case 'polygon':
    case 'area':
      c.points = c.points.map(fn);
      break;
    case 'note':
      c.at = fn(c.at);
      break;
    case 'textedit': {
      const dx = fn({ x: c.rect.x, y: c.rect.y });
      const ddy = dx.y - c.rect.y;
      c.rect = mr(c.rect);
      c.baseline += ddy;
      break;
    }
    case 'text':
    case 'callout':
      c.rect = mr(c.rect);
      if (c.anchor) c.anchor = fn(c.anchor);
      if (scaleLen !== 1) c.style.size *= scaleLen;
      break;
    default:
      if (c.rect) c.rect = mr(c.rect);
  }
  return c;
}

export function translateObject<T extends PdfObject>(o: T, dx: number, dy: number): T {
  return mapObject(o, (p) => ({ x: p.x + dx, y: p.y + dy }));
}

/** Rotate view-space geometry when the page itself is rotated clockwise by `delta` degrees. */
export function rotateObject<T extends PdfObject>(o: T, delta: number, w: number, h: number): T {
  const d = ((delta % 360) + 360) % 360;
  if (d === 0) return o;
  const fn = (p: Pt): Pt => (d === 90 ? { x: h - p.y, y: p.x } : d === 180 ? { x: w - p.x, y: h - p.y } : { x: p.y, y: w - p.x });
  return mapObject(o, fn);
}

export function rectContains(r: Rect, p: Pt, pad = 0) {
  return p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
}

export function rectsIntersect(a: Rect, b: Rect) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function distToSegment(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function polygonArea(pts: Pt[]) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s / 2);
}

/** Scalloped "cloud" outline as a polyline in view space. */
export function cloudPoints(r: Rect, bump = 8): Pt[] {
  const pts: Pt[] = [];
  const edge = (ax: number, ay: number, bx: number, by: number) => {
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.round(len / (bump * 2)));
    const nx = (by - ay) / len;
    const ny = -(bx - ax) / len;
    for (let i = 0; i < n; i++) {
      for (let k = 0; k <= 8; k++) {
        const t = (i + k / 8) / n;
        const bulge = Math.sin((k / 8) * Math.PI) * bump * 0.8;
        pts.push({ x: ax + (bx - ax) * t - nx * bulge, y: ay + (by - ay) * t - ny * bulge });
      }
    }
  };
  edge(r.x, r.y, r.x + r.w, r.y);
  edge(r.x + r.w, r.y, r.x + r.w, r.y + r.h);
  edge(r.x + r.w, r.y + r.h, r.x, r.y + r.h);
  edge(r.x, r.y + r.h, r.x, r.y);
  return pts;
}

export function fmtLen(points: number, unit: string, scale: number) {
  // scale = real units per inch on paper
  const inches = points / 72;
  const factor: Record<string, number> = { in: 1, cm: 2.54, mm: 25.4, pt: 72 };
  const v = unit in factor ? inches * factor[unit] : inches * scale;
  return `${v.toFixed(2)} ${unit}`;
}
