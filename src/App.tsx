import { useEffect, useRef, useState } from 'react';
import { activeTab, deleteObjects, getState, setMode, setState, setTool, useStore } from './store';
import { MobileNav, ModeRail, StatusBar, ToolCapsule, TopBar, useIsPhone } from './components/Chrome';
import { Viewer } from './components/Viewer';
import { Sidebar } from './components/Sidebar';
import { Inspector } from './components/Inspector';
import { Organizer } from './components/Organizer';
import { ConvertCenter } from './components/ConvertCenter';
import { Home } from './components/Home';
import { CommandPalette } from './components/CommandPalette';
import { Dialogs } from './components/dialogs/Dialogs';
import { Icon } from './components/Icon';
import { commands, goToPage, openAny } from './actions';
import { isElectron, isNative } from './platform';
import { renderPageToCanvas } from './core/pdfjs';
import { stepSearch } from './components/Sidebar';
import type { Mode, Tool } from './types';

const MODE_KEYS: Mode[] = ['read', 'annotate', 'edit', 'forms', 'sign', 'organize', 'protect', 'convert'];
const TOOL_KEYS: Record<string, [Mode, Tool]> = {
  v: ['annotate', 'select'],
  h: ['annotate', 'highlight'],
  u: ['annotate', 'underline'],
  k: ['annotate', 'strikeout'],
  p: ['annotate', 'ink'],
  m: ['annotate', 'marker'],
  e: ['annotate', 'eraser'],
  r: ['annotate', 'rect'],
  o: ['annotate', 'ellipse'],
  l: ['annotate', 'line'],
  a: ['annotate', 'arrow'],
  t: ['annotate', 'text'],
  n: ['annotate', 'note'],
  s: ['annotate', 'stamp'],
  i: ['edit', 'image'],
};

function matchKeys(spec: string, e: KeyboardEvent) {
  const parts = spec.split('+');
  const key = parts.pop()!.toLowerCase();
  const mod = parts.includes('Mod');
  const shift = parts.includes('Shift');
  const ek = e.key.toLowerCase();
  const keyOk = ek === key || (key === '=' && ek === '+') || (key === 'delete' && ek === 'backspace');
  return keyOk && mod === (e.ctrlKey || e.metaKey) && (shift === e.shiftKey || key === '=' || key === '?');
}

function useShortcuts() {
  useEffect(() => {
    let spacePan: Tool | null = null;
    const down = (e: KeyboardEvent) => {
      const s = getState();
      const target = e.target as HTMLElement;
      const typing = target.closest('input, textarea, select, [contenteditable="true"]');
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setState({ palette: !s.palette });
        return;
      }
      if (s.palette || (s.dialog && e.key !== 'Escape')) return;
      if (e.key === 'Escape') {
        if (s.presentation) setState({ presentation: false });
        else if (s.editingId) setState({ editingId: null });
        else if (s.selection.length) setState({ selection: [] });
        else if (s.tool !== 'select') setTool('select');
        return;
      }
      if (typing) return;
      if (s.presentation) {
        if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(e.key)) goToPage((activeTab()?.currentPage ?? 0) + 1);
        if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key)) goToPage((activeTab()?.currentPage ?? 0) - 1);
        return;
      }
      for (const c of commands) {
        if (c.keys && matchKeys(c.keys, e) && (!c.needsDoc || activeTab())) {
          if (c.id === 'edit.delete' && !s.selection.length) continue;
          if (c.id === 'edit.copy' && !s.selection.length) continue;
          if (c.id === 'edit.paste' && !s.clipboard.length) continue;
          if (c.id === 'edit.selectall' && s.mode === 'read') continue;
          e.preventDefault();
          c.run();
          return;
        }
      }
      if (e.key === 'Enter' && s.search.hits.length) return stepSearch(e.shiftKey ? -1 : 1);
      if (!activeTab()) return;
      if (e.key === ' ' && !spacePan && s.tool !== 'pan') {
        e.preventDefault();
        spacePan = s.tool;
        setTool('pan');
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[1-8]$/.test(e.key)) return setMode(MODE_KEYS[+e.key - 1]);
      if (e.key === 'PageDown') return goToPage(activeTab()!.currentPage + 1);
      if (e.key === 'PageUp') return goToPage(activeTab()!.currentPage - 1);
      if ((e.key === 'Delete' || e.key === 'Backspace') && s.selection.length) return deleteObjects(s.selection);
      const tk = TOOL_KEYS[e.key.toLowerCase()];
      if (tk && s.mode !== 'organize' && s.mode !== 'convert') {
        if (e.key.toLowerCase() === 't' && s.mode === 'edit') return setTool('editText');
        if (e.key.toLowerCase() === 'v') return setTool('select');
        if (s.mode !== tk[0] && !(tk[1] === 'image' && s.mode === 'edit')) setMode(tk[0]);
        setTool(tk[1]);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ' && spacePan) {
        setTool(spacePan);
        spacePan = null;
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);
}

function useFileDrop() {
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const drop = async (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      for (const f of Array.from(e.dataTransfer.files)) await openAny(f.name, new Uint8Array(await f.arrayBuffer()), (f as any).path || undefined);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);
}

