import {
  activeTab,
  addObject,
  applyOp,
  busy,
  checkpoint,
  closeTab,
  deleteObjects,
  getState,
  notify,
  openDialog,
  openDocument,
  redo,
  reloadBytes,
  replaceBytes,
  setMode,
  setState,
  setTool,
  toast,
  undo,
  type DocTab,
} from './store';
import { pickFiles, printPdf, saveBytes, isElectron } from './platform';
import { buildPdf } from './core/export';
import * as ops from './core/pageops';
import { fileToPdf, IMPORTABLE } from './core/convert';
import { closePdf, renderPageToCanvas } from './core/pdfjs';
import { translateObject, uid } from './core/geom';
import type { Mode, PdfObject, Tool } from './types';

export const baseName = (n: string) => n.replace(/\.[^.]+$/, '');

export async function openFiles() {
  const files = await pickFiles(IMPORTABLE, true);
  for (const f of files) await openAny(f.name, f.bytes, f.path);
}

export async function openAny(name: string, bytes: Uint8Array, path?: string) {
  const isPdf = /\.pdf$/i.test(name) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
  if (isPdf) {
    await busy(`Opening ${name}`, () => openDocument(name, bytes, path));
    return;
  }
  await busy(`Converting ${name} to PDF`, async () => {
    const pdf = await fileToPdf(name, bytes);
    const tab = await openDocument(baseName(name) + '.pdf', pdf);
    if (tab) tab.dirty = true;
    toast(`Created PDF from ${name}`, 'ok');
  });
}

export async function newBlank(size: keyof typeof ops.PAPER = 'A4', pages = 1) {
  const bytes = await ops.blankPdf(ops.PAPER[size], pages);
  const tab = await openDocument('Untitled.pdf', bytes);
  if (tab) tab.dirty = true;
}

export async function produceBytes(tab: DocTab, extra: { flattenForms?: boolean; noSecurity?: boolean } = {}) {
  let out = await buildPdf(tab.bytes, tab.objects.filter((o) => o.type !== 'redact'), tab.formValues, tab.bookmarks, tab.meta, { flattenForms: extra.flattenForms });
  if (tab.security && !extra.noSecurity) {
    out = await ops.protectPdf(out, {
      userPassword: tab.security.userPassword,
      ownerPassword: tab.security.ownerPassword,
      algorithm: 'AES-256',
      printing: 'highResolution',
      modifying: true,
      copying: true,
      annotating: true,
      fillingForms: true,
      contentAccessibility: true,
      documentAssembly: true,
    });
  }
  return out;
}

export async function save(saveAs = false) {
  const tab = activeTab();
  if (!tab) return;
  if (tab.objects.some((o) => o.type === 'redact')) toast('Redaction marks are not applied yet – use “Apply redactions” to permanently remove content.', 'info');
  await busy('Saving', async () => {
    const out = await produceBytes(tab);
    const where = await saveBytes(tab.name, out, { path: tab.path, saveAs: saveAs || !tab.path });
    if (where) {
      if (isElectron() && /[\\/]/.test(where)) {
        tab.path = where;
        tab.name = where.split(/[\\/]/).pop()!;
      }
      tab.dirty = false;
      tab.savedAt = Date.now();
      toast(`Saved ${tab.name}`, 'ok');
      notify();
    }
  });
}

/** Burn all overlay objects into the page content so they become part of the PDF. */
export async function flattenObjects() {
  const tab = activeTab();
  if (!tab || !tab.objects.length) return toast('Nothing to flatten');
  await busy('Flattening', async () => {
    const out = await buildPdf(tab.bytes, tab.objects.filter((o) => o.type !== 'redact'), tab.formValues, tab.bookmarks, tab.meta);
    checkpoint(tab, 'Flatten');
    tab.objects = tab.objects.filter((o) => o.type === 'redact');
    tab.formValues = {};
    await reloadBytes(tab, out);
    toast('Annotations and edits merged into the document', 'ok');
  });
}

