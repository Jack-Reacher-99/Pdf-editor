import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { notify, useStore, type DocTab } from '../store';
import { PageView } from './PageView';
import { goToPage } from '../actions';

export function Viewer({ tab }: { tab: DocTab }) {
  const s = useStore();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current!;
    setRootEl(el);
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const spread = s.viewMode === 'two' || s.viewMode === 'book';
  const maxW = Math.max(...tab.pages.map((p) => p.width));
  const maxH = Math.max(...tab.pages.map((p) => p.height));
  const pad = size.w < 640 ? 16 : 56;
  let scale = tab.zoom;
  if (tab.fitMode === 'width') scale = (size.w - pad) / (spread ? maxW * 2 + 16 : maxW);
  else if (tab.fitMode === 'page') scale = Math.min((size.w - pad) / (spread ? maxW * 2 + 16 : maxW), (size.h - 40) / maxH);
  scale = Math.max(0.1, Math.min(8, scale));
  useEffect(() => {
    if (tab.fitMode !== 'custom' && Math.abs(tab.zoom - scale) > 0.001) {
      tab.zoom = scale;
      notify();
    }
  });

  // rows of pages according to the view mode
  const n = tab.pages.length;
  let rows: number[][];
  if (s.viewMode === 'two') rows = Array.from({ length: Math.ceil(n / 2) }, (_, i) => [i * 2, i * 2 + 1].filter((k) => k < n));
  else if (s.viewMode === 'book') rows = [[0], ...Array.from({ length: Math.ceil((n - 1) / 2) }, (_, i) => [1 + i * 2, 2 + i * 2].filter((k) => k < n))];
  else rows = tab.pages.map((_, i) => [i]);
  if (s.viewMode === 'single') rows = [[tab.currentPage]];

  // track current page while scrolling
  const onScroll = () => {
    const el = ref.current!;
    tab.scrollTop = el.scrollTop;
    if (s.viewMode === 'single') return;
    const mid = el.scrollTop + el.clientHeight * 0.35;
    const pages = el.querySelectorAll<HTMLElement>('.page');
    let best = tab.currentPage;
    for (const p of pages) {
      const top = p.offsetTop;
      if (top <= mid && top + p.offsetHeight >= mid - 20) {
        best = +p.dataset.page!;
        break;
      }
    }
    if (best !== tab.currentPage) {
      tab.currentPage = best;
      notify();
    }
  };

  // scroll to page on request
  useEffect(() => {
    const go = (e: Event) => {
      const page = (e as CustomEvent).detail.page;
      const el = ref.current?.querySelector<HTMLElement>(`.page[data-page="${page}"]`);
      if (el && ref.current) ref.current.scrollTo({ top: el.offsetTop - 16, behavior: 'smooth' });
    };
    window.addEventListener('vellora:goto', go);
    return () => window.removeEventListener('vellora:goto', go);
  }, []);

  // restore scroll position when switching tabs
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = tab.scrollTop;
  }, [tab.id]);

  // keep the reading position anchored while zooming
  const prevScale = useRef(scale);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || prevScale.current === scale) return;
    const ratio = scale / prevScale.current;
    el.scrollTop = el.scrollTop * ratio;
    el.scrollLeft = el.scrollLeft * ratio;
    prevScale.current = scale;
  }, [scale]);

  // ctrl/cmd + wheel zoom, pinch zoom on touch screens
  useEffect(() => {
    const el = ref.current!;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      tab.zoom = Math.max(0.1, Math.min(8, tab.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
      tab.fitMode = 'custom';
      notify();
    };
    let pinch: { d: number; z: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const ts = (e: TouchEvent) => {
      if (e.touches.length === 2) pinch = { d: dist(e.touches), z: tab.zoom };
    };
    const tm = (e: TouchEvent) => {
      if (pinch && e.touches.length === 2) {
        e.preventDefault();
        tab.zoom = Math.max(0.2, Math.min(6, (pinch.z * dist(e.touches)) / pinch.d));
        tab.fitMode = 'custom';
        notify();
      }
    };
    const te = () => (pinch = null);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', ts, { passive: true });
    el.addEventListener('touchmove', tm, { passive: false });
    el.addEventListener('touchend', te);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', ts);
      el.removeEventListener('touchmove', tm);
      el.removeEventListener('touchend', te);
    };
  }, [tab]);

  // single page mode: page flips with wheel at edges / keys
  useEffect(() => {
    if (s.viewMode !== 'single') return;
    const el = ref.current!;
    let lock = 0;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
      const atTop = el.scrollTop <= 0;
      if (Date.now() < lock) return;
      if (e.deltaY > 30 && atBottom) {
        goToPage(tab.currentPage + 1);
        lock = Date.now() + 350;
        el.scrollTop = 0;
      } else if (e.deltaY < -30 && atTop) {
        goToPage(tab.currentPage - 1);
        lock = Date.now() + 350;
      }
    };
    el.addEventListener('wheel', onWheel);
    return () => el.removeEventListener('wheel', onWheel);
  }, [s.viewMode, tab]);

  const panning = useRef<{ x: number; y: number; l: number; t: number } | null>(null);

  return (
    <div
      ref={ref}
      className={`viewer mode-${s.mode} ${s.tool === 'pan' ? 'is-pan' : ''}`}
      onScroll={onScroll}
      onPointerDown={(e) => {
        if (s.tool !== 'pan' && e.button !== 1) return;
        panning.current = { x: e.clientX, y: e.clientY, l: ref.current!.scrollLeft, t: ref.current!.scrollTop };
        (e.target as Element).setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const p = panning.current;
        if (!p) return;
        ref.current!.scrollLeft = p.l - (e.clientX - p.x);
        ref.current!.scrollTop = p.t - (e.clientY - p.y);
      }}
      onPointerUp={() => (panning.current = null)}
    >
      <div className="pages" style={{ minWidth: spread ? maxW * 2 * scale + 48 : maxW * scale + 32 }}>
        {rows.map((row) => (
          <div className={`page-row ${row.length > 1 ? 'spread' : ''}`} key={row.join('-')}>
            {row.map((i) => (
              <div className="page-slot" key={`${tab.id}-${i}-${tab.version}`}>
                <PageView tab={tab} index={i} scale={scale} root={rootEl} />
                <div className="page-num">{i + 1}</div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
