/**
 * Content-stream surgery: removes text-showing operators whose glyphs lie
 * inside given boxes, so edited/whited-out text is really gone from the PDF
 * (not merely painted over). Tracks the full text state (Tm, Tlm, CTM, Tc,
 * Tw, Tz, TL, Ts, Tf) and preserves the advance of removed text so any
 * following implicitly-positioned text stays exactly where it was.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFPage, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream } from '@cantoo/pdf-lib';

type M = [number, number, number, number, number, number];
const I: M = [1, 0, 0, 1, 0, 0];
const mul = (a: M, b: M): M => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
];
const ap = (m: M, x: number, y: number) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });

// Approximate AFM widths (ASCII 32..126) for non-embedded base-14 fonts without /Widths
const HELV = '278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584'.split(',').map(Number);
const TIMES = '250,333,408,500,500,833,778,180,333,333,500,564,250,333,250,278,500,500,500,500,500,500,500,500,500,500,278,278,564,564,564,444,921,722,667,667,722,611,556,722,722,333,389,722,611,889,722,722,556,722,667,556,611,722,722,944,722,722,611,333,278,333,469,500,333,444,500,444,500,444,333,500,500,278,278,500,278,778,500,500,500,500,333,389,278,500,500,722,500,500,444,480,200,480,541'.split(',').map(Number);

interface FontMetrics {
  twoByte: boolean;
  width: (code: number) => number; // in 1/1000 em
}

type Val = number | string | { name: string } | Val[] | { dict: true } | boolean | null;
interface Op {
  op: string;
  args: Val[];
  start: number;
  end: number;
}

// ------------------------------------------------------------------ tokenizer

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set('()<>[]{}/%'.split('').map((c) => c.charCodeAt(0)));

export function tokenize(s: string): Op[] {
  const ops: Op[] = [];
  let i = 0;
  const n = s.length;
  let args: Val[] = [];
  let argStart = -1;
  const stack: Val[][] = [];

  const skipWs = () => {
    while (i < n) {
      const c = s.charCodeAt(i);
      if (WS.has(c)) i++;
      else if (c === 37) {
        while (i < n && s[i] !== '\n' && s[i] !== '\r') i++;
      } else break;
    }
  };
  const push = (v: Val, at: number) => {
    if (stack.length) stack[stack.length - 1].push(v);
    else {
      if (argStart < 0) argStart = at;
      args.push(v);
    }
  };

  while (i < n) {
    skipWs();
    if (i >= n) break;
    const at = i;
    const c = s[i];
    if (c === '(') {
      // literal string with nesting and escapes
      let depth = 1;
      let out = '';
      i++;
      while (i < n && depth > 0) {
        const ch = s[i];
        if (ch === '\\') {
          const nx = s[i + 1];
          if (nx >= '0' && nx <= '7') {
            let oct = '';
            let k = i + 1;
            while (k < n && oct.length < 3 && s[k] >= '0' && s[k] <= '7') oct += s[k++];
            out += String.fromCharCode(parseInt(oct, 8) & 255);
            i = k;
            continue;
          }
          const map: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
          if (nx === '\r' || nx === '\n') {
            i += nx === '\r' && s[i + 2] === '\n' ? 3 : 2;
            continue;
          }
          out += map[nx] ?? nx;
          i += 2;
          continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        out += ch;
        i++;
      }
      push(out, at);
    } else if (c === '<' && s[i + 1] === '<') {
      // dictionary (only appears in inline image params / marked content) – skip balanced
      let depth = 0;
      while (i < n) {
        if (s[i] === '<' && s[i + 1] === '<') {
          depth++;
          i += 2;
        } else if (s[i] === '>' && s[i + 1] === '>') {
          depth--;
          i += 2;
          if (!depth) break;
        } else if (s[i] === '(') {
          let d = 1;
          i++;
          while (i < n && d) {
            if (s[i] === '\\') i++;
            else if (s[i] === '(') d++;
            else if (s[i] === ')') d--;
            i++;
          }
        } else i++;
      }
      push({ dict: true }, at);
    } else if (c === '<') {
      const end = s.indexOf('>', i);
      const hex = s.slice(i + 1, end < 0 ? n : end).replace(/\s+/g, '');
      let out = '';
      for (let k = 0; k < hex.length; k += 2) out += String.fromCharCode(parseInt((hex[k] + (hex[k + 1] ?? '0')), 16));
      i = end < 0 ? n : end + 1;
      push(out, at);
    } else if (c === '[') {
      if (!stack.length && argStart < 0) argStart = at;
      stack.push([]);
      i++;
    } else if (c === ']') {
      const arr = stack.pop() ?? [];
      i++;
      push(arr, at);
    } else if (c === '/') {
      let k = i + 1;
      while (k < n && !WS.has(s.charCodeAt(k)) && !DELIM.has(s.charCodeAt(k))) k++;
      push({ name: s.slice(i + 1, k) }, at);
      i = k;
    } else if (c === '{' || c === '}' || c === '>' || c === ')') {
      i++;
    } else {
      let k = i;
      while (k < n && !WS.has(s.charCodeAt(k)) && !DELIM.has(s.charCodeAt(k))) k++;
      if (k === i) k++;
      const word = s.slice(i, k);
      i = k;
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) push(parseFloat(word), at);
      else if (word === 'true' || word === 'false') push(word === 'true', at);
      else if (word === 'null') push(null, at);
      else if (stack.length) {
        /* stray keyword inside array – ignore */
      } else {
        ops.push({ op: word, args, start: argStart < 0 ? at : argStart, end: i });
        args = [];
        argStart = -1;
        if (word === 'ID') {
          // inline image data: skip to EI surrounded by whitespace
          let k2 = i + 1;
          while (k2 < n) {
            const e = s.indexOf('EI', k2);
            if (e < 0) {
              k2 = n;
              break;
            }
            const before = s.charCodeAt(e - 1);
            const after = s.charCodeAt(e + 2);
            if (WS.has(before) && (e + 2 >= n || WS.has(after))) {
              k2 = e + 2;
              break;
            }
            k2 = e + 2;
          }
          ops.push({ op: 'EI', args: [], start: i, end: k2 });
          i = k2;
        }
      }
    }
  }
  return ops;
}

