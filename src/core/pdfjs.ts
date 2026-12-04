import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjs };
export type { PDFDocumentProxy, PDFPageProxy };

const assetBase = new URL('./pdfjs/', document.baseURI).href;

export class PasswordRequired extends Error {
  constructor(public incorrect: boolean) {
    super(incorrect ? 'Incorrect password' : 'Password required');
  }
}

export async function loadPdf(bytes: Uint8Array, password?: string): Promise<PDFDocumentProxy> {
  const task = pdfjs.getDocument({
    // pdf.js transfers the buffer to the worker, so always hand it a copy
    data: bytes.slice(),
    password,
    cMapUrl: assetBase + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assetBase + 'standard_fonts/',
    wasmUrl: assetBase + 'wasm/',
    iccUrl: assetBase + 'iccs/',
    fontExtraProperties: true,
    isEvalSupported: false,
    enableXfa: false,
  } as Parameters<typeof pdfjs.getDocument>[0]);
  try {
    return await task.promise;
  } catch (e: unknown) {
    const err = e as { name?: string; code?: number };
    if (err?.name === 'PasswordException') {
      throw new PasswordRequired(err.code === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    }
    throw e;
  }
}

/** Render a page into a new canvas at the given scale. */
export async function renderPageToCanvas(
  page: PDFPageProxy,
  scale: number,
  opts: { background?: string; intent?: 'display' | 'print'; annotations?: boolean } = {},
): Promise<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = opts.background ?? '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
    intent: opts.intent ?? 'display',
    annotationMode: opts.annotations === false ? pdfjs.AnnotationMode.DISABLE : pdfjs.AnnotationMode.ENABLE,
  } as Parameters<PDFPageProxy['render']>[0]).promise;
  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type = 'image/png', quality = 0.92): Promise<Blob> {
  return new Promise((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error('Canvas export failed'))), type, quality),
  );
}

export async function canvasToBytes(canvas: HTMLCanvasElement, type = 'image/png', quality = 0.92) {
  return new Uint8Array(await (await canvasToBlob(canvas, type, quality)).arrayBuffer());
}

/** Release a document and its worker resources (API differs between pdf.js versions). */
export function closePdf(pdf: PDFDocumentProxy | null | undefined) {
  if (!pdf) return;
  const p = pdf as any;
  try {
    if (typeof p.destroy === 'function') p.destroy();
    else p.loadingTask?.destroy?.();
  } catch {
    /* already closed */
  }
}
