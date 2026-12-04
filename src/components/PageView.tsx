import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pdfjs, type PDFPageProxy } from '../core/pdfjs';
import { getFontInfo, getPageText, type TextRun } from '../core/text';
import { cssFamily, guessGeneric, registerEmbeddedFont } from '../core/fonts';
import { cloudPoints, distToSegment, fmtLen, mapObject, normRect, objBounds, polygonArea, rectContains, uid } from '../core/geom';
import {
  activeTab,
  addObject,
  checkpoint,
  getState,
  notify,
  openDialog,
  setFormValue,
  setState,
  setTool,
  updateObject,
  useStore,
  type DocTab,
} from '../store';
import type { FormFieldWidget, PdfObject, Pt, Rect, TextEditObj, Tool } from '../types';
import { goToPage } from '../actions';
import { loadSignatures } from './dialogs/signatures';
import { pickFiles } from '../platform';

const MARKUP_TOOLS: Tool[] = ['highlight', 'underline', 'strikeout', 'squiggly'];
const DRAG_TOOLS: Tool[] = ['rect', 'ellipse', 'cloud', 'line', 'arrow', 'measure', 'text', 'callout', 'link', 'whiteout', 'redact', 'crop', 'field-text', 'field-multiline', 'field-check', 'field-radio', 'field-dropdown', 'field-signature', 'field-date'];
const CLICK_TOOLS: Tool[] = ['note', 'stamp', 'image', 'signature', 'initials', 'checkmark', 'crossmark', 'dot', 'date', 'addText'];

interface Props {
  tab: DocTab;
  index: number;
  scale: number;
  root: HTMLElement | null;
}

type Drag =
  | { kind: 'move'; start: Pt; orig: PdfObject[]; moved: boolean }
  | { kind: 'resize'; start: Pt; orig: PdfObject[]; bounds: Rect; handle: string; moved: boolean };

