import { activeTab, checkpoint, deleteObjects, getState, notify, openDialog, setProps, setState, setTextProps, updateObject, useStore, type DocTab } from '../store';
import { Icon } from './Icon';
import { listFonts, registerCustomFont } from '../core/fonts';
import { pickFiles } from '../platform';
import type { PdfObject, TextStyle } from '../types';
import { objSummary } from './Sidebar';
import { duplicateSelection } from '../actions';

const STAMPS = ['Approved', 'Rejected', 'Draft', 'Final', 'Confidential', 'Reviewed', 'Received', 'Paid', 'Void', 'For Comment', 'Not Approved', 'Sign Here', 'Witness', 'Urgent', 'Copy'];
const STAMP_COLORS: Record<string, string> = { Approved: '#2f9e44', Paid: '#2f9e44', Final: '#2f9e44', Received: '#1c7ed6', Reviewed: '#1c7ed6', 'For Comment': '#1c7ed6', Rejected: '#e03131', Void: '#e03131', 'Not Approved': '#e03131', Urgent: '#e03131', Confidential: '#c2255c', Draft: '#868e96', Copy: '#868e96', 'Sign Here': '#f08c00', Witness: '#f08c00' };

export async function uploadFont(): Promise<string | null> {
  const [f] = await pickFiles('.ttf,.otf,.woff');
  if (!f) return null;
  const key = await registerCustomFont(f.name.replace(/\.[^.]+$/, ''), f.bytes);
  notify();
  return key;
}

function ColorField({ label, value, onChange, allowNone }: { label: string; value: string | null | undefined; onChange: (v: string | null) => void; allowNone?: boolean }) {
  return (
    <label className="field">
      <span>{label}</span>
      <div className="row gap">
        <input type="color" value={value ?? '#ffffff'} onChange={(e) => onChange(e.target.value)} />
        <input className="input sm mono" value={value ?? 'none'} onChange={(e) => onChange(e.target.value === 'none' ? null : e.target.value)} />
        {allowNone && (
          <button className={`chip ${!value ? 'on' : ''}`} onClick={() => onChange(null)}>
            None
          </button>
        )}
      </div>
    </label>
  );
}

function Range({ label, value, min, max, step = 1, onChange, unit = '' }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; unit?: string }) {
  return (
    <label className="field">
      <span>
        {label} <em>{Number.isInteger(step) ? value : value.toFixed(2)}{unit}</em>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} />
    </label>
  );
}