export async function print() {
  const tab = activeTab();
  if (!tab) return;
  await busy('Preparing print', async (progress) => {
    const out = await buildPdf(tab.bytes, tab.objects.filter((o) => o.type !== 'redact'), tab.formValues, tab.bookmarks, tab.meta);
    await printPdf(out, async () => {
      const { loadPdf } = await import('./core/pdfjs');
      const pdf = await loadPdf(out);
      const imgs: string[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        imgs.push((await renderPageToCanvas(await pdf.getPage(i), 2, { intent: 'print' })).toDataURL('image/jpeg', 0.92));
        progress(i / pdf.numPages);
      }
      closePdf(pdf);
      return imgs;
    });
  });
}

// ------------------------------------------------------------------ navigation & view

export function goToPage(i: number) {
  const tab = activeTab();
  if (!tab) return;
  const p = Math.max(0, Math.min(tab.pages.length - 1, i));
  tab.currentPage = p;
  window.dispatchEvent(new CustomEvent('vellora:goto', { detail: { page: p } }));
  notify();
}

export function zoomBy(f: number) {
  const tab = activeTab();
  if (!tab) return;
  tab.zoom = Math.max(0.1, Math.min(8, +(tab.zoom * f).toFixed(3)));
  tab.fitMode = 'custom';
  notify();
}
export function setZoom(z: number | 'width' | 'page') {
  const tab = activeTab();
  if (!tab) return;
  if (typeof z === 'number') {
    tab.zoom = z;
    tab.fitMode = 'custom';
  } else tab.fitMode = z;
  notify();
}

// ------------------------------------------------------------------ page operations

const selPages = (tab: DocTab) => {
  const s = getState().pageSel.filter((i) => i < tab.pages.length);
  return s.length ? s : [tab.currentPage];
};

export async function rotateSelected(delta: number, all = false) {
  const tab = activeTab();
  if (!tab) return;
  const idx = all ? tab.pages.map((_, i) => i) : selPages(tab);
  await busy('Rotating', async () => applyOp(tab, 'Rotate pages', await ops.rotatePages(tab.bytes, idx, delta)));
}

export async function deleteSelectedPages() {
  const tab = activeTab();
  if (!tab) return;
  const idx = selPages(tab);
  if (!confirm(`Delete ${idx.length} page(s)?`)) return;
  await busy('Deleting pages', async () => applyOp(tab, 'Delete pages', await ops.deletePages(tab.bytes, idx)));
  setState({ pageSel: [] });
}

export async function duplicateSelectedPages() {
  const tab = activeTab();
  if (!tab) return;
  const sel = new Set(selPages(tab));
  const order: number[] = [];
  tab.pages.forEach((_, i) => {
    order.push(i);
    if (sel.has(i)) order.push(i);
  });
  await busy('Duplicating', async () => applyOp(tab, 'Duplicate pages', await ops.reorderPages(tab.bytes, order)));
}

export async function movePages(from: number[], to: number) {
  const tab = activeTab();
  if (!tab) return;
  const rest = tab.pages.map((_, i) => i).filter((i) => !from.includes(i));
  const before = from.filter((i) => i < to).length;
  const at = Math.max(0, Math.min(rest.length, to - before));
  const order = [...rest.slice(0, at), ...[...from].sort((a, b) => a - b), ...rest.slice(at)];
  if (order.every((v, i) => v === i)) return;
  await busy('Reordering', async () => applyOp(tab, 'Move pages', await ops.reorderPages(tab.bytes, order)));
  setState({ pageSel: order.map((v, i) => (from.includes(v) ? i : -1)).filter((i) => i >= 0) });
}

export async function reversePages() {
  const tab = activeTab();
  if (!tab) return;
  const order = tab.pages.map((_, i) => tab.pages.length - 1 - i);
  await busy('Reversing', async () => applyOp(tab, 'Reverse pages', await ops.reorderPages(tab.bytes, order)));
}

export async function insertBlankPage(after = true) {
  const tab = activeTab();
  if (!tab) return;
  const at = after ? Math.max(...selPages(tab)) + 1 : Math.min(...selPages(tab));
  await busy('Inserting', async () => applyOp(tab, 'Insert blank page', await ops.insertBlank(tab.bytes, at)));
}