export function PageView({ tab, index, scale, root }: Props) {
  const s = useStore();
  const info = tab.pages[index];
  const W = info.width * scale;
  const H = info.height * scale;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [rendered, setRendered] = useState(0);
  const [runs, setRuns] = useState<TextRun[]>([]);
  const [draft, setDraft] = useState<PdfObject | null>(null);
  const [cropRect, setCropRect] = useState<Rect | null>(null);
  const drawing = useRef<{ start: Pt; obj: PdfObject | null } | null>(null);
  const drag = useRef<Drag | null>(null);
  const polyRef = useRef<Pt[] | null>(null);
  const [polyPts, setPolyPts] = useState<Pt[] | null>(null);
  const [hover, setHover] = useState<Pt | null>(null);

  // ---------------------------------------------------------------- visibility
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => setVisible(e[0].isIntersecting), { root, rootMargin: '900px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    tab.pdf.getPage(index + 1).then((p) => alive && setPage(p));
    return () => {
      alive = false;
    };
  }, [visible, tab.version, tab.pdf, index]);

  // ---------------------------------------------------------------- canvas rendering
  const layerKey = tab.layers.map((l) => (l.visible ? 1 : 0)).join('');
  useEffect(() => {
    if (!page || !visible) return;
    const canvas = canvasRef.current!;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    let rs = scale * dpr;
    const maxPx = 16_000_000;
    if (info.width * rs * info.height * rs > maxPx) rs = Math.sqrt(maxPx / (info.width * info.height));
    const viewport = page.getViewport({ scale: rs });
    const off = document.createElement('canvas');
    off.width = Math.floor(viewport.width);
    off.height = Math.floor(viewport.height);
    const ctx = off.getContext('2d')!;
    let cancelled = false;
    const task = page.render({
      canvas: off,
      canvasContext: ctx,
      viewport,
      annotationMode: pdfjs.AnnotationMode.ENABLE_FORMS,
      optionalContentConfigPromise: tab.ocConfig ? Promise.resolve(tab.ocConfig) : undefined,
    } as any);
    const timer = setTimeout(() => void 0, 0);
    task.promise
      .then(() => {
        if (cancelled) return;
        canvas.width = off.width;
        canvas.height = off.height;
        canvas.getContext('2d')!.drawImage(off, 0, 0);
        setRendered((r) => r + 1);
      })
      .catch(() => void 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      task.cancel();
    };
  }, [page, scale, visible, layerKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- text layer (selection, markup, copy)
  useEffect(() => {
    if (!page || !visible || !textRef.current) return;
    const el = textRef.current;
    el.replaceChildren();
    const tl = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: el, viewport: page.getViewport({ scale }) });
    tl.render().catch(() => void 0);
    return () => tl.cancel();
  }, [page, scale, visible]);

  // ---------------------------------------------------------------- editable runs
  const editMode = s.mode === 'edit' && s.tool === 'editText';
  useEffect(() => {
    if (!page || !editMode) return;
    getPageText(page, index).then((pt) => setRuns(pt.runs));
  }, [page, editMode, index]);

  const objects = tab.objects.filter((o) => o.page === index && !o.hidden);
  const selected = new Set(s.selection);
  const pageHits = s.search.hits.map((h, i) => ({ h, i })).filter(({ h }) => h.page === index);

  // ---------------------------------------------------------------- helpers
  const toPt = (e: { clientX: number; clientY: number }): Pt => {
    const r = wrapRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  };

  const sampleColors = (r: Rect): { fg: string; bg: string } => {
    const c = canvasRef.current;
    if (!c || !c.width) return { fg: '#000000', bg: '#ffffff' };
    const k = c.width / info.width;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    const x = Math.max(0, Math.floor(r.x * k));
    const y = Math.max(0, Math.floor(r.y * k));
    const w = Math.max(1, Math.min(c.width - x, Math.ceil(r.w * k)));
    const h = Math.max(1, Math.min(c.height - y, Math.ceil(r.h * k)));
    let data: Uint8ClampedArray;
    try {
      data = ctx.getImageData(x, y, w, h).data;
    } catch {
      return { fg: '#000000', bg: '#ffffff' };
    }
    // background: most common colour on the border; foreground: furthest from background
    const counts = new Map<number, number>();
    const px = (i: number) => [data[i], data[i + 1], data[i + 2]];
    for (let xx = 0; xx < w; xx++)
      for (const yy of [0, h - 1]) {
        const [R, G, B] = px((yy * w + xx) * 4);
        const key = ((R >> 3) << 10) | ((G >> 3) << 5) | (B >> 3);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    let bgKey = 0;
    let best = -1;
    counts.forEach((v, key) => v > best && ((best = v), (bgKey = key)));
    const bg = [((bgKey >> 10) & 31) * 8 + 4, ((bgKey >> 5) & 31) * 8 + 4, (bgKey & 31) * 8 + 4];
    let fg = [0, 0, 0];
    let far = -1;
    for (let i = 0; i < data.length; i += 4 * 3) {
      const d = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
      if (d > far) {
        far = d;
        fg = [data[i], data[i + 1], data[i + 2]];
      }
    }
    const hex = (a: number[]) => '#' + a.map((v) => Math.min(255, Math.max(0, v)).toString(16).padStart(2, '0')).join('');
    const bgHex = hex(bg.map((v) => (v > 244 ? 255 : v)));
    return { fg: far < 60 ? '#000000' : hex(fg), bg: bgHex };
  };

  const P = s.props;
  const now = () => new Date().toLocaleDateString();

  // ---------------------------------------------------------------- start editing an existing text run
  const beginRunEdit = (run: TextRun) => {
    const existing = tab.objects.find((o) => o.type === 'textedit' && o.page === index && Math.abs(o.cover.x - run.x) < 0.5 && Math.abs(o.cover.y - run.y) < 0.5) as TextEditObj | undefined;
    if (existing) {
      setState({ selection: [existing.id], editingId: existing.id });
      return;
    }
    const fi = page ? getFontInfo(page, run.fontId) : null;
    const generic = fi ? guessGeneric(fi.fallbackName + ' ' + run.family) : run.family;
    const fontKey = fi?.data ? registerEmbeddedFont({ ...fi, fallbackName: generic }) : generic === 'serif' ? 'Times' : generic === 'monospace' ? 'Courier' : 'Helvetica';
    const { fg, bg } = sampleColors({ x: run.x, y: run.y, w: run.w, h: run.h });
    const o: TextEditObj = {
      id: uid(),
      type: 'textedit',
      page: index,
      cover: { x: run.x, y: run.y, w: run.w, h: run.h },
      rect: { x: run.x, y: run.y, w: run.w, h: run.h },
      baseline: run.baseline,
      original: run.text,
      text: run.text,
      style: { font: fontKey, size: +run.size.toFixed(2), color: fg, bold: !!fi?.bold, italic: !!fi?.italic, align: 'left' },
      coverColor: bg,
      sourceFontId: run.fontId,
    };
    addObject(o);
    setState({ editingId: o.id });
  };

  // ---------------------------------------------------------------- creation
  const makeDragObject = (a: Pt, b: Pt, t: Tool): PdfObject | null => {
    const r = normRect(a, b);
    const base = { id: drawing.current?.obj?.id ?? uid(), page: index };
    switch (t) {
      case 'rect':
      case 'ellipse':
      case 'cloud':
        return { ...base, type: t, rect: r, stroke: P.color, fill: P.fill, width: P.width, opacity: P.opacity, dash: P.dash };
      case 'line':
      case 'arrow':
        return { ...base, type: t, a, b, stroke: P.color, width: P.width, opacity: P.opacity, dash: P.dash };
      case 'measure':
        return { ...base, type: 'measure', a, b, stroke: P.color, width: Math.max(1, P.width * 0.6), opacity: 1, label: fmtLen(Math.hypot(b.x - a.x, b.y - a.y), s.measure.unit, s.measure.scale) };
      case 'text':
        return { ...base, type: 'text', rect: { ...r, w: Math.max(r.w, 40), h: Math.max(r.h, P.text.size * 1.6) }, text: '', style: { ...P.text } };
      case 'callout':
        return { ...base, type: 'callout', anchor: a, rect: { x: b.x, y: b.y - 20, w: 150, h: 40 }, text: '', style: { ...P.text, bg: '#fffbe6' }, border: P.color };
      case 'link':
        return { ...base, type: 'link', rect: r, url: '' };
      case 'whiteout':
        return { ...base, type: 'whiteout', rect: r, color: '#ffffff' };
      case 'redact':
        return { ...base, type: 'redact', rect: r, fill: P.redactFill };
      case 'field-text':
      case 'field-multiline':
      case 'field-check':
      case 'field-radio':
      case 'field-dropdown':
      case 'field-signature':
      case 'field-date': {
        const kind = t.slice(6) as any;
        const sq = kind === 'check' || kind === 'radio';
        const rr = sq ? { x: r.x, y: r.y, w: Math.max(12, Math.min(r.w, r.h) || 14), h: Math.max(12, Math.min(r.w, r.h) || 14) } : { ...r, w: Math.max(r.w, 60), h: Math.max(r.h, kind === 'multiline' ? 50 : 20) };
        const n = tab.objects.filter((o) => o.type === 'field').length + 1;
        return { ...base, type: 'field', kind, rect: rr, name: `${kind === 'radio' ? 'Option' : kind[0].toUpperCase() + kind.slice(1)}${n}`, group: kind === 'radio' ? 'Group1' : undefined, options: kind === 'dropdown' ? ['Option A', 'Option B', 'Option C'] : undefined };
      }
    }
    return null;
  };

  const placeClick = async (p: Pt, t: Tool) => {
    const base = { id: uid(), page: index };
    switch (t) {
      case 'note':
        addObject({ ...base, type: 'note', at: { x: p.x - 10, y: p.y - 10 }, color: '#f5b301', text: '', icon: 'Comment' });
        break;
      case 'stamp': {
        const w = Math.max(90, P.stampLabel.length * 11);
        addObject({ ...base, type: 'stamp', rect: { x: p.x - w / 2, y: p.y - 20, w, h: 40 }, label: P.stampLabel, sub: `${s.author} · ${now()}`, color: P.stampColor });
        break;
      }
      case 'addText':
        addObject({ ...base, type: 'text', rect: { x: p.x, y: p.y - P.text.size, w: 160, h: P.text.size * 1.6 }, text: '', style: { ...P.text } });
        setState({ editingId: base.id });
        break;
      case 'date':
        addObject({ ...base, type: 'text', rect: { x: p.x, y: p.y - 10, w: 90, h: 18 }, text: now(), style: { ...P.text, size: 12 } });
        break;
      case 'checkmark':
        addObject({ ...base, type: 'ink', paths: [[{ x: p.x - 6, y: p.y }, { x: p.x - 1, y: p.y + 6 }, { x: p.x + 8, y: p.y - 7 }]], color: P.color === '#e5484d' ? '#1c7ed6' : P.color, width: 2.2, opacity: 1 });
        break;
      case 'crossmark':
        addObject({ ...base, type: 'ink', paths: [[{ x: p.x - 6, y: p.y - 6 }, { x: p.x + 6, y: p.y + 6 }], [{ x: p.x + 6, y: p.y - 6 }, { x: p.x - 6, y: p.y + 6 }]], color: P.color, width: 2.2, opacity: 1 });
        break;
      case 'dot':
        addObject({ ...base, type: 'ellipse', rect: { x: p.x - 3, y: p.y - 3, w: 6, h: 6 }, stroke: P.color, fill: P.color, width: 0.5, opacity: 1 });
        break;
      case 'signature':
      case 'initials': {
        const sigs = loadSignatures().filter((x) => x.kind === (t === 'initials' ? 'initials' : 'signature'));
        const src = s.pendingImage ?? sigs[0]?.src;
        const meta = sigs.find((x) => x.src === src) ?? sigs[0];
        if (!src || !meta) {
          openDialog('signature', { kind: t, placeAt: { page: index, at: p } });
          return;
        }
        const w = t === 'initials' ? 60 : 160;
        const h = (w * meta.h) / meta.w;
        addObject({ ...base, type: 'signature', rect: { x: p.x - w / 2, y: p.y - h / 2, w, h }, src, opacity: 1 });
        break;
      }
      case 'image': {
        const src = s.pendingImage;
        if (src) {
          const img = new Image();
          img.src = src;
          await img.decode();
          const w = Math.min(info.width * 0.5, img.width * 0.75);
          const h = (w * img.height) / img.width;
          addObject({ ...base, type: 'image', rect: { x: p.x, y: p.y, w, h }, src, opacity: 1 });
          setState({ pendingImage: null });
          setTool('select');
          return;
        }
        const [f] = await pickFiles('.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg');
        if (!f) return;
        const blob = new Blob([f.bytes.slice()], { type: /\.svg$/i.test(f.name) ? 'image/svg+xml' : 'image/' + (f.name.split('.').pop() || 'png') });
        const bmp = await createImageBitmap(blob);
        const c = document.createElement('canvas');
        c.width = bmp.width;
        c.height = bmp.height;
        c.getContext('2d')!.drawImage(bmp, 0, 0);
        const isJpg = /\.jpe?g$/i.test(f.name);
        const dataUrl = c.toDataURL(isJpg ? 'image/jpeg' : 'image/png', 0.92);
        const w = Math.min(info.width * 0.5, bmp.width * 0.75);
        const h = (w * bmp.height) / bmp.width;
        addObject({ ...base, type: 'image', rect: { x: p.x, y: p.y, w, h }, src: dataUrl, opacity: 1 });
        setTool('select');
        return;
      }
    }
    if (t !== 'signature' && t !== 'initials' && t !== 'checkmark' && t !== 'crossmark' && t !== 'dot') setTool('select');
  };

  // ---------------------------------------------------------------- pointer handling for the interaction layer
  const tool = s.tool;
  const interactive = DRAG_TOOLS.includes(tool) || CLICK_TOOLS.includes(tool) || ['ink', 'marker', 'eraser', 'polygon', 'area', 'pan'].includes(tool);

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const p = toPt(e);
    tab.currentPage = index;
    if (tool === 'polygon' || tool === 'area') {
      const pts = polyRef.current ?? [];
      if (pts.length > 2 && Math.hypot(pts[0].x - p.x, pts[0].y - p.y) < 8 / scale) return finishPoly(true);
      polyRef.current = [...pts, p];
      setPolyPts(polyRef.current);
      return;
    }
    if (CLICK_TOOLS.includes(tool)) {
      e.preventDefault();
      placeClick(p, tool);
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    if (tool === 'ink' || tool === 'marker') {
      const o: PdfObject = { id: uid(), page: index, type: 'ink', paths: [[p]], color: tool === 'marker' ? P.markerColor : P.color, width: tool === 'marker' ? Math.max(8, P.width * 5) : P.width, opacity: tool === 'marker' ? 0.4 : P.opacity };
      drawing.current = { start: p, obj: o };
      setDraft(o);
      return;
    }
    if (tool === 'eraser') {
      drawing.current = { start: p, obj: null };
      eraseAt(p);
      return;
    }
    drawing.current = { start: p, obj: null };
  };

  const eraseAt = (p: Pt) => {
    const r = 6 / scale + 2;
    const hit = tab.objects.filter((o) => {
      if (o.page !== index || o.locked) return false;
      if (o.type === 'ink') return o.paths.some((path) => path.some((q, i) => (i ? distToSegment(p, path[i - 1], q) : Math.hypot(p.x - q.x, p.y - q.y)) < r + o.width / 2));
      if (o.type === 'line' || o.type === 'arrow' || o.type === 'measure') return distToSegment(p, o.a, o.b) < r;
      return ['highlight', 'underline', 'strikeout', 'squiggly', 'rect', 'ellipse', 'cloud', 'polygon'].includes(o.type) && rectContains(objBounds(o), p, r);
    });
    if (hit.length) {
      checkpoint(tab, 'Erase');
      tab.objects = tab.objects.filter((o) => !hit.includes(o));
      notify();
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = toPt(e);
    if (tool === 'polygon' || tool === 'area') setHover(p);
    const d = drawing.current;
    if (!d) return;
    if (tool === 'ink' || tool === 'marker') {
      const o = d.obj as Extract<PdfObject, { type: 'ink' }>;
      const path = o.paths[0];
      const last = path[path.length - 1];
      if (Math.hypot(last.x - p.x, last.y - p.y) > 0.8 / scale) {
        const next = { ...o, paths: [[...path, p]] };
        d.obj = next;
        setDraft(next);
      }
      return;
    }
    if (tool === 'eraser') return eraseAt(p);
    if (tool === 'crop') {
      setCropRect(normRect(d.start, p));
      return;
    }
    let b = p;
    if (e.shiftKey && (tool === 'line' || tool === 'arrow' || tool === 'measure')) {
      const ang = Math.round(Math.atan2(p.y - d.start.y, p.x - d.start.x) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(p.x - d.start.x, p.y - d.start.y);
      b = { x: d.start.x + len * Math.cos(ang), y: d.start.y + len * Math.sin(ang) };
    } else if (e.shiftKey && ['rect', 'ellipse', 'cloud'].includes(tool)) {
      const sz = Math.max(Math.abs(p.x - d.start.x), Math.abs(p.y - d.start.y));
      b = { x: d.start.x + Math.sign(p.x - d.start.x) * sz, y: d.start.y + Math.sign(p.y - d.start.y) * sz };
    }
    const o = makeDragObject(d.start, b, tool);
    d.obj = o;
    setDraft(o);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    e.preventDefault();
    const d = drawing.current;
    drawing.current = null;
    if (!d) return;
    const p = toPt(e);
    if (tool === 'eraser') return;
    if (tool === 'crop') {
      const r = normRect(d.start, p);
      setCropRect(null);
      if (r.w > 10 && r.h > 10) openDialog('crop', { rect: r, page: index });
      return;
    }
    let o = d.obj;
    if (!o) {
      // simple click with a drag tool: create a sensible default size
      if (tool === 'text') o = makeDragObject(p, { x: p.x + 160, y: p.y + P.text.size * 1.6 }, tool);
      else if (tool.startsWith('field-')) o = makeDragObject(p, { x: p.x + (tool === 'field-check' || tool === 'field-radio' ? 14 : 150), y: p.y + (tool === 'field-check' || tool === 'field-radio' ? 14 : tool === 'field-multiline' ? 60 : 22) }, tool);
      else if (tool === 'callout') o = makeDragObject(p, { x: p.x + 40, y: p.y - 40 }, tool);
      else return;
    }
    setDraft(null);
    if (!o) return;
    const b = objBounds(o);
    const tiny = o.type === 'ink' ? false : o.type === 'line' || o.type === 'arrow' || o.type === 'measure' ? Math.hypot(b.w, b.h) < 3 : b.w < 3 && b.h < 3;
    if (tiny) return;
    if (o.type === 'ink') {
      // merge into the previous stroke when drawing continuously with the same pen
      const prev = tab.objects[tab.objects.length - 1];
      if (prev && prev.type === 'ink' && prev.page === index && prev.color === o.color && prev.width === o.width && Date.now() - (prev.created ?? 0) < 1500 && tool === 'ink') {
        checkpoint(tab, 'Ink');
        tab.objects = tab.objects.map((x) => (x.id === prev.id ? { ...prev, paths: [...prev.paths, ...(o as any).paths], created: Date.now() } : x));
        notify();
        return;
      }
    }
    addObject(o, !['ink'].includes(o.type));
    if (o.type === 'text' || o.type === 'callout') setState({ editingId: o.id });
    if (o.type === 'link') setState({ inspector: true });
    if (!['ink', 'redact', 'whiteout', 'highlight'].includes(o.type) && !o.type.startsWith('field')) setTool('select');
  };

  const finishPoly = (closed: boolean) => {
    const pts = polyRef.current;
    polyRef.current = null;
    setPolyPts(null);
    if (!pts || pts.length < 2) return;
    const isArea = tool === 'area';
    const unitArea = (() => {
      const a = polygonArea(pts) / (72 * 72);
      const f: Record<string, number> = { in: 1, cm: 6.4516, mm: 645.16, pt: 5184 };
      return `${(a * (f[s.measure.unit] ?? s.measure.scale ** 2)).toFixed(2)} ${s.measure.unit}²`;
    })();
    addObject({ id: uid(), page: index, type: isArea ? 'area' : 'polygon', points: pts, stroke: P.color, fill: isArea ? P.color : P.fill, width: P.width, opacity: P.opacity, closed: closed || isArea, label: isArea ? unitArea : undefined });
  };

  // ---------------------------------------------------------------- text-selection based markup
  const onTextMouseUp = () => {
    const t = getState().tool;
    if (!MARKUP_TOOLS.includes(t) && t !== 'redact') return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !textRef.current) return;
    const wr = wrapRef.current!.getBoundingClientRect();
    const rects: Rect[] = [];
    for (let i = 0; i < sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      if (!textRef.current.contains(range.commonAncestorContainer)) continue;
      for (const cr of Array.from(range.getClientRects())) {
        if (cr.width < 1 || cr.height < 1) continue;
        const r = { x: (cr.left - wr.left) / scale, y: (cr.top - wr.top) / scale, w: cr.width / scale, h: cr.height / scale };
        // merge rects on the same line
        const same = rects.find((q) => Math.abs(q.y - r.y) < r.h * 0.5 && r.x <= q.x + q.w + 2 && r.x + r.w >= q.x - 2);
        if (same) {
          const x0 = Math.min(same.x, r.x);
          const x1 = Math.max(same.x + same.w, r.x + r.w);
          same.x = x0;
          same.w = x1 - x0;
          same.y = Math.min(same.y, r.y);
          same.h = Math.max(same.h, r.h);
        } else rects.push(r);
      }
    }
    const text = sel.toString();
    sel.removeAllRanges();
    if (!rects.length) return;
    if (t === 'redact') {
      checkpoint(tab, 'Mark redaction');
      tab.objects = [...tab.objects, ...rects.map((r) => ({ id: uid(), page: index, type: 'redact' as const, rect: r, fill: P.redactFill, author: s.author, created: Date.now() }))];
      notify();
      return;
    }
    const color = t === 'highlight' ? P.highlight : P.color;
    addObject({ id: uid(), page: index, type: t as 'highlight', rects, color, opacity: t === 'highlight' ? 0.45 : 1, text });
  };

  // ---------------------------------------------------------------- select / move / resize
  const canSelect = tool === 'select' && s.mode !== 'read' && s.mode !== 'organize';
  const onObjDown = (e: React.PointerEvent, o: PdfObject) => {
    if (!canSelect || e.button !== 0) return;
    e.stopPropagation();
    tab.currentPage = index;
    let sel = s.selection;
    if (e.shiftKey || e.metaKey || e.ctrlKey) sel = sel.includes(o.id) ? sel.filter((x) => x !== o.id) : [...sel, o.id];
    else if (!sel.includes(o.id)) sel = [o.id];
    if (s.editingId && s.editingId !== o.id) setState({ editingId: null });
    setState({ selection: sel });
    if (o.locked) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { kind: 'move', start: toPt(e), orig: tab.objects.filter((x) => sel.includes(x.id) && !x.locked).map((x) => structuredClone(x)), moved: false };
  };

  const onHandleDown = (e: React.PointerEvent, handle: string, bounds: Rect) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { kind: 'resize', start: toPt(e), orig: tab.objects.filter((x) => s.selection.includes(x.id) && !x.locked).map((x) => structuredClone(x)), bounds, handle, moved: false };
  };

  const onDragMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = toPt(e);
    let dx = p.x - d.start.x;
    let dy = p.y - d.start.y;
    if (!d.moved && Math.hypot(dx, dy) < 2 / scale) return;
    if (!d.moved) {
      checkpoint(tab, d.kind === 'move' ? 'Move' : 'Resize');
      d.moved = true;
    }
    const ids = new Set(d.orig.map((o) => o.id));
    let mapped: PdfObject[];
    if (d.kind === 'move') {
      if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
      mapped = d.orig.map((o) => mapObject(o, (q) => ({ x: q.x + dx, y: q.y + dy })));
    } else {
      const b = d.bounds;
      let x0 = b.x;
      let y0 = b.y;
      let x1 = b.x + b.w;
      let y1 = b.y + b.h;
      if (d.handle.includes('w')) x0 += dx;
      if (d.handle.includes('e')) x1 += dx;
      if (d.handle.includes('n')) y0 += dy;
      if (d.handle.includes('s')) y1 += dy;
      const keep = e.shiftKey || d.orig.some((o) => o.type === 'image' || o.type === 'signature');
      if (keep && d.handle.length === 2) {
        const sc = Math.max((x1 - x0) / b.w, (y1 - y0) / b.h);
        if (d.handle.includes('w')) x0 = x1 - b.w * sc;
        else x1 = x0 + b.w * sc;
        if (d.handle.includes('n')) y0 = y1 - b.h * sc;
        else y1 = y0 + b.h * sc;
      }
      const nb = normRect({ x: x0, y: y0 }, { x: x1, y: y1 });
      const sx = b.w ? nb.w / b.w : 1;
      const sy = b.h ? nb.h / b.h : 1;
      mapped = d.orig.map((o) => mapObject(o, (q) => ({ x: nb.x + (q.x - b.x) * sx, y: nb.y + (q.y - b.y) * sy })));
    }
    const byId = new Map(mapped.map((o) => [o.id, o]));
    tab.objects = tab.objects.map((o) => (ids.has(o.id) ? byId.get(o.id)! : o));
    notify();
  };
  const onDragUp = () => {
    drag.current = null;
  };

  // ---------------------------------------------------------------- keyboard nudge for selection
  useEffect(() => {
    if (index !== tab.currentPage) return;
    const onKey = (e: KeyboardEvent) => {
      const st = getState();
      if (!st.selection.length || st.editingId || (e.target as HTMLElement).closest('input,textarea,[contenteditable="true"],select')) return;
      const step = e.shiftKey ? 10 : 1;
      const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!delta) return;
      e.preventDefault();
      const t = activeTab();
      if (!t) return;
      checkpoint(t, 'Nudge');
      t.objects = t.objects.map((o) => (st.selection.includes(o.id) && !o.locked ? mapObject(o, (q) => ({ x: q.x + delta[0], y: q.y + delta[1] })) : o));
      notify();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, tab]);

  // ---------------------------------------------------------------- render helpers
  const selBounds = useMemo(() => {
    const sel = objects.filter((o) => selected.has(o.id));
    if (!sel.length) return null;
    const bs = sel.map(objBounds);
    const x0 = Math.min(...bs.map((b) => b.x));
    const y0 = Math.min(...bs.map((b) => b.y));
    const x1 = Math.max(...bs.map((b) => b.x + b.w));
    const y1 = Math.max(...bs.map((b) => b.y + b.h));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }, [objects, s.selection]); // eslint-disable-line react-hooks/exhaustive-deps

  const textSelectable = s.mode === 'read' || MARKUP_TOOLS.includes(tool) || (tool === 'select' && s.mode !== 'organize') || tool === 'redact';
  const filter = s.readingFilter === 'night' ? 'invert(0.9) hue-rotate(180deg)' : s.readingFilter === 'sepia' ? 'sepia(0.55) brightness(0.97)' : s.readingFilter === 'gray' ? 'grayscale(1)' : undefined;

  const svgObjs = [...objects, ...(draft ? [draft] : [])];

  return (
    <div
      ref={wrapRef}
      className={`page ${index === tab.currentPage ? 'is-current' : ''}`}
      data-page={index}
      style={{ width: W, height: H, ['--total-scale-factor' as any]: scale, ['--scale-round-x' as any]: '1px', ['--scale-round-y' as any]: '1px' }}
      onPointerMove={onDragMove}
      onPointerUp={onDragUp}
      onPointerDown={() => {
        if (canSelect && !drag.current) {
          setState({ selection: [], editingId: null });
        }
      }}
    >
      <canvas ref={canvasRef} className="page-canvas" style={{ width: W, height: H, filter }} />
      {!rendered && <div className="page-loading">{index + 1}</div>}
      <div ref={textRef} className={`textLayer ${textSelectable ? '' : 'no-select'}`} onMouseUp={onTextMouseUp} onTouchEnd={onTextMouseUp} />

      {/* search hits */}
      {pageHits.map(({ h, i }) =>
        h.rects.map((r, k) => <div key={`${i}-${k}`} className={`search-hit ${i === s.search.index ? 'active' : ''}`} style={{ left: r.x * scale, top: r.y * scale, width: r.w * scale, height: r.h * scale }} />),
      )}

      {/* vector objects */}
      <svg className="obj-svg" width={W} height={H} viewBox={`0 0 ${info.width} ${info.height}`}>
        <defs>
          <marker id={`ah-${index}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill="context-stroke" />
          </marker>
        </defs>
        {svgObjs.map((o) => (
          <SvgObject key={o.id} o={o} pageIndex={index} />
        ))}
        {polyPts && (
          <polyline points={[...polyPts, ...(hover ? [hover] : [])].map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke={P.color} strokeWidth={P.width} strokeDasharray="4 3" />
        )}
      </svg>

      {/* html objects */}
      {svgObjs.map((o) => (
        <HtmlObject key={'h' + o.id} o={o} scale={scale} editing={s.editingId === o.id} />
      ))}

      {/* editable text runs */}
      {editMode &&
        runs.map((r) => {
          const covered = objects.some((o) => o.type === 'textedit' && Math.abs(o.cover.x - r.x) < 0.5 && Math.abs(o.cover.y - r.y) < 0.5);
          if (covered) return null;
          return (
            <div
              key={r.id}
              className="text-run"
              title="Click to edit this text"
              style={{ left: r.x * scale - 1, top: r.y * scale - 1, width: r.w * scale + 2, height: r.h * scale + 2 }}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                beginRunEdit(r);
              }}
            />
          );
        })}

      {/* hit boxes for selection */}
      {canSelect &&
        objects.map((o) => {
          const b = objBounds(o);
          const pad = 3 / scale;
          return (
            <div
              key={'hit' + o.id}
              className={`hitbox ${o.locked ? 'locked' : ''}`}
              style={{ left: (b.x - pad) * scale, top: (b.y - pad) * scale, width: (b.w + pad * 2) * scale, height: (b.h + pad * 2) * scale }}
              onPointerDown={(e) => onObjDown(e, o)}
              onDoubleClick={() => (o.type === 'text' || o.type === 'callout' || o.type === 'textedit') && setState({ editingId: o.id })}
            />
          );
        })}

      {/* selection frame */}
      {canSelect && selBounds && !s.editingId && (
        <div className="sel-frame" style={{ left: selBounds.x * scale - 4, top: selBounds.y * scale - 4, width: selBounds.w * scale + 8, height: selBounds.h * scale + 8 }}>
          {['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].map((h) => (
            <span key={h} className={`handle h-${h}`} onPointerDown={(e) => onHandleDown(e, h, selBounds)} />
          ))}
        </div>
      )}

      {/* links in read mode */}
      {(s.mode === 'read' || tool === 'pan') &&
        tab.links[index]?.map((l, i) => (
          <a
            key={i}
            className="pdf-link"
            href={l.url || '#'}
            target="_blank"
            rel="noreferrer noopener"
            title={l.url || 'Go to destination'}
            style={{ left: l.rect.x * scale, top: l.rect.y * scale, width: l.rect.w * scale, height: l.rect.h * scale }}
            onClick={async (e) => {
              if (l.url) return;
              e.preventDefault();
              try {
                const dest = typeof l.dest === 'string' ? await tab.pdf.getDestination(l.dest) : (l.dest as any[]);
                if (dest?.[0] != null) goToPage(typeof dest[0] === 'number' ? dest[0] : await tab.pdf.getPageIndex(dest[0]));
              } catch {
                /* ignore */
              }
            }}
          />
        ))}

      {/* form widgets */}
      {s.mode !== 'organize' && s.mode !== 'edit' && tab.widgets.filter((w) => w.page === index).map((w) => <FieldInput key={w.id} w={w} scale={scale} tab={tab} />)}

      {/* interaction layer for drawing tools */}
      {interactive && (
        <div
          className={`interact tool-${tool}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onDoubleClick={() => (tool === 'polygon' || tool === 'area') && finishPoly(tool === 'area')}
        />
      )}
      {cropRect && <div className="crop-rect" style={{ left: cropRect.x * scale, top: cropRect.y * scale, width: cropRect.w * scale, height: cropRect.h * scale }} />}
    </div>
  );
}

