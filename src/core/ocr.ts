import { StandardFonts } from '@cantoo/pdf-lib';
import { closePdf, loadPdf, renderPageToCanvas } from './pdfjs';
import { loadLib } from './export';
import { frameOf, toPdf } from './geom';

export const OCR_LANGS: { code: string; label: string }[] = [
  { code: 'eng', label: 'English' },
  { code: 'spa', label: 'Spanish' },
  { code: 'fra', label: 'French' },
  { code: 'deu', label: 'German' },
  { code: 'ita', label: 'Italian' },
  { code: 'por', label: 'Portuguese' },
  { code: 'nld', label: 'Dutch' },
  { code: 'rus', label: 'Russian' },
  { code: 'ara', label: 'Arabic' },
  { code: 'hin', label: 'Hindi' },
  { code: 'tam', label: 'Tamil' },
  { code: 'sin', label: 'Sinhala' },
  { code: 'chi_sim', label: 'Chinese (Simplified)' },
  { code: 'jpn', label: 'Japanese' },
  { code: 'kor', label: 'Korean' },
];

/**
 * Recognise text on the chosen pages and add an invisible, selectable and
 * searchable text layer on top of the page image (like Acrobat "Recognize Text").
 */
export async function ocrPdf(
  bytes: Uint8Array,
  pages: number[],
  lang: string,
  onProgress: (p: number, msg: string) => void,
): Promise<{ bytes: Uint8Array; text: string }> {
  const Tesseract = await import('tesseract.js');
  const worker = await Tesseract.createWorker(lang, 1, {
    logger: (m: any) => m.status && onProgress(m.progress ?? 0, m.status),
  } as any);
  const proxy = await loadPdf(bytes);
  const doc = await loadLib(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const scale = 300 / 72;
  const allText: string[] = [];
  try {
    for (const [k, i] of pages.entries()) {
      onProgress(k / pages.length, `Recognising page ${i + 1}`);
      const pg = await proxy.getPage(i + 1);
      const canvas = await renderPageToCanvas(pg, scale);
      const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true } as any);
      allText.push(data.text ?? '');
      const page = doc.getPage(i);
      const f = frameOf(page);
      const words: any[] = [];
      for (const b of (data as any).blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? []) for (const w of l.words ?? []) words.push(w);
      for (const w of words) {
        const txt = String(w.text ?? '').trim();
        if (!txt || (w.confidence ?? 100) < 30) continue;
        const x0 = w.bbox.x0 / scale;
        const y1 = w.bbox.y1 / scale;
        const ww = (w.bbox.x1 - w.bbox.x0) / scale;
        const hh = (w.bbox.y1 - w.bbox.y0) / scale;
        let safe = '';
        for (const ch of txt) {
          try {
            font.encodeText(ch);
            safe += ch;
          } catch {
            safe += '?';
          }
        }
        const natural = font.widthOfTextAtSize(safe, 10);
        const size = Math.max(1, Math.min(hh * 1.1, natural ? (ww / natural) * 10 : hh));
        const p = toPdf(f, x0, y1 - hh * 0.15);
        page.drawText(safe, { x: p.x, y: p.y, size, font, opacity: 0, rotate: page.getRotation() });
      }
    }
  } finally {
    await worker.terminate();
    closePdf(proxy);
  }
  onProgress(1, 'Done');
  return { bytes: await doc.save({ useObjectStreams: true }), text: allText.join('\n\f\n') };
}