export function TextStyleEditor({ st, onChange }: { st: TextStyle; onChange: (p: Partial<TextStyle>) => void }) {
  useStore();
  const fonts = listFonts();
  return (
    <div className="group">
      <label className="field">
        <span>Font</span>
        <div className="row gap">
          <select className="input sm" value={st.font} onChange={(e) => onChange({ font: e.target.value as any })} style={{ flex: 1 }}>
            {fonts.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
          <button
            className="mini"
            title="Add a font file (TTF/OTF)"
            onClick={async () => {
              const k = await uploadFont();
              if (k) onChange({ font: k as any });
            }}
          >
            <Icon name="upload" size={13} />
          </button>
        </div>
      </label>
      <div className="row gap">
        <label className="field" style={{ flex: 1 }}>
          <span>Size</span>
          <input className="input sm" type="number" min={2} max={400} step={0.5} value={st.size} onChange={(e) => onChange({ size: Math.max(1, +e.target.value) })} />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span>Line</span>
          <input className="input sm" type="number" min={0.6} max={4} step={0.05} value={st.lineHeight ?? 1.2} onChange={(e) => onChange({ lineHeight: +e.target.value })} />
        </label>
        <label className="field" style={{ flex: 1 }}>
          <span>Tracking</span>
          <input className="input sm" type="number" min={-5} max={30} step={0.1} value={st.letterSpacing ?? 0} onChange={(e) => onChange({ letterSpacing: +e.target.value })} />
        </label>
      </div>
      <div className="row gap seg">
        <button className={`seg-btn ${st.bold ? 'on' : ''}`} onClick={() => onChange({ bold: !st.bold })} title="Bold">
          <Icon name="bold" size={15} />
        </button>
        <button className={`seg-btn ${st.italic ? 'on' : ''}`} onClick={() => onChange({ italic: !st.italic })} title="Italic">
          <Icon name="italic" size={15} />
        </button>
        <button className={`seg-btn ${st.underline ? 'on' : ''}`} onClick={() => onChange({ underline: !st.underline })} title="Underline">
          <Icon name="underline" size={15} />
        </button>
        <button className={`seg-btn ${st.strike ? 'on' : ''}`} onClick={() => onChange({ strike: !st.strike })} title="Strikethrough">
          <Icon name="strikeout" size={15} />
        </button>
        <span className="sep" />
        {(['left', 'center', 'right'] as const).map((a) => (
          <button key={a} className={`seg-btn ${(st.align ?? 'left') === a ? 'on' : ''}`} onClick={() => onChange({ align: a })} title={`Align ${a}`}>
            <Icon name={a === 'left' ? 'alignL' : a === 'center' ? 'alignC' : 'alignR'} size={15} />
          </button>
        ))}
      </div>
      <ColorField label="Text colour" value={st.color} onChange={(v) => onChange({ color: v ?? '#000000' })} />
      <ColorField label="Background" value={st.bg ?? null} allowNone onChange={(v) => onChange({ bg: v })} />
    </div>
  );
}

function ObjectEditor({ tab, o }: { tab: DocTab; o: PdfObject }) {
  const up = (p: Partial<PdfObject> | any, label = 'Edit') => updateObject(o.id, p, true, label);
  const any = o as any;
  const zorder = (front: boolean) => {
    checkpoint(tab, front ? 'Bring to front' : 'Send to back');
    const rest = tab.objects.filter((x) => x.id !== o.id);
    tab.objects = front ? [...rest, o] : [o, ...rest];
    notify();
  };
  return (
    <>
      <div className="insp-head">
        <b>{o.type === 'textedit' ? 'Edited text' : o.type[0].toUpperCase() + o.type.slice(1)}</b>
        <small>
          p.{o.page + 1} · {o.author} · {o.created ? new Date(o.created).toLocaleString() : ''}
        </small>
      </div>

      {(o.type === 'text' || o.type === 'callout') && (
        <>
          <label className="field">
            <span>Text</span>
            <textarea className="input" rows={3} value={o.text} onChange={(e) => updateObject(o.id, { text: e.target.value } as any, false)} onBlur={() => checkpoint(tab, 'Edit text')} />
          </label>
          <TextStyleEditor st={o.style} onChange={(p) => up({ style: { ...o.style, ...p } }, 'Text style')} />
          <ColorField label="Border" value={o.border ?? null} allowNone onChange={(v) => up({ border: v })} />
        </>
      )}

      {o.type === 'textedit' && (
        <>
          <div className="note-box">
            Original: <q>{o.original}</q>
          </div>
          <label className="field">
            <span>Replacement text</span>
            <textarea className="input" rows={2} value={o.text} onChange={(e) => updateObject(o.id, { text: e.target.value } as any, false)} onBlur={() => checkpoint(tab, 'Edit text')} />
          </label>
          <TextStyleEditor st={o.style} onChange={(p) => up({ style: { ...o.style, ...p } }, 'Text style')} />
          <ColorField label="Cover colour (matches page background)" value={o.coverColor} onChange={(v) => up({ coverColor: v ?? '#ffffff' })} />
          <button className="btn sm" onClick={() => up({ text: o.original, style: { ...o.style } }, 'Revert text')}>
            Revert to original
          </button>
        </>
      )}

      {o.type === 'note' && (
        <>
          <label className="field">
            <span>Note</span>
            <textarea className="input" rows={5} autoFocus value={o.text} onChange={(e) => updateObject(o.id, { text: e.target.value } as any, false)} onBlur={() => checkpoint(tab, 'Edit note')} />
          </label>
          <label className="field">
            <span>Icon</span>
            <select className="input sm" value={o.icon} onChange={(e) => up({ icon: e.target.value })}>
              {['Comment', 'Note', 'Key', 'Help', 'Insert', 'Paragraph'].map((i) => (
                <option key={i}>{i}</option>
              ))}
            </select>
          </label>
          <ColorField label="Colour" value={o.color} onChange={(v) => up({ color: v })} />
        </>
      )}

      {'stroke' in o && (
        <div className="group">
          <ColorField label="Stroke" value={any.stroke} onChange={(v) => up({ stroke: v ?? '#000' })} />
          {'fill' in o && <ColorField label="Fill" value={any.fill} allowNone onChange={(v) => up({ fill: v })} />}
          <Range label="Line width" value={any.width} min={0.5} max={24} step={0.5} onChange={(v) => up({ width: v })} unit="pt" />
          <Range label="Opacity" value={any.opacity} min={0.05} max={1} step={0.05} onChange={(v) => up({ opacity: v })} />
          <label className="chk">
            <input type="checkbox" checked={!!any.dash} onChange={(e) => up({ dash: e.target.checked })} /> Dashed
          </label>
        </div>
      )}

      {(o.type === 'ink' || o.type === 'highlight' || o.type === 'underline' || o.type === 'strikeout' || o.type === 'squiggly') && (
        <div className="group">
          <ColorField label="Colour" value={any.color} onChange={(v) => up({ color: v })} />
          {o.type === 'ink' && <Range label="Width" value={o.width} min={0.5} max={40} step={0.5} onChange={(v) => up({ width: v })} unit="pt" />}
          <Range label="Opacity" value={any.opacity} min={0.05} max={1} step={0.05} onChange={(v) => up({ opacity: v })} />
        </div>
      )}

      {o.type === 'stamp' && (
        <div className="group">
          <label className="field">
            <span>Label</span>
            <input className="input sm" value={o.label} onChange={(e) => up({ label: e.target.value })} />
          </label>
          <label className="field">
            <span>Sub-line</span>
            <input className="input sm" value={o.sub ?? ''} onChange={(e) => up({ sub: e.target.value })} />
          </label>
          <ColorField label="Colour" value={o.color} onChange={(v) => up({ color: v })} />
        </div>
      )}

      {(o.type === 'image' || o.type === 'signature') && <Range label="Opacity" value={o.opacity} min={0.05} max={1} step={0.05} onChange={(v) => up({ opacity: v })} />}

      {o.type === 'link' && (
        <div className="group">
          <label className="field">
            <span>Web address</span>
            <input className="input sm" placeholder="https://…" value={o.url ?? ''} onChange={(e) => up({ url: e.target.value, toPage: undefined })} />
          </label>
          <label className="field">
            <span>…or go to page</span>
            <input className="input sm" type="number" min={1} max={tab.pages.length} value={o.toPage != null ? o.toPage + 1 : ''} onChange={(e) => up({ toPage: e.target.value ? +e.target.value - 1 : undefined, url: '' })} />
          </label>
        </div>
      )}

      {o.type === 'whiteout' && <ColorField label="Fill" value={o.color} onChange={(v) => up({ color: v ?? '#fff' })} />}

      {o.type === 'redact' && (
        <div className="group">
          <ColorField label="Fill" value={o.fill} onChange={(v) => up({ fill: v ?? '#000' })} />
          <label className="field">
            <span>Overlay text</span>
            <input className="input sm" placeholder="e.g. REDACTED, (b)(6)" value={o.overlayText ?? ''} onChange={(e) => up({ overlayText: e.target.value })} />
          </label>
        </div>
      )}

      {o.type === 'field' && (
        <div className="group">
          <label className="field">
            <span>Field name</span>
            <input className="input sm" value={o.name} onChange={(e) => up({ name: e.target.value.replace(/[.]/g, '_') })} />
          </label>
          {o.kind === 'radio' && (
            <label className="field">
              <span>Radio group</span>
              <input className="input sm" value={o.group ?? ''} onChange={(e) => up({ group: e.target.value })} />
            </label>
          )}
          {o.kind === 'dropdown' && (
            <label className="field">
              <span>Options (one per line)</span>
              <textarea className="input" rows={4} value={(o.options ?? []).join('\n')} onChange={(e) => up({ options: e.target.value.split('\n').filter(Boolean) })} />
            </label>
          )}
          {(o.kind === 'text' || o.kind === 'multiline' || o.kind === 'date') && (
            <label className="field">
              <span>Default value</span>
              <input className="input sm" value={o.value ?? ''} onChange={(e) => up({ value: e.target.value })} />
            </label>
          )}
          <label className="field">
            <span>Font size (0 = auto)</span>
            <input className="input sm" type="number" min={0} max={72} value={o.fontSize ?? 0} onChange={(e) => up({ fontSize: +e.target.value || undefined })} />
          </label>
          <label className="chk">
            <input type="checkbox" checked={!!o.required} onChange={(e) => up({ required: e.target.checked })} /> Required
          </label>
        </div>
      )}

      {o.type !== 'note' && o.type !== 'textedit' && o.type !== 'field' && (
        <label className="field">
          <span>Comment</span>
          <textarea className="input" rows={2} placeholder="Add a comment…" value={o.comment ?? ''} onChange={(e) => updateObject(o.id, { comment: e.target.value }, false)} onBlur={() => checkpoint(tab, 'Comment')} />
        </label>
      )}

      <div className="row gap wrap insp-actions">
        <button className="mini" title="Bring to front" onClick={() => zorder(true)}>
          <Icon name="bringFront" size={14} />
        </button>
        <button className="mini" title="Send to back" onClick={() => zorder(false)}>
          <Icon name="sendBack" size={14} />
        </button>
        <button className="mini" title="Duplicate" onClick={duplicateSelection}>
          <Icon name="copy" size={14} />
        </button>
        <button className={`mini ${o.locked ? 'on' : ''}`} title={o.locked ? 'Unlock' : 'Lock'} onClick={() => up({ locked: !o.locked })}>
          <Icon name={o.locked ? 'lock' : 'unlock'} size={14} />
        </button>
        <button className="mini danger" title="Delete" onClick={() => deleteObjects([o.id])}>
          <Icon name="trash" size={14} />
        </button>
      </div>
    </>
  );
}

function ToolDefaults() {
  const s = useStore();
  const P = s.props;
  const t = s.tool;
  const textTools = ['text', 'callout', 'addText', 'date'];
  const strokeTools = ['ink', 'rect', 'ellipse', 'line', 'arrow', 'polygon', 'cloud', 'measure', 'area', 'checkmark', 'crossmark', 'dot'];
  return (
    <>
      <div className="insp-head">
        <b>Tool settings</b>
        <small>Defaults for new items</small>
      </div>
      {textTools.includes(t) && <TextStyleEditor st={P.text} onChange={setTextProps} />}
      {strokeTools.includes(t) && (
        <div className="group">
          <ColorField label="Colour" value={P.color} onChange={(v) => setProps({ color: v ?? '#000' })} />
          {['rect', 'ellipse', 'polygon', 'cloud'].includes(t) && <ColorField label="Fill" value={P.fill} allowNone onChange={(v) => setProps({ fill: v })} />}
          <Range label="Width" value={P.width} min={0.5} max={24} step={0.5} onChange={(v) => setProps({ width: v })} unit="pt" />
          <Range label="Opacity" value={P.opacity} min={0.05} max={1} step={0.05} onChange={(v) => setProps({ opacity: v })} />
          <label className="chk">
            <input type="checkbox" checked={P.dash} onChange={(e) => setProps({ dash: e.target.checked })} /> Dashed
          </label>
        </div>
      )}
      {t === 'marker' && <ColorField label="Marker colour" value={P.markerColor} onChange={(v) => setProps({ markerColor: v ?? '#ffd43b' })} />}
      {t === 'highlight' && <ColorField label="Highlight colour" value={P.highlight} onChange={(v) => setProps({ highlight: v ?? '#ffd43b' })} />}
      {['underline', 'strikeout', 'squiggly'].includes(t) && <ColorField label="Colour" value={P.color} onChange={(v) => setProps({ color: v ?? '#e5484d' })} />}
      {t === 'redact' && <ColorField label="Redaction fill" value={P.redactFill} onChange={(v) => setProps({ redactFill: v ?? '#000' })} />}
      {(t === 'measure' || t === 'area') && (
        <div className="group">
          <label className="field">
            <span>Units</span>
            <select className="input sm" value={s.measure.unit} onChange={(e) => setState({ measure: { ...s.measure, unit: e.target.value } })}>
              <option value="in">inches</option>
              <option value="cm">centimetres</option>
              <option value="mm">millimetres</option>
              <option value="pt">points</option>
              <option value="ft">feet (scaled)</option>
              <option value="m">metres (scaled)</option>
            </select>
          </label>
          <label className="field">
            <span>Scale: 1 inch on paper = </span>
            <input className="input sm" type="number" value={s.measure.scale} onChange={(e) => setState({ measure: { ...s.measure, scale: +e.target.value || 1 } })} />
          </label>
        </div>
      )}
      {t === 'stamp' && (
        <div className="stamp-grid">
          {STAMPS.map((l) => (
            <button key={l} className={`stamp-pick ${P.stampLabel === l ? 'on' : ''}`} style={{ color: STAMP_COLORS[l], borderColor: STAMP_COLORS[l] }} onClick={() => setProps({ stampLabel: l, stampColor: STAMP_COLORS[l] })}>
              {l.toUpperCase()}
            </button>
          ))}
          <input className="input sm" placeholder="Custom stamp text" onKeyDown={(e) => e.key === 'Enter' && setProps({ stampLabel: (e.target as HTMLInputElement).value || 'Custom' })} />
          <ColorField label="Custom colour" value={P.stampColor} onChange={(v) => setProps({ stampColor: v ?? '#c2255c' })} />
        </div>
      )}
      {(t === 'signature' || t === 'initials') && (
        <button className="btn sm" onClick={() => openDialog('signature', { kind: t })}>
          <Icon name="sign" size={15} /> Create / choose {t}
        </button>
      )}
      {t === 'select' && <DocInfo />}
    </>
  );
}

function DocInfo() {
  const tab = activeTab();
  if (!tab) return null;
  const counts = tab.objects.reduce<Record<string, number>>((m, o) => ((m[o.type] = (m[o.type] ?? 0) + 1), m), {});
  return (
    <div className="group doc-info">
      <div className="kv">
        <span>Pages</span>
        <b>{tab.pages.length}</b>
      </div>
      <div className="kv">
        <span>Page size</span>
        <b>
          {(tab.pages[tab.currentPage].width / 72).toFixed(2)} × {(tab.pages[tab.currentPage].height / 72).toFixed(2)} in
        </b>
      </div>
      <div className="kv">
        <span>Size</span>
        <b>{(tab.bytes.length / 1024).toFixed(0)} KB</b>
      </div>
      {tab.pdfVersion && (
        <div className="kv">
          <span>PDF version</span>
          <b>{tab.pdfVersion}</b>
        </div>
      )}
      <div className="kv">
        <span>Form fields</span>
        <b>{new Set(tab.widgets.map((w) => w.name)).size}</b>
      </div>
      <div className="kv">
        <span>Security</span>
        <b>{tab.security ? 'Password' : 'None'}</b>
      </div>
      {Object.entries(counts).map(([k, v]) => (
        <div className="kv" key={k}>
          <span>{k}</span>
          <b>{v}</b>
        </div>
      ))}
      <button className="btn sm" onClick={() => openDialog('properties')}>
        <Icon name="info" size={14} /> Properties & metadata
      </button>
    </div>
  );
}

export function Inspector() {
  const s = useStore();
  const tab = activeTab();
  if (!s.inspector || !tab || s.mode === 'organize' || s.mode === 'convert') return null;
  const sel = tab.objects.filter((o) => s.selection.includes(o.id));
  return (
    <aside className="inspector">
      {sel.length === 1 ? (
        <ObjectEditor key={sel[0].id} tab={tab} o={sel[0]} />
      ) : sel.length > 1 ? (
        <>
          <div className="insp-head">
            <b>{sel.length} items selected</b>
          </div>
          <div className="multi-list">
            {sel.map((o) => (
              <div key={o.id} className="kv">
                <span>{o.type}</span>
                <small>{objSummary(o).slice(0, 30)}</small>
              </div>
            ))}
          </div>
          <div className="row gap">
            <button className="btn sm" onClick={duplicateSelection}>
              Duplicate
            </button>
            <button className="btn sm danger" onClick={() => deleteObjects(getState().selection)}>
              Delete
            </button>
          </div>
        </>
      ) : (
        <ToolDefaults />
      )}
    </aside>
  );
}
