export interface SavedSig {
  id: string;
  kind: 'signature' | 'initials';
  src: string; // transparent PNG data URL
  w: number;
  h: number;
  created: number;
}

const KEY = 'vellora.signatures';

export function loadSignatures(): SavedSig[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '[]');
  } catch {
    return [];
  }
}

export function saveSignatures(list: SavedSig[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    /* quota */
  }
}

/** Crop a canvas to its non-transparent content and return a PNG. */
export function trimCanvas(c: HTMLCanvasElement, pad = 6): { src: string; w: number; h: number } | null {
  const ctx = c.getContext('2d')!;
  const { width, height } = c;
  const d = ctx.getImageData(0, 0, width, height).data;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (d[(y * width + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad);
  y1 = Math.min(height - 1, y1 + pad);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext('2d')!.drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return { src: out.toDataURL('image/png'), w: out.width, h: out.height };
}

/** Turn a photo/scan of a signature into a transparent ink image. */
export async function imageToSignature(blob: Blob, ink?: string): Promise<{ src: string; w: number; h: number } | null> {
  const bmp = await createImageBitmap(blob);
  const s = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s);
  c.height = Math.round(bmp.height * s);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  // estimate paper brightness
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
  const paper = sum / (d.length / 4);
  const thr = paper * 0.78;
  const inkRgb = ink ? [parseInt(ink.slice(1, 3), 16), parseInt(ink.slice(3, 5), 16), parseInt(ink.slice(5, 7), 16)] : null;
  for (let i = 0; i < d.length; i += 4) {
    const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
    if (l > thr) d[i + 3] = 0;
    else {
      d[i + 3] = Math.min(255, Math.round(((thr - l) / thr) * 255 * 2.2));
      if (inkRgb) [d[i], d[i + 1], d[i + 2]] = inkRgb;
    }
  }
  ctx.putImageData(img, 0, 0);
  return trimCanvas(c);
}

export const SCRIPT_FONTS = [
  { label: 'Flowing', css: '"Segoe Script", "Snell Roundhand", "Brush Script MT", "Lucida Handwriting", cursive', italic: false },
  { label: 'Formal', css: '"Edwardian Script ITC", "Snell Roundhand", "Apple Chancery", "Palace Script MT", cursive', italic: false },
  { label: 'Casual', css: '"Bradley Hand", "Segoe Print", "Comic Sans MS", "Chalkboard SE", cursive', italic: false },
  { label: 'Classic', css: 'Georgia, "Times New Roman", serif', italic: true },
  { label: 'Modern', css: '"Helvetica Neue", Arial, sans-serif', italic: true },
];