// ------------------------------------------------------------------ fonts

function fontMetrics(doc: PDFDocument, fontDict: PDFDict | undefined): FontMetrics {
  const fallback: FontMetrics = { twoByte: false, width: () => 500 };
  if (!fontDict) return fallback;
  const get = (d: PDFDict, k: string) => d.lookup(PDFName.of(k));
  const subtype = String(get(fontDict, 'Subtype') ?? '');
  if (subtype === '/Type0') {
    const desc = get(fontDict, 'DescendantFonts') as PDFArray | undefined;
    const cid = desc?.lookup(0) as PDFDict | undefined;
    const dw = (cid && (get(cid, 'DW') as PDFNumber | undefined)?.asNumber()) ?? 1000;
    const widths = new Map<number, number>();
    const w = cid ? (get(cid, 'W') as PDFArray | undefined) : undefined;
    if (w) {
      const arr = w.asArray().map((x) => doc.context.lookup(x));
      for (let k = 0; k < arr.length; ) {
        const first = (arr[k] as PDFNumber).asNumber();
        const nx = arr[k + 1];
        if (nx instanceof PDFArray) {
          nx.asArray().forEach((v, j) => widths.set(first + j, (doc.context.lookup(v) as PDFNumber).asNumber()));
          k += 2;
        } else {
          const last = (nx as PDFNumber).asNumber();
          const wv = (arr[k + 2] as PDFNumber).asNumber();
          for (let c = first; c <= last && c - first < 65536; c++) widths.set(c, wv);
          k += 3;
        }
      }
    }
    // Identity encodings: code == CID
    return { twoByte: true, width: (code) => widths.get(code) ?? dw };
  }
  const widthsArr = get(fontDict, 'Widths') as PDFArray | undefined;
  const firstChar = (get(fontDict, 'FirstChar') as PDFNumber | undefined)?.asNumber() ?? 0;
  if (widthsArr) {
    const ws = widthsArr.asArray().map((x) => (doc.context.lookup(x) as PDFNumber)?.asNumber?.() ?? 0);
    const missing = 500;
    return { twoByte: false, width: (code) => ws[code - firstChar] ?? missing };
  }
  const base = String(get(fontDict, 'BaseFont') ?? '').toLowerCase();
  if (base.includes('courier')) return { twoByte: false, width: () => 600 };
  const table = base.includes('times') ? TIMES : HELV;
  const bold = base.includes('bold') ? 1.05 : 1;
  return { twoByte: false, width: (code) => (code >= 32 && code <= 126 ? table[code - 32] * bold : 500) };
}