export async function insertFromFile() {
  const tab = activeTab();
  if (!tab) return;
  const files = await pickFiles(IMPORTABLE, true);
  if (!files.length) return;
  let at = Math.max(...selPages(tab)) + 1;
  await busy('Inserting pages', async () => {
    for (const f of files) {
      const pdf = await fileToPdf(f.name, f.bytes);
      const r = await ops.insertFromPdf(tab.bytes, at, pdf);
      await applyOp(tab, 'Insert pages', r);
      at += r.order.filter((x) => x === null).length;
    }
  });
}

export async function extractSelected(asNewTab = false) {
  const tab = activeTab();
  if (!tab) return;
  const idx = selPages(tab).sort((a, b) => a - b);
  await busy('Extracting', async () => {
    const source = await produceBytes(tab, { noSecurity: true });
    const out = await ops.extractPages(source, idx);
    const name = `${baseName(tab.name)}-pages-${idx.map((i) => i + 1).join('_').slice(0, 40)}.pdf`;
    if (asNewTab) await openDocument(name, out);
    else await saveBytes(name, out);
  });
}

export async function mergeWithFiles() {
  const tab = activeTab();
  const files = await pickFiles(IMPORTABLE, true);
  if (!files.length) return;
  await busy('Merging', async () => {
    const parts: Uint8Array[] = tab ? [await produceBytes(tab, { noSecurity: true })] : [];
    for (const f of files) parts.push(await fileToPdf(f.name, f.bytes));
    const out = await ops.mergePdfs(parts);
    if (tab) {
      checkpoint(tab, 'Merge');
      tab.objects = [];
      tab.formValues = {};
      await reloadBytes(tab, out);
    } else await openDocument('Merged.pdf', out);
    toast(`Merged ${parts.length} documents`, 'ok');
  });
}

export async function applyRedactions() {
  const tab = activeTab();
  if (!tab) return;
  const reds = tab.objects.filter((o) => o.type === 'redact');
  if (!reds.length) return toast('Mark areas with the Redact tool first');
  if (!confirm(`Permanently remove the content under ${reds.length} redaction mark(s)? Affected pages are re-rendered as images; this cannot be undone after saving.`)) return;
  await busy('Applying redactions', async () => {
    const r = await ops.applyRedactions(tab.bytes, tab.objects, 220, tab.pdf);
    checkpoint(tab, 'Apply redactions');
    tab.objects = tab.objects.filter((o) => o.type !== 'redact');
    await reloadBytes(tab, r.bytes);
    toast('Redactions applied', 'ok');
  });
}

// ------------------------------------------------------------------ clipboard

export function copySelection(cut = false) {
  const tab = activeTab();
  if (!tab) return;
  const objs = tab.objects.filter((o) => getState().selection.includes(o.id));
  if (!objs.length) return;
  setState({ clipboard: structuredClone(objs) });
  if (cut) deleteObjects(objs.map((o) => o.id));
  toast(`${cut ? 'Cut' : 'Copied'} ${objs.length} item(s)`);
}

export function paste() {
  const tab = activeTab();
  const clip = getState().clipboard;
  if (!tab || !clip.length) return;
  checkpoint(tab, 'Paste');
  const fresh = clip.map((o) => ({ ...translateObject(o, 12, 12), id: uid(), page: tab.currentPage }) as PdfObject);
  tab.objects = [...tab.objects, ...fresh];
  setState({ selection: fresh.map((o) => o.id), clipboard: fresh });
}

export function duplicateSelection() {
  copySelection();
  paste();
}

export function selectAllOnPage() {
  const tab = activeTab();
  if (!tab) return;
  setState({ selection: tab.objects.filter((o) => o.page === tab.currentPage && !o.locked).map((o) => o.id) });
}

// ------------------------------------------------------------------ command registry (command palette)

export interface Command {
  id: string;
  label: string;
  group: string;
  keys?: string;
  run: () => unknown;
  needsDoc?: boolean;
}

const modeCmd = (m: Mode, label: string, keys?: string): Command => ({ id: 'mode.' + m, label: `Switch to ${label} studio`, group: 'Studios', keys, run: () => setMode(m), needsDoc: m !== 'convert' });
const toolCmd = (m: Mode, t: Tool, label: string, keys?: string): Command => ({
  id: 'tool.' + t,
  label,
  group: 'Tools',
  keys,
  run: () => {
    setMode(m);
    setTool(t);
  },
  needsDoc: true,
});

