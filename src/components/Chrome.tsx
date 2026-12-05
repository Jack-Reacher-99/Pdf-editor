import { useEffect, useState } from 'react';
import { activeTab, closeTab, openDialog, redo, setMode, setProps, setState, setTool, undo, useStore } from '../store';
import type { Mode, Tool } from '../types';
import { Icon } from './Icon';
import * as A from '../actions';
import { isMac } from '../platform';

export const MODES: { id: Mode; label: string; icon: string; hint: string }[] = [
  { id: 'read', label: 'Read', icon: 'read', hint: 'View, navigate, search' },
  { id: 'annotate', label: 'Comment', icon: 'annotate', hint: 'Highlight, draw, notes, stamps' },
  { id: 'edit', label: 'Edit', icon: 'edit', hint: 'Edit text & images, add content' },
  { id: 'forms', label: 'Forms', icon: 'forms', hint: 'Fill & create fillable forms' },
  { id: 'sign', label: 'Sign', icon: 'sign', hint: 'Fill & sign documents' },
  { id: 'organize', label: 'Pages', icon: 'organize', hint: 'Organize, merge, split' },
  { id: 'protect', label: 'Protect', icon: 'protect', hint: 'Redact, encrypt, sanitize' },
  { id: 'convert', label: 'Convert', icon: 'convert', hint: 'Export, create, OCR, compress' },
];

export function ModeRail() {
  const s = useStore();
  const tab = activeTab();
  return (
    <nav className="mode-rail">
      <button className="brand" onClick={() => setState({ active: null })} title="Home">
        <Icon name="logo" size={26} />
      </button>
      {MODES.map((m, i) => (
        <button key={m.id} className={`mode ${s.mode === m.id && tab ? 'on' : ''}`} disabled={!tab && m.id !== 'convert'} onClick={() => setMode(m.id)} title={`${m.label} — ${m.hint} (${i + 1})`}>
          <Icon name={m.icon} size={21} />
          <span>{m.label}</span>
        </button>
      ))}
      <span className="grow" />
      <button className="mode" onClick={() => setState({ palette: true })} title={`Command palette (${isMac() ? '⌘' : 'Ctrl'}+K)`}>
        <Icon name="command" size={19} />
        <span>Run</span>
      </button>
      <button className="mode" onClick={() => openDialog('settings')} title="Preferences">
        <Icon name="settings" size={19} />
      </button>
    </nav>
  );
}

export function TopBar() {
  const s = useStore();
  const tab = activeTab();
  return (
    <header className="topbar">
      <div className="tabs">
        <button className={`doc-tab tab-home desk-only ${!s.active ? 'on' : ''}`} onClick={() => setState({ active: null })} title="Home">
          <Icon name="home" size={15} />
        </button>
        {s.tabs.map((t) => (
          <div key={t.id} className={`doc-tab ${t.id === s.active ? 'on' : ''}`} onClick={() => setState({ active: t.id, selection: [] })} title={t.path ?? t.name}>
            <Icon name="file" size={14} />
            <span className="name">{t.name}</span>
            {t.dirty && <span className="dirty" title="Unsaved changes" />}
            <button
              className="x"
              onClick={(e) => {
                e.stopPropagation();
                closeTab(t.id);
              }}
            >
              <Icon name="close" size={12} />
            </button>
          </div>
        ))}
        <button className="doc-tab add" onClick={A.openFiles} title="Open file">
          <Icon name="plus" size={15} />
        </button>
      </div>
      <div className="top-actions">
        {tab && (
          <>
            <button className="icon-btn" onClick={undo} disabled={!tab.undo.length} title={`Undo ${tab.undo[tab.undo.length - 1]?.label ?? ''}`}>
              <Icon name="undo" />
            </button>
            <button className="icon-btn" onClick={redo} disabled={!tab.redo.length} title="Redo">
              <Icon name="redo" />
            </button>
            <span className="sep" />
            <button className="icon-btn" onClick={() => setState({ panel: 'search' })} title="Search (Ctrl+F)">
              <Icon name="search" />
            </button>
            <button className="icon-btn desk-only" onClick={A.print} title="Print">
              <Icon name="print" />
            </button>
            <button className="icon-btn" onClick={() => openDialog('export')} title="Export / convert">
              <Icon name="export" />
            </button>
            <button className="btn primary save" onClick={() => A.save(false)} title="Save (Ctrl+S)">
              <Icon name="save" size={16} /> <span>Save</span>
            </button>
          </>
        )}
        <button className="icon-btn desk-only" onClick={() => setState((x) => ({ theme: x.theme === 'paper' ? 'ink' : 'paper' }))} title="Toggle light / dark">
          <Icon name={s.theme === 'paper' ? 'moon' : 'sun'} />
        </button>
      </div>
    </header>
  );
}

