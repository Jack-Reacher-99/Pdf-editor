import { useSyncExternalStore } from 'react';
import { closePdf, loadPdf, PasswordRequired, type PDFDocumentProxy } from './core/pdfjs';
import type { Bookmark, DocMeta, FormFieldWidget, Mode, PageInfo, PdfObject, Rect, SearchHit, Snapshot, TextStyle, Tool } from './types';
import { rotateObject, uid } from './core/geom';
import type { OpResult } from './core/pageops';

export interface LinkArea {
  rect: Rect;
  url?: string;
  dest?: unknown;
}

export interface OutlineNode {
  title: string;
  page: number;
  level: number;
  id: string;
}

export interface Attachment {
  name: string;
  description: string;
  content?: Uint8Array | null;
}

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
}

export class DocTab {
  id = uid('t');
  name: string;
  path?: string;
  bytes: Uint8Array;
  pdf!: PDFDocumentProxy;
  pages: PageInfo[] = [];
  objects: PdfObject[] = [];
  formValues: Record<string, string | boolean> = {};
  widgets: FormFieldWidget[] = [];
  links: LinkArea[][] = [];
  outline: OutlineNode[] = [];
  bookmarks: Bookmark[] | null = null;
  meta: DocMeta | null = null;
  originalMeta: DocMeta = { title: '', author: '', subject: '', keywords: '', creator: '', producer: '' };
  attachments: Attachment[] = [];
  layers: Layer[] = [];
  ocConfig: any = null;
  security: { userPassword?: string; ownerPassword?: string } | null = null;
  undo: Snapshot[] = [];
  redo: Snapshot[] = [];
  dirty = false;
  version = 0;
  currentPage = 0;
  scrollTop = 0;
  zoom = 1;
  fitMode: 'width' | 'page' | 'custom' = 'width';
  savedAt = 0;
  pdfVersion = '';

  constructor(name: string, bytes: Uint8Array, path?: string) {
    this.name = name;
    this.bytes = bytes;
    this.path = path;
  }
}

export interface ToolProps {
  color: string;
  fill: string | null;
  width: number;
  opacity: number;
  dash: boolean;
  text: TextStyle;
  stampLabel: string;
  stampColor: string;
  highlight: string;
  markerColor: string;
  redactFill: string;
}

export interface UIState {
  tabs: DocTab[];
  active: string | null;
  mode: Mode;
  tool: Tool;
  props: ToolProps;
  selection: string[];
  viewMode: 'continuous' | 'single' | 'two' | 'book';
  theme: 'ink' | 'paper' | 'aurora' | 'contrast';
  readingFilter: 'none' | 'night' | 'sepia' | 'gray';
  panel: 'pages' | 'outline' | 'comments' | 'search' | 'attachments' | 'layers' | 'fields' | null;
  inspector: boolean;
  dialog: { id: string; data?: any } | null;
  palette: boolean;
  busy: { msg: string; progress?: number } | null;
  toasts: { id: string; msg: string; kind: 'info' | 'ok' | 'err' }[];
  search: { query: string; hits: SearchHit[]; index: number; caseSensitive: boolean; wholeWord: boolean; regex: boolean; running: boolean };
  author: string;
  measure: { unit: string; scale: number };
  presentation: boolean;
  editingId: string | null;
  pendingImage: string | null; // data url to place with the image/signature tool
  pendingStampId: string | null;
  recent: { name: string; path?: string; time: number }[];
  showFormHighlight: boolean;
  snap: boolean;
  compact: boolean;
  pageSel: number[];
  clipboard: PdfObject[];
}

const loadPref = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem('vellora.' + k);
    return v ? (JSON.parse(v) as T) : d;
  } catch {
    return d;
  }
};
export const savePref = (k: string, v: unknown) => {
  try {
    localStorage.setItem('vellora.' + k, JSON.stringify(v));
  } catch {
    /* ignore */
  }
};

export const defaultText: TextStyle = { font: 'Helvetica', size: 14, color: '#1b1f2a', bold: false, italic: false, align: 'left', lineHeight: 1.25, bg: null };

let state: UIState = {
  tabs: [],
  active: null,
  mode: 'read',
  tool: 'select',
  props: loadPref('props', {
    color: '#e5484d',
    fill: null,
    width: 2,
    opacity: 1,
    dash: false,
    text: defaultText,
    stampLabel: 'Approved',
    stampColor: '#2f9e44',
    highlight: '#ffd43b',
    markerColor: '#ffd43b',
    redactFill: '#000000',
  }),
  selection: [],
  viewMode: loadPref('viewMode', 'continuous'),
  theme: loadPref('theme', 'ink'),
  readingFilter: 'none',
  panel: loadPref('panel', 'pages'),
  inspector: true,
  dialog: null,
  palette: false,
  busy: null,
  toasts: [],
  search: { query: '', hits: [], index: 0, caseSensitive: false, wholeWord: false, regex: false, running: false },
  author: loadPref('author', 'Me'),
  measure: loadPref('measure', { unit: 'in', scale: 1 }),
  presentation: false,
  editingId: null,
  pendingImage: null,
  pendingStampId: null,
  recent: loadPref('recent', []),
  showFormHighlight: true,
  snap: true,
  compact: false,
  pageSel: [],
  clipboard: [],
};