// ------------------------------------------------------------------ main

export type Box = [number, number, number, number]; // llx, lly, urx, ury in PDF user space

function readContents(page: PDFPage): string | null {
  const contents = page.node.Contents();
  if (!contents) return '';
  const streams: PDFStream[] = [];
  if (contents instanceof PDFArray) {
    for (let k = 0; k < contents.size(); k++) {
      const st = contents.lookup(k);
      if (st instanceof PDFStream) streams.push(st);
    }
  } else if (contents instanceof PDFStream) streams.push(contents);
  let out = '';
  for (const st of streams) {
    let bytes: Uint8Array;
    try {
      bytes = st instanceof PDFRawStream ? decodePDFRawStream(st).decode() : (st as any).getContents();
    } catch {
      return null; // unsupported filter – leave the page untouched
    }
    let chunk = '';
    for (let k = 0; k < bytes.length; k += 8192) chunk += String.fromCharCode(...bytes.subarray(k, k + 8192));
    out += chunk + '\n';
  }
  return out;
}

function fmt(n: number) {
  return Number.isFinite(n) ? (Math.round(n * 1000) / 1000).toString() : '0';
}

/** Remove text drawn inside any of the boxes. Returns the number of removed operators. */
export function removeTextInBoxes(doc: PDFDocument, page: PDFPage, boxes: Box[]): number {
  if (!boxes.length) return 0;
  const src = readContents(page);
  if (src == null || !src) return 0;
  const ops = tokenize(src);

  const resources = page.node.Resources();
  const fontRes = resources?.lookup(PDFName.of('Font')) as PDFDict | undefined;
  const metricsCache = new Map<string, FontMetrics>();
  const metricsFor = (name: string) => {
    let m = metricsCache.get(name);
    if (!m) {
      const fd = fontRes?.lookup(PDFName.of(name)) as PDFDict | undefined;
      m = fontMetrics(doc, fd instanceof PDFDict ? fd : undefined);
      metricsCache.set(name, m);
    }
    return m;
  };

  interface GS {
    ctm: M;
    font: string;
    size: number;
    Tc: number;
    Tw: number;
    Th: number;
    TL: number;
    Ts: number;
  }
  let gs: GS = { ctm: [...I] as M, font: '', size: 0, Tc: 0, Tw: 0, Th: 1, TL: 0, Ts: 0 };
  const gsStack: GS[] = [];
  let Tm: M = [...I] as M;
  let Tlm: M = [...I] as M;

  const edits: { start: number; end: number; text: string }[] = [];

  const advanceOf = (str: string) => {
    const fm = metricsFor(gs.font);
    let tx = 0;
    if (fm.twoByte) {
      for (let k = 0; k + 1 < str.length; k += 2) {
        const code = (str.charCodeAt(k) << 8) | str.charCodeAt(k + 1);
        tx += ((fm.width(code) / 1000) * gs.size + gs.Tc) * gs.Th;
      }
    } else {
      for (let k = 0; k < str.length; k++) {
        const code = str.charCodeAt(k);
        tx += ((fm.width(code) / 1000) * gs.size + gs.Tc + (code === 32 ? gs.Tw : 0)) * gs.Th;
      }
    }
    return tx;
  };

  /** Fraction of the glyph run's box that lies inside the removal boxes. */
  const coverage = (tx: number) => {
    const m = mul(Tm, gs.ctm);
    const pts = [ap(m, 0, gs.Ts - gs.size * 0.2), ap(m, tx, gs.Ts - gs.size * 0.2), ap(m, tx, gs.Ts + gs.size * 0.75), ap(m, 0, gs.Ts + gs.size * 0.75)];
    const x0 = Math.min(...pts.map((p) => p.x));
    const x1 = Math.max(...pts.map((p) => p.x));
    const y0 = Math.min(...pts.map((p) => p.y));
    const y1 = Math.max(...pts.map((p) => p.y));
    const area = Math.max(1e-3, (x1 - x0) * (y1 - y0));
    let best = 0;
    for (const b of boxes) {
      const ix = Math.max(0, Math.min(x1, b[2] + 1.5) - Math.max(x0, b[0] - 1.5));
      const iy = Math.max(0, Math.min(y1, b[3] + 1.5) - Math.max(y0, b[1] - 1.5));
      best = Math.max(best, (ix * iy) / area);
    }
    return best;
  };

  const moveBy = (tx: number) => {
    Tm = mul([1, 0, 0, 1, tx, 0], Tm);
  };
  const nextLine = () => {
    Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm);
    Tm = [...Tlm] as M;
  };
  const num = (v: Val) => (typeof v === 'number' ? v : 0);

  let removed = 0;
  for (const o of ops) {
    const a = o.args;
    switch (o.op) {
      case 'q':
        gsStack.push({ ...gs, ctm: [...gs.ctm] as M });
        break;
      case 'Q':
        gs = gsStack.pop() ?? gs;
        break;
      case 'cm':
        gs.ctm = mul(a.map(num) as M, gs.ctm);
        break;
      case 'BT':
        Tm = [...I] as M;
        Tlm = [...I] as M;
        break;
      case 'Tf':
        gs.font = (a[0] as { name: string })?.name ?? '';
        gs.size = num(a[1]);
        break;
      case 'Tc':
        gs.Tc = num(a[0]);
        break;
      case 'Tw':
        gs.Tw = num(a[0]);
        break;
      case 'Tz':
        gs.Th = num(a[0]) / 100;
        break;
      case 'TL':
        gs.TL = num(a[0]);
        break;
      case 'Ts':
        gs.Ts = num(a[0]);
        break;
      case 'Td':
        Tlm = mul([1, 0, 0, 1, num(a[0]), num(a[1])], Tlm);
        Tm = [...Tlm] as M;
        break;
      case 'TD':
        gs.TL = -num(a[1]);
        Tlm = mul([1, 0, 0, 1, num(a[0]), num(a[1])], Tlm);
        Tm = [...Tlm] as M;
        break;
      case 'Tm':
        Tlm = a.map(num) as M;
        Tm = [...Tlm] as M;
        break;
      case 'T*':
        nextLine();
        break;
      case 'Tj':
      case "'":
      case '"': {
        let prefix = '';
        if (o.op === '"') {
          gs.Tw = num(a[0]);
          gs.Tc = num(a[1]);
          prefix = `${fmt(gs.Tw)} Tw ${fmt(gs.Tc)} Tc `;
        }
        if (o.op !== 'Tj') {
          nextLine();
          prefix += 'T* ';
        }
        const str = (a[a.length - 1] as string) ?? '';
        const tx = advanceOf(str);
        if (gs.size && coverage(tx) > 0.55) {
          const n = gs.size && gs.Th ? -(tx / gs.Th) * (1000 / gs.size) : 0;
          edits.push({ start: o.start, end: o.end, text: `${prefix}[${fmt(n)}] TJ` });
          removed++;
        }
        moveBy(tx);
        break;
      }
      case 'TJ': {
        const arr = (a[0] as Val[]) ?? [];
        let total = 0;
        for (const el of arr) {
          if (typeof el === 'string') total += advanceOf(el);
          else if (typeof el === 'number') total += -(el / 1000) * gs.size * gs.Th;
        }
        if (gs.size && coverage(total) > 0.55) {
          const n = gs.Th ? -(total / gs.Th) * (1000 / gs.size) : 0;
          edits.push({ start: o.start, end: o.end, text: `[${fmt(n)}] TJ` });
          removed++;
        }
        moveBy(total);
        break;
      }
    }
  }
  if (!edits.length) return 0;

  let out = '';
  let last = 0;
  for (const e of edits) {
    out += src.slice(last, e.start) + e.text;
    last = e.end;
  }
  out += src.slice(last);
  const bytes = new Uint8Array(out.length);
  for (let k = 0; k < out.length; k++) bytes[k] = out.charCodeAt(k) & 255;
  const stream = doc.context.flateStream(bytes);
  const ref: PDFRef = doc.context.register(stream);
  page.node.set(PDFName.of('Contents'), ref);
  return removed;
}