export const commands: Command[] = [
  { id: 'file.open', label: 'Open file…', group: 'File', keys: 'Mod+O', run: openFiles },
  { id: 'file.new', label: 'New blank PDF', group: 'File', keys: 'Mod+N', run: () => newBlank() },
  { id: 'file.create', label: 'Create PDF from files (images, Word, Excel, HTML, text…)', group: 'File', run: () => openDialog('create') },
  { id: 'file.save', label: 'Save', group: 'File', keys: 'Mod+S', run: () => save(false), needsDoc: true },
  { id: 'file.saveas', label: 'Save as…', group: 'File', keys: 'Mod+Shift+S', run: () => save(true), needsDoc: true },
  { id: 'file.export', label: 'Export / convert PDF to…', group: 'File', keys: 'Mod+E', run: () => openDialog('export'), needsDoc: true },
  { id: 'file.print', label: 'Print…', group: 'File', keys: 'Mod+P', run: print, needsDoc: true },
  { id: 'file.close', label: 'Close document', group: 'File', keys: 'Mod+W', run: () => getState().active && closeTab(getState().active!), needsDoc: true },
  { id: 'file.props', label: 'Document properties & metadata', group: 'File', keys: 'Mod+D', run: () => openDialog('properties'), needsDoc: true },
  { id: 'edit.undo', label: 'Undo', group: 'Edit', keys: 'Mod+Z', run: undo, needsDoc: true },
  { id: 'edit.redo', label: 'Redo', group: 'Edit', keys: 'Mod+Shift+Z', run: redo, needsDoc: true },
  { id: 'edit.copy', label: 'Copy selection', group: 'Edit', keys: 'Mod+C', run: () => copySelection(), needsDoc: true },
  { id: 'edit.cut', label: 'Cut selection', group: 'Edit', keys: 'Mod+X', run: () => copySelection(true), needsDoc: true },
  { id: 'edit.paste', label: 'Paste', group: 'Edit', keys: 'Mod+V', run: paste, needsDoc: true },
  { id: 'edit.dup', label: 'Duplicate selection', group: 'Edit', keys: 'Mod+J', run: duplicateSelection, needsDoc: true },
  { id: 'edit.selectall', label: 'Select all objects on page', group: 'Edit', keys: 'Mod+A', run: selectAllOnPage, needsDoc: true },
  { id: 'edit.delete', label: 'Delete selection', group: 'Edit', keys: 'Delete', run: () => deleteObjects(getState().selection), needsDoc: true },
  { id: 'edit.flatten', label: 'Flatten annotations & edits into page content', group: 'Edit', run: flattenObjects, needsDoc: true },
  { id: 'edit.find', label: 'Find text…', group: 'Edit', keys: 'Mod+F', run: () => setState({ panel: 'search' }), needsDoc: true },
  modeCmd('read', 'Read', '1'),
  modeCmd('annotate', 'Comment & Markup', '2'),
  modeCmd('edit', 'Edit Content', '3'),
  modeCmd('forms', 'Forms', '4'),
  modeCmd('sign', 'Fill & Sign', '5'),
  modeCmd('organize', 'Organize Pages', '6'),
  modeCmd('protect', 'Protect & Redact', '7'),
  modeCmd('convert', 'Convert', '8'),
  toolCmd('annotate', 'highlight', 'Highlight text', 'H'),
  toolCmd('annotate', 'underline', 'Underline text', 'U'),
  toolCmd('annotate', 'strikeout', 'Strikethrough text', 'K'),
  toolCmd('annotate', 'squiggly', 'Squiggly underline'),
  toolCmd('annotate', 'ink', 'Freehand pen', 'P'),
  toolCmd('annotate', 'marker', 'Highlighter marker', 'M'),
  toolCmd('annotate', 'eraser', 'Eraser', 'E'),
  toolCmd('annotate', 'rect', 'Rectangle', 'R'),
  toolCmd('annotate', 'ellipse', 'Ellipse', 'O'),
  toolCmd('annotate', 'line', 'Line', 'L'),
  toolCmd('annotate', 'arrow', 'Arrow', 'A'),
  toolCmd('annotate', 'polygon', 'Polygon / polyline'),
  toolCmd('annotate', 'cloud', 'Cloud (revision)'),
  toolCmd('annotate', 'text', 'Text box', 'T'),
  toolCmd('annotate', 'callout', 'Callout'),
  toolCmd('annotate', 'note', 'Sticky note', 'N'),
  toolCmd('annotate', 'stamp', 'Stamp', 'S'),
  toolCmd('annotate', 'measure', 'Measure distance'),
  toolCmd('annotate', 'area', 'Measure area'),
  toolCmd('edit', 'editText', 'Edit existing text'),
  toolCmd('edit', 'addText', 'Add new text'),
  toolCmd('edit', 'image', 'Add image'),
  toolCmd('edit', 'link', 'Add link'),
  toolCmd('edit', 'whiteout', 'Whiteout / erase content'),
  toolCmd('edit', 'crop', 'Crop pages'),
  toolCmd('protect', 'redact', 'Mark for redaction'),
  toolCmd('sign', 'signature', 'Place signature'),
  toolCmd('forms', 'field-text', 'Add text field'),
  toolCmd('forms', 'field-check', 'Add checkbox'),
  toolCmd('forms', 'field-radio', 'Add radio button'),
  toolCmd('forms', 'field-dropdown', 'Add dropdown'),
  toolCmd('forms', 'field-signature', 'Add signature field'),
  { id: 'view.zoomin', label: 'Zoom in', group: 'View', keys: 'Mod+=', run: () => zoomBy(1.2), needsDoc: true },
  { id: 'view.zoomout', label: 'Zoom out', group: 'View', keys: 'Mod+-', run: () => zoomBy(1 / 1.2), needsDoc: true },
  { id: 'view.actual', label: 'Actual size (100%)', group: 'View', keys: 'Mod+0', run: () => setZoom(1), needsDoc: true },
  { id: 'view.fitw', label: 'Fit width', group: 'View', keys: 'Mod+1', run: () => setZoom('width'), needsDoc: true },
  { id: 'view.fitp', label: 'Fit page', group: 'View', keys: 'Mod+2', run: () => setZoom('page'), needsDoc: true },
  { id: 'view.cont', label: 'Continuous scroll', group: 'View', run: () => setState({ viewMode: 'continuous' }) },
  { id: 'view.single', label: 'Single page', group: 'View', run: () => setState({ viewMode: 'single' }) },
  { id: 'view.two', label: 'Two-page spread', group: 'View', run: () => setState({ viewMode: 'two' }) },
  { id: 'view.book', label: 'Book spread (cover alone)', group: 'View', run: () => setState({ viewMode: 'book' }) },
  { id: 'view.present', label: 'Presentation mode', group: 'View', keys: 'F5', run: () => setState({ presentation: true }), needsDoc: true },
  { id: 'view.night', label: 'Reading filter: Night', group: 'View', run: () => setState({ readingFilter: 'night' }) },
  { id: 'view.sepia', label: 'Reading filter: Sepia', group: 'View', run: () => setState({ readingFilter: 'sepia' }) },
  { id: 'view.gray', label: 'Reading filter: Grayscale', group: 'View', run: () => setState({ readingFilter: 'gray' }) },
  { id: 'view.nofilter', label: 'Reading filter: Off', group: 'View', run: () => setState({ readingFilter: 'none' }) },
  { id: 'view.read', label: 'Read aloud current page', group: 'View', run: () => openDialog('readaloud'), needsDoc: true },
  { id: 'view.sidebar', label: 'Toggle navigator panel', group: 'View', keys: 'F4', run: () => setState((s) => ({ panel: s.panel ? null : 'pages' })) },
  { id: 'view.inspector', label: 'Toggle inspector', group: 'View', keys: 'F6', run: () => setState((s) => ({ inspector: !s.inspector })) },
  { id: 'theme.ink', label: 'Theme: Ink (dark)', group: 'Appearance', run: () => setState({ theme: 'ink' }) },
  { id: 'theme.paper', label: 'Theme: Paper (light)', group: 'Appearance', run: () => setState({ theme: 'paper' }) },
  { id: 'theme.aurora', label: 'Theme: Aurora', group: 'Appearance', run: () => setState({ theme: 'aurora' }) },
  { id: 'theme.contrast', label: 'Theme: High contrast', group: 'Appearance', run: () => setState({ theme: 'contrast' }) },
  { id: 'nav.first', label: 'First page', group: 'Navigate', keys: 'Home', run: () => goToPage(0), needsDoc: true },
  { id: 'nav.last', label: 'Last page', group: 'Navigate', keys: 'End', run: () => goToPage(1e9), needsDoc: true },
  { id: 'nav.goto', label: 'Go to page…', group: 'Navigate', keys: 'Mod+G', run: () => openDialog('goto'), needsDoc: true },
  { id: 'page.rotr', label: 'Rotate pages clockwise', group: 'Pages', keys: 'Mod+]', run: () => rotateSelected(90), needsDoc: true },
  { id: 'page.rotl', label: 'Rotate pages counter-clockwise', group: 'Pages', keys: 'Mod+[', run: () => rotateSelected(-90), needsDoc: true },
  { id: 'page.del', label: 'Delete pages', group: 'Pages', run: deleteSelectedPages, needsDoc: true },
  { id: 'page.dup', label: 'Duplicate pages', group: 'Pages', run: duplicateSelectedPages, needsDoc: true },
  { id: 'page.blank', label: 'Insert blank page', group: 'Pages', run: () => insertBlankPage(), needsDoc: true },
  { id: 'page.insert', label: 'Insert pages from file…', group: 'Pages', run: insertFromFile, needsDoc: true },
  { id: 'page.extract', label: 'Extract pages…', group: 'Pages', run: () => extractSelected(), needsDoc: true },
  { id: 'page.split', label: 'Split document…', group: 'Pages', run: () => openDialog('split'), needsDoc: true },
  { id: 'page.merge', label: 'Merge / combine files…', group: 'Pages', run: mergeWithFiles },
  { id: 'page.reverse', label: 'Reverse page order', group: 'Pages', run: reversePages, needsDoc: true },
  { id: 'page.resize', label: 'Resize pages / change paper size…', group: 'Pages', run: () => openDialog('resize'), needsDoc: true },
  { id: 'page.crop', label: 'Crop pages…', group: 'Pages', run: () => openDialog('crop'), needsDoc: true },
  { id: 'page.number', label: 'Add page numbers, header & footer…', group: 'Pages', run: () => openDialog('headerfooter'), needsDoc: true },
  { id: 'page.bates', label: 'Bates numbering…', group: 'Pages', run: () => openDialog('bates'), needsDoc: true },
  { id: 'page.watermark', label: 'Add watermark…', group: 'Pages', run: () => openDialog('watermark'), needsDoc: true },
  { id: 'page.background', label: 'Page background colour…', group: 'Pages', run: () => openDialog('background'), needsDoc: true },
  { id: 'tool.ocr', label: 'Recognise text (OCR)…', group: 'Tools', run: () => openDialog('ocr'), needsDoc: true },
  { id: 'tool.compress', label: 'Compress / optimise PDF…', group: 'Tools', run: () => openDialog('compress'), needsDoc: true },
  { id: 'tool.compare', label: 'Compare with another PDF…', group: 'Tools', run: () => openDialog('compare'), needsDoc: true },
  { id: 'tool.protect', label: 'Encrypt with password…', group: 'Protect', run: () => openDialog('protect'), needsDoc: true },
  { id: 'tool.unprotect', label: 'Remove security', group: 'Protect', run: removeSecurity, needsDoc: true },
  { id: 'tool.redactapply', label: 'Apply redactions', group: 'Protect', run: applyRedactions, needsDoc: true },
  { id: 'tool.redactsearch', label: 'Find & redact text…', group: 'Protect', run: () => openDialog('redactsearch'), needsDoc: true },
  { id: 'tool.sanitize', label: 'Sanitize (remove metadata, hidden data)', group: 'Protect', run: sanitize, needsDoc: true },
  { id: 'tool.flattenforms', label: 'Flatten form fields', group: 'Forms', run: flattenFormFields, needsDoc: true },
  { id: 'tool.clearform', label: 'Reset / clear form', group: 'Forms', run: clearForm, needsDoc: true },
  { id: 'tool.exportform', label: 'Export form data (JSON)', group: 'Forms', run: exportFormData, needsDoc: true },
  { id: 'tool.importform', label: 'Import form data (JSON)', group: 'Forms', run: importFormData, needsDoc: true },
  { id: 'sign.manage', label: 'Manage signatures & initials…', group: 'Sign', run: () => openDialog('signature'), needsDoc: false },
  { id: 'app.settings', label: 'Preferences…', group: 'App', keys: 'Mod+,', run: () => openDialog('settings') },
  { id: 'app.shortcuts', label: 'Keyboard shortcuts', group: 'App', keys: '?', run: () => openDialog('shortcuts') },
  { id: 'app.about', label: 'About Vellora', group: 'App', run: () => openDialog('about') },
];

