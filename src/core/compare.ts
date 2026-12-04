import { closePdf, loadPdf } from './pdfjs';
import { getPageText } from './text';

export interface DiffOp {
  type: 'same' | 'add' | 'del';
  text: string;
}

export interface PageDiff {
  page: number;
  ops: DiffOp[];
  added: number;
  removed: number;
}

/** Word-level diff using an O(ND) Myers algorithm (falls back to coarse diff on huge inputs). */
export function diffWords(a: string[], b: string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  if (max > 40000) {
    return [...a.map((t) => ({ type: 'del' as const, text: t })), ...b.map((t) => ({ type: 'add' as const, text: t }))];
  }
  const v = new Map<number, number>([[1, 0]]);
  const trace: Map<number, number>[] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1)) ? v.get(k + 1) ?? 0 : (v.get(k - 1) ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v.set(k, x);
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
  }
  // backtrack
  const ops: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vv = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && (vv.get(k - 1) ?? -1) < (vv.get(k + 1) ?? -1)) ? k + 1 : k - 1;
    const prevX = vv.get(prevK) ?? 0;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ type: 'same', text: a[x - 1] });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) ops.push({ type: 'add', text: b[y - 1] });
      else ops.push({ type: 'del', text: a[x - 1] });
    }
    x = prevX;
    y = prevY;
  }
  ops.reverse();
  // merge consecutive ops of the same type
  const merged: DiffOp[] = [];
  for (const o of ops) {
    const l = merged[merged.length - 1];
    if (l && l.type === o.type) l.text += ' ' + o.text;
    else merged.push({ ...o });
  }
  return merged;
}

export async function comparePdfs(a: Uint8Array, b: Uint8Array, onProgress?: (p: number) => void): Promise<PageDiff[]> {
  const [pa, pb] = await Promise.all([loadPdf(a), loadPdf(b)]);
  const n = Math.max(pa.numPages, pb.numPages);
  const out: PageDiff[] = [];
  for (let i = 0; i < n; i++) {
    const ta = i < pa.numPages ? (await getPageText(await pa.getPage(i + 1), i)).plain : '';
    const tb = i < pb.numPages ? (await getPageText(await pb.getPage(i + 1), i)).plain : '';
    const ops = diffWords(ta.split(/\s+/).filter(Boolean), tb.split(/\s+/).filter(Boolean));
    out.push({
      page: i,
      ops,
      added: ops.filter((o) => o.type === 'add').reduce((s, o) => s + o.text.split(' ').length, 0),
      removed: ops.filter((o) => o.type === 'del').reduce((s, o) => s + o.text.split(' ').length, 0),
    });
    onProgress?.((i + 1) / n);
  }
  closePdf(pa);
  closePdf(pb);
  return out;
}