type ToolDef = { t: Tool; icon?: string; label: string; key?: string };
type ActionDef = { a: () => unknown; icon: string; label: string };

const TOOLS: Partial<Record<Mode, (ToolDef | ActionDef | '|')[]>> = {
  read: [
    { t: 'select', label: 'Select text', icon: 'select', key: 'V' },
    { t: 'pan', label: 'Hand / pan', icon: 'pan', key: 'Space' },
    '|',
    { a: () => setState({ presentation: true }), icon: 'present', label: 'Present' },
    { a: () => openDialog('readaloud'), icon: 'speaker', label: 'Read aloud' },
    { a: () => setState((s) => ({ readingFilter: s.readingFilter === 'night' ? 'none' : 'night' })), icon: 'moon', label: 'Night reading' },
    { a: () => setState((s) => ({ readingFilter: s.readingFilter === 'sepia' ? 'none' : 'sepia' })), icon: 'palette', label: 'Sepia reading' },
  ],
  annotate: [
    { t: 'select', label: 'Select', icon: 'select', key: 'V' },
    { t: 'highlight', label: 'Highlight', key: 'H' },
    { t: 'underline', label: 'Underline', key: 'U' },
    { t: 'strikeout', label: 'Strikethrough', key: 'K' },
    { t: 'squiggly', label: 'Squiggly' },
    '|',
    { t: 'note', label: 'Sticky note', key: 'N' },
    { t: 'text', label: 'Text box', key: 'T' },
    { t: 'callout', label: 'Callout' },
    { t: 'stamp', label: 'Stamp', key: 'S' },
    '|',
    { t: 'ink', label: 'Pen', key: 'P' },
    { t: 'marker', label: 'Highlighter pen', key: 'M' },
    { t: 'eraser', label: 'Eraser', key: 'E' },
    '|',
    { t: 'rect', label: 'Rectangle', key: 'R' },
    { t: 'ellipse', label: 'Ellipse', key: 'O' },
    { t: 'line', label: 'Line', key: 'L' },
    { t: 'arrow', label: 'Arrow', key: 'A' },
    { t: 'polygon', label: 'Polygon (double-click to finish)' },
    { t: 'cloud', label: 'Cloud' },
    '|',
    { t: 'measure', label: 'Measure distance' },
    { t: 'area', label: 'Measure area' },
  ],
  edit: [
    { t: 'editText', label: 'Edit text (click any text)', key: 'T' },
    { t: 'addText', label: 'Add text' },
    { t: 'image', label: 'Add image', key: 'I' },
    { t: 'link', label: 'Add link' },
    { t: 'whiteout', label: 'Whiteout' },
    { t: 'select', label: 'Select / move objects', icon: 'select', key: 'V' },
    '|',
    { t: 'crop', label: 'Crop' },
    { a: () => openDialog('watermark'), icon: 'watermark', label: 'Watermark' },
    { a: () => openDialog('headerfooter'), icon: 'header', label: 'Header, footer & page numbers' },
    { a: () => openDialog('background'), icon: 'palette', label: 'Background' },
    { a: () => openDialog('fonts'), icon: 'text', label: 'Document fonts' },
  ],
  forms: [
    { t: 'select', label: 'Fill / select', icon: 'select', key: 'V' },
    '|',
    { t: 'field-text', label: 'Text field' },
    { t: 'field-multiline', label: 'Multi-line text' },
    { t: 'field-check', label: 'Checkbox' },
    { t: 'field-radio', label: 'Radio button' },
    { t: 'field-dropdown', label: 'Dropdown' },
    { t: 'field-date', label: 'Date field' },
    { t: 'field-signature', label: 'Signature field' },
    '|',
    { a: A.clearForm, icon: 'eraser', label: 'Clear form' },
    { a: A.importFormData, icon: 'upload', label: 'Import data' },
    { a: A.exportFormData, icon: 'export', label: 'Export data' },
    { a: A.flattenFormFields, icon: 'layers', label: 'Flatten form' },
  ],
  sign: [
    { t: 'select', label: 'Select', icon: 'select', key: 'V' },
    { t: 'signature', label: 'Signature' },
    { t: 'initials', label: 'Initials' },
    { t: 'addText', label: 'Text', icon: 'text' },
    { t: 'date', label: 'Date' },
    { t: 'checkmark', label: 'Check mark' },
    { t: 'crossmark', label: 'Cross' },
    { t: 'dot', label: 'Dot' },
    '|',
    { a: () => openDialog('signature'), icon: 'sparkle', label: 'Create / manage signatures' },
    { a: A.flattenObjects, icon: 'check', label: 'Finish & flatten' },
  ],
  protect: [
    { t: 'redact', label: 'Mark redaction (drag or select text)' },
    { a: () => openDialog('redactsearch'), icon: 'search', label: 'Find & redact' },
    { a: A.applyRedactions, icon: 'check', label: 'Apply redactions' },
    '|',
    { a: () => openDialog('protect'), icon: 'lock', label: 'Encrypt with password' },
    { a: A.removeSecurity, icon: 'unlock', label: 'Remove security' },
    { a: A.sanitize, icon: 'sparkle', label: 'Sanitize document' },
    { a: () => openDialog('watermark'), icon: 'watermark', label: 'Watermark' },
  ],
};