// ==================================================================== object renderers

function SvgObject({ o, pageIndex }: { o: PdfObject; pageIndex: number }) {
  switch (o.type) {
    case 'highlight':
      return (
        <g style={{ mixBlendMode: 'multiply' }}>
          {o.rects.map((r, i) => (
            <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} fill={o.color} opacity={o.opacity} rx={1} />
          ))}
        </g>
      );
    case 'underline':
    case 'strikeout':
      return (
        <g>
          {o.rects.map((r, i) => {
            const y = o.type === 'underline' ? r.y + r.h * 0.92 : r.y + r.h * 0.55;
            return <line key={i} x1={r.x} x2={r.x + r.w} y1={y} y2={y} stroke={o.color} strokeWidth={Math.max(0.8, r.h * 0.07)} opacity={o.opacity} />;
          })}
        </g>
      );
    case 'squiggly':
      return (
        <g>
          {o.rects.map((r, i) => {
            const amp = Math.max(1, r.h * 0.06);
            const pts: string[] = [];
            for (let x = r.x, k = 0; x <= r.x + r.w; x += amp * 2, k++) pts.push(`${x},${r.y + r.h * 0.94 + (k % 2 ? -amp : amp)}`);
            return <polyline key={i} points={pts.join(' ')} fill="none" stroke={o.color} strokeWidth={Math.max(0.6, r.h * 0.05)} opacity={o.opacity} />;
          })}
        </g>
      );
    case 'ink':
      return (
        <g style={o.opacity < 0.7 ? { mixBlendMode: 'multiply' } : undefined}>
          {o.paths.map((p, i) =>
            p.length === 1 ? (
              <circle key={i} cx={p[0].x} cy={p[0].y} r={o.width / 2} fill={o.color} opacity={o.opacity} />
            ) : (
              <path key={i} d={smooth(p)} fill="none" stroke={o.color} strokeWidth={o.width} strokeLinecap="round" strokeLinejoin="round" opacity={o.opacity} />
            ),
          )}
        </g>
      );
    case 'rect':
      return <rect x={o.rect.x} y={o.rect.y} width={o.rect.w} height={o.rect.h} fill={o.fill ?? 'none'} fillOpacity={o.opacity} stroke={o.stroke} strokeOpacity={o.opacity} strokeWidth={o.width} strokeDasharray={o.dash ? `${o.width * 3} ${o.width * 2}` : undefined} />;
    case 'ellipse':
      return <ellipse cx={o.rect.x + o.rect.w / 2} cy={o.rect.y + o.rect.h / 2} rx={o.rect.w / 2} ry={o.rect.h / 2} fill={o.fill ?? 'none'} fillOpacity={o.opacity} stroke={o.stroke} strokeOpacity={o.opacity} strokeWidth={o.width} strokeDasharray={o.dash ? `${o.width * 3} ${o.width * 2}` : undefined} />;
    case 'cloud':
      return <polygon points={cloudPoints(o.rect).map((p) => `${p.x},${p.y}`).join(' ')} fill={o.fill ?? 'none'} fillOpacity={o.opacity} stroke={o.stroke} strokeWidth={o.width} strokeOpacity={o.opacity} strokeLinejoin="round" />;
    case 'line':
    case 'arrow':
    case 'measure':
      return (
        <g>
          <line x1={o.a.x} y1={o.a.y} x2={o.b.x} y2={o.b.y} stroke={o.stroke} strokeWidth={o.width} opacity={o.opacity} strokeLinecap="round" strokeDasharray={o.dash ? `${o.width * 3} ${o.width * 2}` : undefined} markerEnd={o.type === 'arrow' ? `url(#ah-${pageIndex})` : undefined} />
          {o.type === 'measure' && (
            <>
              {[o.a, o.b].map((p, i) => {
                const ang = Math.atan2(o.b.y - o.a.y, o.b.x - o.a.x) + Math.PI / 2;
                return <line key={i} x1={p.x + 5 * Math.cos(ang)} y1={p.y + 5 * Math.sin(ang)} x2={p.x - 5 * Math.cos(ang)} y2={p.y - 5 * Math.sin(ang)} stroke={o.stroke} strokeWidth={o.width} />;
              })}
              <text x={(o.a.x + o.b.x) / 2} y={(o.a.y + o.b.y) / 2 - 4} fontSize={9} textAnchor="middle" fill={o.stroke} fontFamily="Helvetica, Arial, sans-serif" paintOrder="stroke" stroke="#fff" strokeWidth={2.5}>
                {o.label}
              </text>
            </>
          )}
        </g>
      );
    case 'polygon':
    case 'area': {
      const pts = o.points.map((p) => `${p.x},${p.y}`).join(' ');
      const cx = o.points.reduce((s, p) => s + p.x, 0) / o.points.length;
      const cy = o.points.reduce((s, p) => s + p.y, 0) / o.points.length;
      return (
        <g>
          {o.closed ? <polygon points={pts} fill={o.fill ?? 'none'} fillOpacity={o.opacity * 0.6} stroke={o.stroke} strokeWidth={o.width} strokeOpacity={o.opacity} /> : <polyline points={pts} fill="none" stroke={o.stroke} strokeWidth={o.width} strokeOpacity={o.opacity} />}
          {o.label && (
            <text x={cx} y={cy} fontSize={9} fontWeight={700} textAnchor="middle" fill={o.stroke} fontFamily="Helvetica, Arial, sans-serif" paintOrder="stroke" stroke="#fff" strokeWidth={2.5}>
              {o.label}
            </text>
          )}
        </g>
      );
    }
    case 'callout':
      return o.anchor ? <line x1={o.anchor.x} y1={o.anchor.y} x2={o.rect.x} y2={o.rect.y + o.rect.h / 2} stroke={o.border || o.style.color} strokeWidth={1} /> : null;
    default:
      return null;
  }
}