function useNativeBridge() {
  useEffect(() => {
    if (!isElectron()) return;
    window.vellora!.onOpenFile((f) => openAny(f.name, new Uint8Array(f.data), f.path));
    window.vellora!.onMenu((cmd) => {
      if (cmd.startsWith('mode.')) return setMode(cmd.slice(5) as Mode);
      if (cmd === 'app.palette') return setState((st) => ({ palette: !st.palette }));
      commands.find((c) => c.id === cmd)?.run();
    });
  }, []);
  const s = useStore();
  const tab = activeTab();
  useEffect(() => {
    const title = tab ? `${tab.dirty ? '• ' : ''}${tab.name} — Vellora` : 'Vellora PDF Studio';
    document.title = title;
    if (isElectron()) {
      window.vellora!.setTitle(title);
      window.vellora!.setDirty(s.tabs.some((t) => t.dirty));
    }
  });
}

function Presentation() {
  const s = useStore();
  const tab = activeTab();
  const ref = useRef<HTMLCanvasElement>(null);
  const [ui, setUi] = useState(true);
  useEffect(() => {
    if (!s.presentation) return;
    document.documentElement.requestFullscreen?.().catch(() => void 0);
    const exit = () => !document.fullscreenElement && setState({ presentation: false });
    document.addEventListener('fullscreenchange', exit);
    return () => {
      document.removeEventListener('fullscreenchange', exit);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => void 0);
    };
  }, [s.presentation]);
  useEffect(() => {
    if (!s.presentation || !tab) return;
    let alive = true;
    (async () => {
      const page = await tab.pdf.getPage(tab.currentPage + 1);
      const vp = page.getViewport({ scale: 1 });
      const sc = Math.min(window.innerWidth / vp.width, window.innerHeight / vp.height) * (window.devicePixelRatio || 1);
      const c = await renderPageToCanvas(page, sc);
      if (!alive || !ref.current) return;
      ref.current.width = c.width;
      ref.current.height = c.height;
      ref.current.getContext('2d')!.drawImage(c, 0, 0);
    })();
    return () => {
      alive = false;
    };
  }, [s.presentation, tab?.currentPage, tab]);
  useEffect(() => {
    const t = setTimeout(() => setUi(false), 2500);
    return () => clearTimeout(t);
  }, [ui]);
  if (!s.presentation || !tab) return null;
  return (
    <div
      className="presentation"
      onMouseMove={() => setUi(true)}
      onClick={(e) => goToPage(tab.currentPage + (e.clientX < window.innerWidth / 3 ? -1 : 1))}
    >
      <canvas ref={ref} />
      <div className={`pres-ui ${ui ? 'show' : ''}`}>
        {tab.currentPage + 1} / {tab.pages.length}
        <button onClick={(e) => (e.stopPropagation(), setState({ presentation: false }))}>Exit</button>
      </div>
    </div>
  );
}

/** Match the phone's status/navigation bar icons and browser theme colour to the app theme. */
function useSystemBars(theme: string) {
  useEffect(() => {
    const light = theme === 'paper';
    const bg = getComputedStyle(document.querySelector('.app') ?? document.body).getPropertyValue('--bg2').trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg || (light ? '#ffffff' : '#14151b'));
    if (!isNative()) return;
    import('@capacitor/core').then(({ SystemBars, SystemBarsStyle }) => SystemBars.setStyle({ style: light ? SystemBarsStyle.Light : SystemBarsStyle.Dark }).catch(() => {}));
  }, [theme]);
}

export function App() {
  const s = useStore();
  const tab = activeTab();
  useShortcuts();
  useFileDrop();
  useNativeBridge();
  const phone = useIsPhone();
  useSystemBars(s.theme);
  // Phones: start every document full-screen; side panels slide in on demand
  useEffect(() => {
    if (phone) setState({ panel: null, inspector: false });
  }, [phone, s.active]);
  const showConvert = s.mode === 'convert';
  return (
    <div className={`app theme-${s.theme} ${phone ? 'phone' : ''}`}>
      {phone ? <MobileNav /> : <ModeRail />}
      <div className={`main ${phone && !s.tabs.length ? 'no-topbar' : ''}`}>
        {!(phone && !s.tabs.length) && <TopBar />}
        <div className="workspace">
          {!tab && !showConvert && <Home />}
          {showConvert && <ConvertCenter />}
          {tab && !showConvert && (
            <>
              {s.mode !== 'organize' && <Sidebar tab={tab} />}
              <div className="stage">
                {s.mode === 'organize' ? <Organizer tab={tab} /> : <Viewer key={tab.id} tab={tab} />}
                <ToolCapsule />
              </div>
              <Inspector />
            </>
          )}
        </div>
        {tab && !showConvert && s.mode !== 'organize' && <StatusBar />}
      </div>
      <CommandPalette />
      <Dialogs />
      <Presentation />
      {s.busy && (
        <div className="busy">
          <div className="busy-card">
            <div className="spinner" />
            <span>{s.busy.msg}</span>
            {s.busy.progress != null && (
              <div className="bar">
                <i style={{ width: `${Math.round(s.busy.progress * 100)}%` }} />
              </div>
            )}
          </div>
        </div>
      )}
      <div className="toasts">
        {s.toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <Icon name={t.kind === 'err' ? 'info' : t.kind === 'ok' ? 'check' : 'info'} size={16} />
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  );
}
