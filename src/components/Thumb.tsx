import { useEffect, useRef, useState } from 'react';
import { renderPageToCanvas } from '../core/pdfjs';
import type { DocTab } from '../store';

const cache = new Map<string, string>();
const queue: (() => Promise<void>)[] = [];
let running = 0;
function schedule(job: () => Promise<void>) {
  queue.push(job);
  pump();
}
function pump() {
  while (running < 2 && queue.length) {
    const j = queue.shift()!;
    running++;
    j().finally(() => {
      running--;
      pump();
    });
  }
}

export function Thumb({ tab, index, width = 120 }: { tab: DocTab; index: number; width?: number }) {
  const info = tab.pages[index];
  const key = `${tab.id}:${tab.version}:${index}:${width}`;
  const [src, setSrc] = useState(cache.get(key) ?? '');
  const ref = useRef<HTMLDivElement>(null);
  const h = info ? (width * info.height) / info.width : width * 1.3;

  useEffect(() => {
    if (cache.has(key)) {
      setSrc(cache.get(key)!);
      return;
    }
    let alive = true;
    const el = ref.current!;
    const io = new IntersectionObserver((e) => {
      if (!e[0].isIntersecting) return;
      io.disconnect();
      schedule(async () => {
        if (!alive) return;
        try {
          const page = await tab.pdf.getPage(index + 1);
          const c = await renderPageToCanvas(page, (width * 2) / info.width);
          const url = c.toDataURL('image/jpeg', 0.8);
          cache.set(key, url);
          if (alive) setSrc(url);
        } catch {
          /* page vanished */
        }
      });
    });
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const objs = tab.objects.filter((o) => o.page === index).length;
  return (
    <div ref={ref} className="thumb-img" style={{ width, height: h }}>
      {src ? <img src={src} alt={`Page ${index + 1}`} draggable={false} /> : <div className="thumb-ph" />}
      {objs > 0 && <span className="thumb-badge">{objs}</span>}
    </div>
  );
}