function smooth(pts: Pt[]) {
  if (pts.length < 3) return `M${pts.map((p) => `${p.x} ${p.y}`).join(' L')}`;
  let d = `M${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    d += ` Q${pts[i].x} ${pts[i].y} ${mx} ${my}`;
  }
  const l = pts[pts.length - 1];
  return d + ` L${l.x} ${l.y}`;
}

function Editable({ value, onCommit, style, className, multiline = true }: { value: string; onCommit: (v: string) => void; style: React.CSSProperties; className?: string; multiline?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.innerText = value;
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div
      ref={ref}
      className={className}
      style={style}
      contentEditable
      suppressContentEditableWarning
      spellCheck
      onPointerDown={(e) => e.stopPropagation()}
      onBlur={() => {
        onCommit(ref.current!.innerText.replace(/\n$/, ''));
        setState({ editingId: null });
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          ref.current!.blur();
        }
      }}
    />
  );
}

function textCss(st: import('../types').TextStyle, scale: number): React.CSSProperties {
  return {
    fontFamily: cssFamily(st.font),
    fontSize: st.size * scale,
    color: st.color,
    fontWeight: st.bold ? 700 : 400,
    fontStyle: st.italic ? 'italic' : 'normal',
    textDecoration: [st.underline && 'underline', st.strike && 'line-through'].filter(Boolean).join(' ') || undefined,
    textAlign: st.align ?? 'left',
    lineHeight: st.lineHeight ?? 1.2,
    letterSpacing: st.letterSpacing ? st.letterSpacing * scale : undefined,
  };
}

function HtmlObject({ o, scale, editing }: { o: PdfObject; scale: number; editing: boolean }) {
  const pos = (r: Rect): React.CSSProperties => ({ left: r.x * scale, top: r.y * scale, width: r.w * scale, height: r.h * scale });
  switch (o.type) {
    case 'text':
    case 'callout': {
      const pad = o.border || o.style.bg ? 4 * scale : 0;
      const style: React.CSSProperties = { ...pos(o.rect), ...textCss(o.style, scale), background: o.style.bg ?? undefined, border: o.border ? `${Math.max(1, scale)}px solid ${o.border}` : undefined, padding: pad };
      if (editing) return <Editable className="obj-text editing" style={{ ...style, height: 'auto', minHeight: o.rect.h * scale }} value={o.text} onCommit={(v) => updateObject(o.id, { text: v } as any, true, 'Edit text')} />;
      return (
        <div className="obj-text" style={style}>
          {o.text || <span className="placeholder">Type here…</span>}
        </div>
      );
    }
    case 'textedit': {
      const asc = 0.86;
      const top = (o.baseline - o.style.size * asc) * scale;
      const textStyle: React.CSSProperties = { ...textCss(o.style, scale), position: 'absolute', left: o.rect.x * scale, top, lineHeight: 1, whiteSpace: 'pre', minWidth: 4 };
      return (
        <>
          <div className="obj-cover" style={{ ...pos({ x: o.cover.x - 0.8, y: o.cover.y - 0.8, w: o.cover.w + 1.6, h: o.cover.h + 1.6 }), background: o.coverColor }} />
          {editing ? (
            <Editable className="obj-textedit editing" multiline style={textStyle} value={o.text} onCommit={(v) => updateObject(o.id, { text: v } as any, true, 'Edit text')} />
          ) : (
            <div className="obj-textedit" style={textStyle}>
              {o.text}
            </div>
          )}
        </>
      );
    }
    case 'whiteout':
      return <div className="obj-whiteout" style={{ ...pos(o.rect), background: o.color }} />;
    case 'redact':
      return (
        <div className="obj-redact" style={{ ...pos(o.rect), ['--fill' as any]: o.fill }}>
          {o.overlayText && <span>{o.overlayText}</span>}
        </div>
      );
    case 'image':
    case 'signature':
      return <img className="obj-image" src={o.src} alt="" draggable={false} style={{ ...pos(o.rect), opacity: o.opacity }} />;
    case 'stamp': {
      const f = Math.min(o.rect.h * (o.sub ? 0.42 : 0.55), (o.rect.w * 0.9) / Math.max(1, o.label.length * 0.68));
      return (
        <div className="obj-stamp" style={{ ...pos(o.rect), color: o.color, borderColor: o.color, borderWidth: Math.max(1.5, o.rect.h * 0.05) * scale }}>
          <b style={{ fontSize: f * scale }}>{o.label.toUpperCase()}</b>
          {o.sub && <small style={{ fontSize: o.rect.h * 0.18 * scale }}>{o.sub}</small>}
        </div>
      );
    }
    case 'note':
      return (
        <div className="obj-note" style={{ left: o.at.x * scale, top: o.at.y * scale, width: 20 * scale, height: 20 * scale, background: o.color }} title={o.text}>
          <svg viewBox="0 0 24 24" width="70%" height="70%" fill="none" stroke="#1b1f2a" strokeWidth={2}>
            <path d="M4 5h16v11H10l-5 4v-4H4z" />
          </svg>
        </div>
      );
    case 'link':
      return <div className="obj-link" style={pos(o.rect)} title={o.url || (o.toPage != null ? `Page ${o.toPage + 1}` : 'Link')} />;
    case 'field':
      return (
        <div className={`obj-field kind-${o.kind}`} style={pos(o.rect)}>
          <span>{o.kind === 'check' ? '' : o.kind === 'radio' ? '' : o.name}</span>
        </div>
      );
    default:
      return null;
  }
}

// ==================================================================== interactive AcroForm fields

function FieldInput({ w, scale, tab }: { w: FormFieldWidget; scale: number; tab: DocTab }) {
  const s = getState();
  const v = tab.formValues[w.name];
  const [local, setLocal] = useState<string>(typeof v === 'string' ? v : '');
  useEffect(() => setLocal(typeof v === 'string' ? v : ''), [v]);
  const style: React.CSSProperties = {
    left: w.rect.x * scale,
    top: w.rect.y * scale,
    width: w.rect.w * scale,
    height: w.rect.h * scale,
    fontSize: Math.max(8, Math.min(w.fontSize || w.rect.h * 0.62, 14)) * scale,
  };
  const cls = `field-input ${s.showFormHighlight ? 'hl' : ''} ${w.readOnly ? 'ro' : ''}`;
  if (w.kind === 'text') {
    return w.multiline ? (
      <textarea className={cls} style={style} value={local} readOnly={w.readOnly} maxLength={w.maxLen} onChange={(e) => setLocal(e.target.value)} onBlur={() => setFormValue(w.name, local)} onPointerDown={(e) => e.stopPropagation()} />
    ) : (
      <input className={cls} style={style} value={local} readOnly={w.readOnly} maxLength={w.maxLen} onChange={(e) => setLocal(e.target.value)} onBlur={() => setFormValue(w.name, local)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} onPointerDown={(e) => e.stopPropagation()} />
    );
  }
  if (w.kind === 'check') {
    return (
      <label className={cls + ' check'} style={style} onPointerDown={(e) => e.stopPropagation()}>
        <input type="checkbox" checked={!!v} disabled={w.readOnly} onChange={(e) => setFormValue(w.name, e.target.checked)} />
        <span>{v ? '✓' : ''}</span>
      </label>
    );
  }
  if (w.kind === 'radio') {
    const on = v === w.exportValue;
    return (
      <label className={cls + ' radio'} style={style} onPointerDown={(e) => e.stopPropagation()}>
        <input type="radio" name={tab.id + w.name} checked={on} disabled={w.readOnly} onChange={() => setFormValue(w.name, w.exportValue ?? 'On')} />
        <span>{on ? '●' : ''}</span>
      </label>
    );
  }
  if (w.kind === 'choice') {
    return (
      <select className={cls} style={style} value={local} disabled={w.readOnly} onChange={(e) => setFormValue(w.name, e.target.value)} onPointerDown={(e) => e.stopPropagation()}>
        <option value="" />
        {w.options?.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  }
  if (w.kind === 'signature') {
    return (
      <button
        className={cls + ' sig'}
        style={style}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => openDialog('signature', { kind: 'signature', placeRect: { page: w.page, rect: w.rect } })}
      >
        ✍ Sign here
      </button>
    );
  }
  return null;
}