export function ToolCapsule() {
  const s = useStore();
  const items = TOOLS[s.mode];
  if (!items) return null;
  const swatches = ['#e5484d', '#f76b15', '#ffd43b', '#30a46c', '#0090ff', '#8e4ec6', '#1b1f2a', '#ffffff'];
  const showSwatches = ['annotate', 'sign'].includes(s.mode) && !['select', 'eraser'].includes(s.tool);
  return (
    <div className="capsule-wrap">
      <div className="capsule" role="toolbar">
        {items.map((it, i) =>
          it === '|' ? (
            <span key={i} className="cap-sep" />
          ) : 't' in it ? (
            <button key={it.t} className={`cap-btn ${s.tool === it.t ? 'on' : ''}`} onClick={() => setTool(it.t)} title={`${it.label}${it.key ? ` (${it.key})` : ''}`}>
              <Icon name={it.icon ?? it.t} size={19} />
            </button>
          ) : (
            <button key={i} className="cap-btn act" onClick={it.a} title={it.label}>
              <Icon name={it.icon} size={19} />
            </button>
          ),
        )}
        {showSwatches && (
          <>
            <span className="cap-sep" />
            {swatches.map((c) => {
              const key = s.tool === 'highlight' ? 'highlight' : s.tool === 'marker' ? 'markerColor' : 'color';
              const cur = (s.props as any)[key];
              return <button key={c} className={`swatch ${cur === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setProps({ [key]: c } as any)} title={c} />;
            })}
          </>
        )}
      </div>
      <div className="capsule-hint">{hintFor(s.tool, s.mode)}</div>
    </div>
  );
}

function hintFor(t: Tool, m: Mode) {
  const H: Partial<Record<Tool, string>> = {
    editText: 'Click any line of text to edit it in its original font. Esc to finish.',
    highlight: 'Select text to highlight it',
    underline: 'Select text to underline it',
    strikeout: 'Select text to strike it out',
    squiggly: 'Select text to add a squiggly underline',
    polygon: 'Click to add points · double-click to finish',
    area: 'Click points around an area · double-click to finish',
    redact: 'Drag a box or select text to mark it · then Apply redactions',
    crop: 'Drag the area to keep',
    signature: 'Click where the signature should go',
    initials: 'Click where your initials should go',
    ink: 'Draw freely · hold Shift on shapes to constrain',
    link: 'Drag over the area that should become a link',
    measure: 'Drag to measure · Shift snaps to 45°',
  };
  if (H[t]) return H[t];
  if (m === 'forms' && t === 'select') return 'Fill existing fields, or pick a field type to draw new ones';
  return '';
}

export function StatusBar() {
  const s = useStore();
  const tab = activeTab();
  if (!tab) return null;
  return (
    <footer className="statusbar">
      <div className="pager">
        <button className="icon-btn sm" onClick={() => A.goToPage(tab.currentPage - 1)}>
          <Icon name="chevronL" size={15} />
        </button>
        <input
          className="page-input"
          value={tab.currentPage + 1}
          onChange={(e) => {
            const n = parseInt(e.target.value, 10);
            if (n) A.goToPage(n - 1);
          }}
        />
        <span>/ {tab.pages.length}</span>
        <button className="icon-btn sm" onClick={() => A.goToPage(tab.currentPage + 1)}>
          <Icon name="chevronR" size={15} />
        </button>
      </div>
      <div className="views">
        {(['continuous', 'single', 'two', 'book'] as const).map((v) => (
          <button key={v} className={`chip ${s.viewMode === v ? 'on' : ''}`} onClick={() => setState({ viewMode: v })}>
            {v === 'continuous' ? 'Scroll' : v === 'single' ? 'Single' : v === 'two' ? 'Spread' : 'Book'}
          </button>
        ))}
      </div>
      <div className="zoom">
        <button className="icon-btn sm" onClick={() => A.zoomBy(1 / 1.2)} title="Zoom out">
          <Icon name="zoomOut" size={15} />
        </button>
        <input type="range" min={10} max={400} value={Math.round(tab.zoom * 100)} onChange={(e) => A.setZoom(+e.target.value / 100)} />
        <button className="chip" onClick={() => A.setZoom(1)} title="Actual size">
          {Math.round(tab.zoom * 100)}%
        </button>
        <button className="icon-btn sm" onClick={() => A.zoomBy(1.2)} title="Zoom in">
          <Icon name="zoomIn" size={15} />
        </button>
        <button className={`icon-btn sm ${tab.fitMode === 'width' ? 'on' : ''}`} onClick={() => A.setZoom('width')} title="Fit width">
          <Icon name="fitWidth" size={15} />
        </button>
        <button className={`icon-btn sm ${tab.fitMode === 'page' ? 'on' : ''}`} onClick={() => A.setZoom('page')} title="Fit page">
          <Icon name="fitPage" size={15} />
        </button>
        <button className="icon-btn sm" onClick={() => setState((x) => ({ panel: x.panel ? null : 'pages' }))} title="Navigator">
          <Icon name="pages" size={15} />
        </button>
        <button className="icon-btn sm" onClick={() => setState((x) => ({ inspector: !x.inspector }))} title="Inspector">
          <Icon name="settings" size={15} />
        </button>
      </div>
    </footer>
  );
}

// ------------------------------------------------------------------ phones

export function useIsPhone() {
  const q = '(max-width: 760px)';
  const [phone, setPhone] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

const PHONE_TABS: Mode[] = ['annotate', 'edit', 'sign'];

/** App-style bottom tab bar for phones: Home · Comment · Edit · Sign · More */
export function MobileNav() {
  const s = useStore();
  const tab = activeTab();
  const [more, setMore] = useState(false);
  const home = !tab && s.mode !== 'convert';
  const inMore = !home && !PHONE_TABS.includes(s.mode);
  const moreMode = inMore ? MODES.find((m) => m.id === s.mode) : undefined;
  const go = (m: Mode) => {
    setMore(false);
    if (!tab && m !== 'convert') return void A.openFiles().then(() => activeTab() && setMode(m));
    setMode(m);
  };
  return (
    <>
      <nav className="mobile-nav">
        <button className={`mtab ${home ? 'on' : ''}`} onClick={() => setState({ active: null, mode: s.mode === 'convert' ? 'read' : s.mode })}>
          <Icon name="home" size={22} />
          <span>Home</span>
        </button>
        {PHONE_TABS.map((id) => {
          const m = MODES.find((x) => x.id === id)!;
          return (
            <button key={id} className={`mtab ${!home && s.mode === id ? 'on' : ''}`} onClick={() => go(id)}>
              <Icon name={m.icon} size={22} />
              <span>{m.label}</span>
            </button>
          );
        })}
        <button className={`mtab ${inMore || more ? 'on' : ''}`} onClick={() => setMore(true)}>
          <Icon name={moreMode?.icon ?? 'grid'} size={22} />
          <span>{moreMode?.label ?? 'More'}</span>
        </button>
      </nav>
      {more && (
        <div className="sheet-backdrop" onClick={() => setMore(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grip" />
            <h4>Studios</h4>
            <div className="sheet-grid">
              {MODES.map((m) => (
                <button key={m.id} className={`sheet-item ${!home && s.mode === m.id ? 'on' : ''}`} onClick={() => go(m.id)}>
                  <span className="q-icon">
                    <Icon name={m.icon} size={20} />
                  </span>
                  <b>{m.label}</b>
                </button>
              ))}
            </div>
            <div className="sheet-list">
              <button onClick={() => (setMore(false), A.openFiles())}>
                <Icon name="open" size={18} /> Open file
              </button>
              <button onClick={() => (setMore(false), setState({ palette: true }))}>
                <Icon name="search" size={18} /> Search all actions
              </button>
              <button onClick={() => (setMore(false), openDialog('settings'))}>
                <Icon name="settings" size={18} /> Settings
              </button>
              <button onClick={() => (setMore(false), openDialog('about'))}>
                <Icon name="info" size={18} /> About Vellora
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
