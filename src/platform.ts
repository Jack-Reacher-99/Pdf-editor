// Platform abstraction: Electron (Windows/macOS/Linux), Capacitor (Android/iOS) and plain web.
import { Capacitor } from '@capacitor/core';

export interface OpenedFile {
  name: string;
  bytes: Uint8Array;
  path?: string;
}

interface ElectronBridge {
  platform: string;
  openFiles(opts: { filters?: { name: string; extensions: string[] }[]; multi?: boolean }): Promise<{ name: string; path: string; data: ArrayBuffer }[]>;
  saveFile(opts: { defaultPath: string; data: ArrayBuffer; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>;
  writeFile(path: string, data: ArrayBuffer): Promise<boolean>;
  readFile(path: string): Promise<ArrayBuffer>;
  onOpenFile(cb: (f: { name: string; path: string; data: ArrayBuffer }) => void): void;
  onMenu(cb: (cmd: string) => void): void;
  setTitle(t: string): void;
  printPdf(data: ArrayBuffer): Promise<void>;
  revealInFolder(path: string): void;
  setDirty(d: boolean): void;
}

declare global {
  interface Window {
    vellora?: ElectronBridge;
  }
}

export const isElectron = () => !!window.vellora;
export const isNative = () => Capacitor.isNativePlatform();
export const platformName = () =>
  isElectron() ? `desktop-${window.vellora!.platform}` : isNative() ? Capacitor.getPlatform() : 'web';
export const isMac = () => (isElectron() ? window.vellora!.platform === 'darwin' : /Mac|iPhone|iPad/.test(navigator.userAgent));
export const isTouch = () => matchMedia('(pointer: coarse)').matches;

const extFilter = (accept: string) => {
  const exts = accept.split(',').map((s) => s.trim().replace(/^\./, '')).filter(Boolean);
  return [{ name: 'Supported files', extensions: exts }];
};

export async function pickFiles(accept = '.pdf', multi = false): Promise<OpenedFile[]> {
  if (isElectron()) {
    const files = await window.vellora!.openFiles({ filters: extFilter(accept), multi });
    return files.map((f) => ({ name: f.name, path: f.path, bytes: new Uint8Array(f.data) }));
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multi;
    input.style.display = 'none';
    document.body.appendChild(input);
    input.onchange = async () => {
      const list = Array.from(input.files ?? []);
      const out = await Promise.all(list.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
      input.remove();
      resolve(out);
    };
    // resolves empty if the dialog is cancelled
    window.addEventListener('focus', () => setTimeout(() => (input.files?.length ? null : (input.remove(), resolve([]))), 800), { once: true });
    input.click();
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1]);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });
}

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  md: 'text/markdown',
  html: 'text/html',
  csv: 'text/csv',
  json: 'application/json',
};

/** Save bytes: native save dialog on desktop, share sheet / Documents on mobile, download on web. */
export async function saveBytes(name: string, data: Uint8Array | Blob, opts: { path?: string; saveAs?: boolean } = {}): Promise<string | null> {
  const ext = name.split('.').pop()!.toLowerCase();
  const blob = data instanceof Blob ? data : new Blob([data.slice()], { type: MIME[ext] ?? 'application/octet-stream' });
  if (isElectron()) {
    const buf = await blob.arrayBuffer();
    if (opts.path && !opts.saveAs) {
      await window.vellora!.writeFile(opts.path, buf);
      return opts.path;
    }
    return window.vellora!.saveFile({ defaultPath: opts.path ?? name, data: buf, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  }
  if (isNative()) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const { Share } = await import('@capacitor/share');
    const b64 = await blobToBase64(blob);
    const res = await Filesystem.writeFile({ path: `Vellora/${name}`, data: b64, directory: Directory.Documents, recursive: true });
    try {
      await Share.share({ title: name, url: res.uri, dialogTitle: `Share ${name}` });
    } catch {
      /* user dismissed share sheet – file is still saved in Documents */
    }
    return res.uri;
  }
  // Web: File System Access API when available, otherwise a download.
  const w = window as any;
  if (w.showSaveFilePicker && opts.saveAs !== false) {
    try {
      const handle = await w.showSaveFilePicker({ suggestedName: name, types: [{ description: ext.toUpperCase(), accept: { [blob.type || 'application/octet-stream']: ['.' + ext] } }] });
      const ws = await handle.createWritable();
      await ws.write(blob);
      await ws.close();
      return handle.name;
    } catch (e: any) {
      if (e?.name === 'AbortError') return null;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return name;
}

export async function printPdf(bytes: Uint8Array, renderPages: () => Promise<string[]>) {
  if (isElectron()) {
    await window.vellora!.printPdf(bytes.slice().buffer as ArrayBuffer);
    return;
  }
  const images = await renderPages();
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(iframe);
  const d = iframe.contentDocument!;
  d.open();
  d.write(`<!DOCTYPE html><html><head><style>@page{margin:0}body{margin:0}img{width:100%;display:block;page-break-after:always}</style></head><body>${images.map((s) => `<img src="${s}">`).join('')}</body></html>`);
  d.close();
  await new Promise((r) => setTimeout(r, 400));
  iframe.contentWindow!.focus();
  iframe.contentWindow!.print();
  setTimeout(() => iframe.remove(), 60000);
}