const listeners = new Set<() => void>();
let tick = 0;
export const getState = () => state;
export function setState(patch: Partial<UIState> | ((s: UIState) => Partial<UIState>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  if ('props' in p) savePref('props', state.props);
  if ('theme' in p) savePref('theme', state.theme);
  if ('viewMode' in p) savePref('viewMode', state.viewMode);
  if ('panel' in p) savePref('panel', state.panel);
  if ('author' in p) savePref('author', state.author);
  if ('measure' in p) savePref('measure', state.measure);
  notify();
}
export function notify() {
  tick++;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Re-render on any store change; components read what they need from the returned state. */
export function useStore(): UIState {
  useSyncExternalStore(subscribe, () => tick);
  return state;
}

export const activeTab = (): DocTab | null => state.tabs.find((t) => t.id === state.active) ?? null;

// ------------------------------------------------------------------ toasts & busy

export function toast(msg: string, kind: 'info' | 'ok' | 'err' = 'info') {
  const id = uid('m');
  setState((s) => ({ toasts: [...s.toasts, { id, msg, kind }] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'err' ? 6000 : 3200);
}

export async function busy<T>(msg: string, fn: (progress: (p: number, m?: string) => void) => Promise<T>): Promise<T | undefined> {
  setState({ busy: { msg, progress: undefined } });
  try {
    return await fn((p, m) => setState({ busy: { msg: m ?? msg, progress: p } }));
  } catch (e: any) {
    console.error(e);
    toast(e?.message ?? String(e), 'err');
    return undefined;
  } finally {
    setState({ busy: null });
  }
}

// ------------------------------------------------------------------ password prompt

let pwResolver: ((v: string | null) => void) | null = null;
export function askPassword(name: string, incorrect: boolean): Promise<string | null> {
  return new Promise((res) => {
    pwResolver = res;
    setState({ dialog: { id: 'password', data: { name, incorrect } } });
  });
}
export function resolvePassword(v: string | null) {
  pwResolver?.(v);
  pwResolver = null;
  setState({ dialog: null });
}

// ------------------------------------------------------------------ document loading

async function hydrate(tab: DocTab) {
  const pdf = tab.pdf;
  const pages: PageInfo[] = [];
  const widgets: FormFieldWidget[] = [];
  const links: LinkArea[][] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const p = await pdf.getPage(i);
    const vp = p.getViewport({ scale: 1 });
    pages.push({ width: vp.width, height: vp.height, rotation: p.rotate });
    const pageLinks: LinkArea[] = [];
    try {
      const annots = await p.getAnnotations();
      for (const a of annots) {
        const [x1, y1] = vp.convertToViewportPoint(a.rect[0], a.rect[1]);
        const [x2, y2] = vp.convertToViewportPoint(a.rect[2], a.rect[3]);
        const rect = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
        if (a.subtype === 'Link') {
          pageLinks.push({ rect, url: a.url || a.unsafeUrl, dest: a.dest });
        } else if (a.subtype === 'Widget' && a.fieldName) {
          const kind = a.fieldType === 'Tx' ? 'text' : a.fieldType === 'Ch' ? 'choice' : a.fieldType === 'Sig' ? 'signature' : a.checkBox ? 'check' : a.radioButton ? 'radio' : 'button';
          widgets.push({
            id: a.id,
            name: a.fieldName,
            page: i - 1,
            rect,
            kind,
            multiline: !!a.multiLine,
            options: a.options?.map((o: any) => ({ value: o.exportValue ?? o.displayValue, label: o.displayValue ?? o.exportValue })),
            exportValue: a.exportValue ?? a.buttonValue,
            readOnly: !!a.readOnly,
            combo: !!a.combo,
            maxLen: a.maxLen || undefined,
            fontSize: a.defaultAppearanceData?.fontSize || undefined,
          });
          if (!(a.fieldName in tab.formValues)) {
            const v = a.fieldValue;
            if (kind === 'check') tab.formValues[a.fieldName] = v != null && v !== 'Off' && v !== '';
            else if (kind === 'radio') {
              if (v && v !== 'Off') tab.formValues[a.fieldName] = v;
            } else if (v != null) tab.formValues[a.fieldName] = Array.isArray(v) ? v.join('\u0001') : String(v);
          }
        }
      }
    } catch (e) {
      console.warn('annotations', e);
    }
    links.push(pageLinks);
  }
  tab.pages = pages;
  tab.widgets = widgets;
  tab.links = links;

  // outline
  tab.outline = [];
  try {
    const outline = await pdf.getOutline();
    const walk = async (items: any[], level: number) => {
      for (const it of items ?? []) {
        let page = 0;
        try {
          const dest = typeof it.dest === 'string' ? await pdf.getDestination(it.dest) : it.dest;
          if (dest?.[0]) page = typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0]);
        } catch {
          /* unresolved */
        }
        tab.outline.push({ id: uid('b'), title: it.title, page, level });
        if (it.items?.length) await walk(it.items, level + 1);
      }
    };
    await walk(outline ?? [], 0);
  } catch {
    /* no outline */
  }

  try {
    const md = await pdf.getMetadata();
    const info: any = md.info ?? {};
    tab.pdfVersion = info.PDFFormatVersion ?? '';
    tab.originalMeta = {
      title: info.Title ?? '',
      author: info.Author ?? '',
      subject: info.Subject ?? '',
      keywords: info.Keywords ?? '',
      creator: info.Creator ?? '',
      producer: info.Producer ?? '',
    };
  } catch {
    /* ignore */
  }

  try {
    const att = await pdf.getAttachments();
    tab.attachments = att ? [...att.values()].map((a: any) => ({ name: a.filename, description: a.description ?? '', content: a.content })) : [];
  } catch {
    tab.attachments = [];
  }

  try {
    const cfg = await pdf.getOptionalContentConfig();
    tab.ocConfig = cfg;
    const layers: Layer[] = [];
    for (const [id, g] of cfg as any) layers.push({ id, name: g.name ?? id, visible: g.visible });
    tab.layers = layers;
  } catch {
    tab.layers = [];
  }
}

export async function openDocument(name: string, bytes: Uint8Array, path?: string) {
  let password: string | undefined;
  let pdf: PDFDocumentProxy | null = null;
  let incorrect = false;
  for (;;) {
    try {
      pdf = await loadPdf(bytes, password);
      break;
    } catch (e) {
      if (e instanceof PasswordRequired) {
        const pw = await askPassword(name, incorrect || e.incorrect);
        if (pw == null) return null;
        password = pw;
        incorrect = true;
        continue;
      }
      throw e;
    }
  }
  let working = bytes;
  const tab = new DocTab(name, working, path);
  if (password != null) {
    const { decryptPdf } = await import('./core/pageops');
    try {
      working = await decryptPdf(bytes, password);
      tab.bytes = working;
      closePdf(pdf);
      pdf = await loadPdf(working);
      tab.security = { userPassword: password };
      toast('Unlocked. The document will stay protected with the same password when saved.', 'info');
    } catch (e) {
      console.warn('decrypt failed', e);
      toast('Opened read-only: this encryption could not be removed for editing.', 'err');
    }
  }
  tab.pdf = pdf;
  await hydrate(tab);
  setState((s) => ({ tabs: [...s.tabs, tab], active: tab.id, selection: [], mode: s.mode === 'convert' ? 'read' : s.mode }));
  addRecent(name, path);
  return tab;
}

export function addRecent(name: string, path?: string) {
  const recent = [{ name, path, time: Date.now() }, ...state.recent.filter((r) => (path ? r.path !== path : r.name !== name))].slice(0, 12);
  savePref('recent', recent);
  setState({ recent });
}

export function closeTab(id: string) {
  const tab = state.tabs.find((t) => t.id === id);
  if (tab?.dirty && !confirm(`"${tab.name}" has unsaved changes. Close anyway?`)) return;
  closePdf(tab?.pdf);
  const tabs = state.tabs.filter((t) => t.id !== id);
  setState({ tabs, active: state.active === id ? tabs[tabs.length - 1]?.id ?? null : state.active, selection: [] });
}

// ------------------------------------------------------------------ history

function snapshot(tab: DocTab, label: string): Snapshot {
  return {
    bytes: tab.bytes,
    objects: structuredClone(tab.objects),
    formValues: { ...tab.formValues },
    bookmarks: tab.bookmarks ? structuredClone(tab.bookmarks) : null,
    meta: tab.meta ? { ...tab.meta } : null,
    label,
  };
}

export function checkpoint(tab: DocTab, label: string) {
  tab.undo.push(snapshot(tab, label));
  if (tab.undo.length > 60) tab.undo.shift();
  tab.redo = [];
  tab.dirty = true;
}

async function restore(tab: DocTab, s: Snapshot) {
  const bytesChanged = s.bytes !== tab.bytes;
  tab.objects = s.objects;
  tab.formValues = s.formValues;
  tab.bookmarks = s.bookmarks;
  tab.meta = s.meta;
  if (bytesChanged) await reloadBytes(tab, s.bytes);
  tab.dirty = true;
  setState({ selection: [] });
}

export async function undo() {
  const tab = activeTab();
  const s = tab?.undo.pop();
  if (!tab || !s) return;
  tab.redo.push(snapshot(tab, s.label));
  await restore(tab, s);
  toast(`Undo: ${s.label}`);
}

export async function redo() {
  const tab = activeTab();
  const s = tab?.redo.pop();
  if (!tab || !s) return;
  tab.undo.push(snapshot(tab, s.label));
  await restore(tab, s);
  toast(`Redo: ${s.label}`);
}

// ------------------------------------------------------------------ objects

export function addObject(o: PdfObject, select = true) {
  const tab = activeTab();
  if (!tab) return;
  checkpoint(tab, `Add ${o.type}`);
  o.author ??= state.author;
  o.created ??= Date.now();
  tab.objects = [...tab.objects, o];
  setState(select ? { selection: [o.id] } : {});
}

export function updateObject(id: string, patch: Partial<PdfObject> | ((o: PdfObject) => PdfObject), record = true, label = 'Edit') {
  const tab = activeTab();
  if (!tab) return;
  if (record) checkpoint(tab, label);
  tab.objects = tab.objects.map((o) => (o.id === id ? (typeof patch === 'function' ? patch(o) : ({ ...o, ...patch } as PdfObject)) : o));
  notify();
}

export function deleteObjects(ids: string[]) {
  const tab = activeTab();
  if (!tab || !ids.length) return;
  checkpoint(tab, 'Delete');
  tab.objects = tab.objects.filter((o) => !ids.includes(o.id) || o.locked);
  setState({ selection: [] });
}

export function setFormValue(name: string, v: string | boolean) {
  const tab = activeTab();
  if (!tab) return;
  if (tab.formValues[name] === v) return;
  checkpoint(tab, 'Fill field');
  tab.formValues = { ...tab.formValues, [name]: v };
  notify();
}

// ------------------------------------------------------------------ byte level operations

export async function reloadBytes(tab: DocTab, bytes: Uint8Array) {
  const old = tab.pdf;
  tab.bytes = bytes;
  tab.pdf = await loadPdf(bytes);
  await hydrate(tab);
  tab.version++;
  if (tab.currentPage >= tab.pages.length) tab.currentPage = tab.pages.length - 1;
  setTimeout(() => closePdf(old), 2000);
  notify();
}

/** Apply a page level operation and remap overlay objects onto the new page order. */
export async function applyOp(tab: DocTab, label: string, result: OpResult) {
  checkpoint(tab, label);
  const oldPages = tab.pages;
  const order = result.order;
  const objects: PdfObject[] = [];
  const formValues = tab.formValues;
  for (const o of tab.objects) {
    const idx = order.indexOf(o.page);
    if (idx < 0) continue;
    let moved: PdfObject = { ...o, page: idx };
    const d = result.rotated?.[o.page];
    if (d) moved = rotateObject(moved, d, oldPages[o.page].width, oldPages[o.page].height);
    objects.push(moved);
  }
  if (tab.bookmarks) tab.bookmarks = tab.bookmarks.map((b) => ({ ...b, page: Math.max(0, order.indexOf(b.page)) }));
  tab.objects = objects;
  tab.formValues = formValues;
  await reloadBytes(tab, result.bytes);
  setState({ selection: [] });
}

export async function replaceBytes(tab: DocTab, label: string, bytes: Uint8Array) {
  checkpoint(tab, label);
  await reloadBytes(tab, bytes);
}

export function setMode(mode: Mode) {
  const defaults: Record<Mode, Tool> = {
    read: 'select',
    annotate: 'select',
    edit: 'editText',
    forms: 'select',
    sign: 'select',
    organize: 'select',
    protect: 'select',
    convert: 'select',
  };
  setState({ mode, tool: defaults[mode], selection: [], editingId: null });
}

export function setTool(tool: Tool) {
  setState({ tool, selection: tool === 'select' ? state.selection : [], editingId: null });
}

export function setProps(p: Partial<ToolProps>) {
  setState((s) => ({ props: { ...s.props, ...p } }));
}

export function setTextProps(p: Partial<TextStyle>) {
  setState((s) => ({ props: { ...s.props, text: { ...s.props.text, ...p } } }));
}

export function openDialog(id: string, data?: any) {
  setState({ dialog: { id, data } });
}
export function closeDialog() {
  setState({ dialog: null });
}