export async function removeSecurity() {
  const tab = activeTab();
  if (!tab) return;
  if (!tab.security) return toast('This document has no password security');
  tab.security = null;
  tab.dirty = true;
  notify();
  toast('Security will be removed when you save', 'ok');
}

export async function sanitize() {
  const tab = activeTab();
  if (!tab) return;
  await busy('Sanitizing', async () => {
    const out = await ops.compressPdf(await produceBytes(tab, { noSecurity: true }), { level: 'lossless', imageQuality: 1, maxImageDim: 1e5, dpi: 150, stripMetadata: true });
    checkpoint(tab, 'Sanitize');
    tab.objects = [];
    tab.formValues = {};
    tab.meta = { title: '', author: '', subject: '', keywords: '', creator: '', producer: '' };
    await reloadBytes(tab, out);
    toast('Metadata and hidden information removed', 'ok');
  });
}

export async function flattenFormFields() {
  const tab = activeTab();
  if (!tab) return;
  await busy('Flattening form', async () => {
    const out = await buildPdf(tab.bytes, [], tab.formValues, null, null, { flattenForms: true });
    checkpoint(tab, 'Flatten form');
    tab.formValues = {};
    await reloadBytes(tab, out);
    toast('Form fields flattened', 'ok');
  });
}

export function clearForm() {
  const tab = activeTab();
  if (!tab) return;
  checkpoint(tab, 'Clear form');
  const fv: Record<string, string | boolean> = {};
  for (const w of tab.widgets) fv[w.name] = w.kind === 'check' ? false : '';
  tab.formValues = fv;
  notify();
}

export async function exportFormData() {
  const tab = activeTab();
  if (!tab) return;
  await saveBytes(`${baseName(tab.name)}-data.json`, new TextEncoder().encode(JSON.stringify(tab.formValues, null, 2)));
}

export async function importFormData() {
  const tab = activeTab();
  if (!tab) return;
  const [f] = await pickFiles('.json');
  if (!f) return;
  try {
    const data = JSON.parse(new TextDecoder().decode(f.bytes));
    checkpoint(tab, 'Import form data');
    tab.formValues = { ...tab.formValues, ...data };
    notify();
    toast('Form data imported', 'ok');
  } catch {
    toast('Invalid JSON file', 'err');
  }
}

export async function bakeOp(label: string, fn: (bytes: Uint8Array) => Promise<Uint8Array>) {
  const tab = activeTab();
  if (!tab) return;
  await busy(label, async () => {
    const out = await fn(tab.bytes);
    await replaceBytes(tab, label, out);
    toast(`${label} – done`, 'ok');
  });
}

export function placeImageObject(src: string, w: number, h: number, type: 'image' | 'signature' = 'image') {
  const tab = activeTab();
  if (!tab) return;
  const pg = tab.pages[tab.currentPage];
  const maxW = pg.width * (type === 'signature' ? 0.3 : 0.5);
  const s = Math.min(1, maxW / w);
  addObject({ id: uid(), type, page: tab.currentPage, rect: { x: (pg.width - w * s) / 2, y: (pg.height - h * s) / 2, w: w * s, h: h * s }, src, opacity: 1 });
  setTool('select');
}
