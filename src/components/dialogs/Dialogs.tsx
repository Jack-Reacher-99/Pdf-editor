import { useEffect, useMemo, useState } from 'react';
import {
  activeTab,
  applyOp,
  busy,
  checkpoint,
  closeDialog,
  getState,
  notify,
  openDocument,
  replaceBytes,
  resolvePassword,
  setState,
  toast,
  useStore,
  type DocTab,
} from '../../store';
import { Modal, Field } from './Modal';
import { Icon } from '../Icon';
import { SignatureDialog } from './SignatureDialog';
import { TextStyleEditor } from '../Inspector';
import { fmtKeys } from '../CommandPalette';
import * as ops from '../../core/pageops';
import { EXPORT_FORMATS, exportPdf, fileToPdf, IMPORTABLE, type ExportFormat } from '../../core/convert';
import { OCR_LANGS, ocrPdf } from '../../core/ocr';
import { comparePdfs, type PageDiff } from '../../core/compare';
import { pickFiles, saveBytes, platformName, type OpenedFile } from '../../platform';
import { baseName, commands, goToPage, produceBytes } from '../../actions';
import { getPageText, searchPage } from '../../core/text';
import { uid } from '../../core/geom';
import { listFonts } from '../../core/fonts';
import { defaultText } from '../../store';
import type { DocMeta, TextStyle } from '../../types';

// ------------------------------------------------------------------ helpers

function usePageRange(tab: DocTab | null) {
  const [kind, setKind] = useState<'all' | 'current' | 'selected' | 'custom'>('all');
  const [spec, setSpec] = useState('');
  const n = tab?.pages.length ?? 0;
  const pages = useMemo(() => {
    if (!tab) return [];
    if (kind === 'current') return [tab.currentPage];
    if (kind === 'selected') return getState().pageSel.length ? [...getState().pageSel].sort((a, b) => a - b) : [tab.currentPage];
    if (kind === 'custom') return ops.parseRanges(spec, n).flat();
    return Array.from({ length: n }, (_, i) => i);
  }, [kind, spec, tab, n]);
  const ui = (
    <Field label="Pages">
      <div className="row gap wrap">
        {(['all', 'current', 'selected', 'custom'] as const).map((k) => (
          <button key={k} type="button" className={`chip ${kind === k ? 'on' : ''}`} onClick={() => setKind(k)}>
            {k === 'all' ? `All (${n})` : k[0].toUpperCase() + k.slice(1)}
          </button>
        ))}
        {kind === 'custom' && <input className="input sm" placeholder="e.g. 1-3, 5, 8-" value={spec} onChange={(e) => setSpec(e.target.value)} />}
      </div>
    </Field>
  );
  return { pages, ui };
}

const POSITIONS: ops.Position[] = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];
function PositionGrid({ value, onChange }: { value: ops.Position; onChange: (p: ops.Position) => void }) {
  return (
    <div className="pos-grid">
      {POSITIONS.map((p) => (
        <button key={p} type="button" className={value === p ? 'on' : ''} onClick={() => onChange(p)} />
      ))}
    </div>
  );
}

function Foot({ onOk, ok = 'Apply', disabled }: { onOk: () => void; ok?: string; disabled?: boolean }) {
  return (
    <div className="modal-foot">
      <span className="grow" />
      <button className="btn" onClick={closeDialog}>
        Cancel
      </button>
      <button className="btn primary" onClick={onOk} disabled={disabled}>
        {ok}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ dialogs

function PasswordDialog() {
  const s = useStore();
  const [pw, setPw] = useState('');
  const d = s.dialog!.data;
  return (
    <Modal title="Password required" icon="lock" onClose={() => resolvePassword(null)}>
      <p>
        <b>{d.name}</b> is protected. Enter the password to open it.
      </p>
      {d.incorrect && <p className="err">Incorrect password — try again.</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          resolvePassword(pw);
        }}
      >
        <input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} />
        <div className="modal-foot">
          <span className="grow" />
          <button type="button" className="btn" onClick={() => resolvePassword(null)}>
            Cancel
          </button>
          <button className="btn primary">Open</button>
        </div>
      </form>
    </Modal>
  );
}

function GotoDialog() {
  const tab = activeTab()!;
  const [v, setV] = useState(String(tab.currentPage + 1));
  return (
    <Modal title="Go to page" icon="pages" onClose={closeDialog}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          goToPage(+v - 1);
          closeDialog();
        }}
      >
        <input className="input" type="number" min={1} max={tab.pages.length} autoFocus value={v} onChange={(e) => setV(e.target.value)} />
        <div className="modal-foot">
          <span className="grow" />
          <button className="btn primary">Go</button>
        </div>
      </form>
    </Modal>
  );
}

function ExportDialog() {
  const s = useStore();
  const tab = activeTab()!;
  const [fmt, setFmt] = useState<ExportFormat>(s.dialog?.data?.format ?? 'docx');
  const [dpi, setDpi] = useState(150);
  const [quality, setQuality] = useState(0.9);
  const [docxMode, setDocxMode] = useState<'flow' | 'exact'>('flow');
  const [pptxMode, setPptxMode] = useState<'picture' | 'text'>('picture');
  const [oneSheet, setOneSheet] = useState(false);
  const [withEdits, setWithEdits] = useState(true);
  const range = usePageRange(tab);
  const run = async () => {
    closeDialog();
    await busy('Converting', async (progress) => {
      const src = withEdits ? await produceBytes(tab, { noSecurity: true }) : tab.bytes;
      const r = await exportPdf(src, fmt, { pages: range.pages, dpi, quality, docxMode, pptxMode, xlsxOneSheet: oneSheet }, progress);
      await saveBytes(`${baseName(tab.name)}.${r.ext}`, r.blob);
      toast(`Exported ${EXPORT_FORMATS.find((f) => f.id === fmt)?.label}`, 'ok');
    });
  };
  const isImg = ['png', 'jpg', 'webp', 'svg'].includes(fmt);
  return (
    <Modal title="Export / convert" icon="export" wide onClose={closeDialog}>
      <div className="fmt-pick">
        {EXPORT_FORMATS.map((f) => (
          <button key={f.id} className={`chip ${fmt === f.id ? 'on' : ''}`} onClick={() => setFmt(f.id)}>
            {f.label}
          </button>
        ))}
      </div>
      {range.ui}
      {fmt === 'docx' && (
        <Field label="Word layout" hint="Flowing keeps text editable with fonts, sizes, bold/italic and headings. Exact reproduces every page pixel-perfectly as an image.">
          <div className="row gap">
            <button className={`chip ${docxMode === 'flow' ? 'on' : ''}`} onClick={() => setDocxMode('flow')}>
              Flowing, editable text
            </button>
            <button className={`chip ${docxMode === 'exact' ? 'on' : ''}`} onClick={() => setDocxMode('exact')}>
              Exact page layout
            </button>
          </div>
        </Field>
      )}
      {fmt === 'pptx' && (
        <Field label="Slides">
          <div className="row gap">
            <button className={`chip ${pptxMode === 'picture' ? 'on' : ''}`} onClick={() => setPptxMode('picture')}>
              Page pictures (+ text in notes)
            </button>
            <button className={`chip ${pptxMode === 'text' ? 'on' : ''}`} onClick={() => setPptxMode('text')}>
              Editable text boxes
            </button>
          </div>
        </Field>
      )}
      {fmt === 'xlsx' && (
        <label className="chk">
          <input type="checkbox" checked={oneSheet} onChange={(e) => setOneSheet(e.target.checked)} /> Put all pages on one worksheet
        </label>
      )}
      {(isImg || (fmt === 'docx' && docxMode === 'exact') || (fmt === 'pptx' && pptxMode === 'picture')) && (
        <div className="row gap">
          <Field label={`Resolution: ${dpi} DPI`}>
            <input type="range" min={72} max={600} step={6} value={dpi} onChange={(e) => setDpi(+e.target.value)} />
          </Field>
          {(fmt === 'jpg' || fmt === 'webp') && (
            <Field label={`Quality: ${Math.round(quality * 100)}%`}>
              <input type="range" min={0.3} max={1} step={0.05} value={quality} onChange={(e) => setQuality(+e.target.value)} />
            </Field>
          )}
        </div>
      )}
      <label className="chk">
        <input type="checkbox" checked={withEdits} onChange={(e) => setWithEdits(e.target.checked)} /> Include my annotations, edits and form data
      </label>
      <Foot onOk={run} ok="Convert & save" disabled={!range.pages.length} />
    </Modal>
  );
}

function CreateDialog() {
  const s = useStore();
  const [files, setFiles] = useState<OpenedFile[]>([]);
  const [paper, setPaper] = useState<keyof typeof ops.PAPER>('A4');
  const [family, setFamily] = useState<'Helvetica' | 'Times' | 'Courier'>('Helvetica');
  const [base, setBase] = useState(11);
  const [merge, setMerge] = useState(true);
  const accept = s.dialog?.data?.images ? '.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg' : IMPORTABLE;
  const add = async () => setFiles([...files, ...(await pickFiles(accept, true))]);
  useEffect(() => {
    add();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const move = (i: number, d: number) => {
    const f = [...files];
    const [x] = f.splice(i, 1);
    f.splice(Math.max(0, Math.min(f.length, i + d)), 0, x);
    setFiles(f);
  };
  const run = async () => {
    closeDialog();
    await busy('Creating PDF', async (progress) => {
      const parts: Uint8Array[] = [];
      const allImages = files.every((f) => /\.(png|jpe?g|webp|gif|bmp|svg)$/i.test(f.name));
      if (allImages && merge) {
        parts.push(await ops.imagesToPdf(files.map((f) => ({ bytes: f.bytes, type: 'image/' + (f.name.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg').replace('svg', 'svg+xml')) })), paper));
      } else {
        for (const [k, f] of files.entries()) {
          parts.push(await fileToPdf(f.name, f.bytes, { paper, margin: 56, family, baseSize: base }));
          progress((k + 1) / files.length);
        }
      }
      if (merge || parts.length === 1) {
        const out = parts.length === 1 ? parts[0] : await ops.mergePdfs(parts);
        const t = await openDocument(files.length === 1 ? baseName(files[0].name) + '.pdf' : 'Combined.pdf', out);
        if (t) t.dirty = true;
      } else for (const [k, p] of parts.entries()) await openDocument(baseName(files[k].name) + '.pdf', p);
      toast('PDF created', 'ok');
    });
  };
  return (
    <Modal title="Create PDF" icon="plus" wide onClose={closeDialog}>
      <div className="file-list">
        {files.map((f, i) => (
          <div key={i} className="file-row">
            <Icon name="file" size={15} />
            <span>{f.name}</span>
            <small>{(f.bytes.length / 1024).toFixed(0)} KB</small>
            <button className="mini" onClick={() => move(i, -1)}>
              <Icon name="chevronU" size={12} />
            </button>
            <button className="mini" onClick={() => move(i, 1)}>
              <Icon name="chevronD" size={12} />
            </button>
            <button className="mini" onClick={() => setFiles(files.filter((_, k) => k !== i))}>
              <Icon name="close" size={12} />
            </button>
          </div>
        ))}
        <button className="btn sm" onClick={add}>
          <Icon name="plus" size={14} /> Add files
        </button>
      </div>
      <div className="row gap wrap">
        <Field label="Paper">
          <select className="input sm" value={paper} onChange={(e) => setPaper(e.target.value as any)}>
            {Object.keys(ops.PAPER).map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </Field>
        <Field label="Text font">
          <select className="input sm" value={family} onChange={(e) => setFamily(e.target.value as any)}>
            <option>Helvetica</option>
            <option>Times</option>
            <option>Courier</option>
          </select>
        </Field>
        <Field label="Base size">
          <input className="input sm" type="number" min={6} max={24} value={base} onChange={(e) => setBase(+e.target.value)} />
        </Field>
      </div>
      <label className="chk">
        <input type="checkbox" checked={merge} onChange={(e) => setMerge(e.target.checked)} /> Combine everything into one PDF
      </label>
      <Foot onOk={run} ok="Create" disabled={!files.length} />
    </Modal>
  );
}

function WatermarkDialog() {
  const tab = activeTab()!;
  const range = usePageRange(tab);
  const [kind, setKind] = useState<'text' | 'image'>('text');
  const [text, setText] = useState('CONFIDENTIAL');
  const [image, setImage] = useState<string | undefined>();
  const [style, setStyle] = useState<TextStyle>({ ...defaultText, size: 64, color: '#c92a2a', bold: true, font: 'Helvetica' });
  const [opacity, setOpacity] = useState(0.18);
  const [rotation, setRotation] = useState(45);
  const [position, setPosition] = useState<ops.Position>('mc');
  const [scale, setScale] = useState(0.5);
  const [behind, setBehind] = useState(false);
  const [tile, setTile] = useState(false);
  const run = async () => {
    closeDialog();
    await busy('Adding watermark', async () => {
      const out = await ops.addWatermark(tab.bytes, { kind, text, image, style, opacity, rotation, position, scale, behind, pages: range.pages, tile });
      await replaceBytes(tab, 'Watermark', out);
      toast('Watermark added', 'ok');
    });
  };
  return (
    <Modal title="Watermark" icon="watermark" wide onClose={closeDialog}>
      <div className="row gap">
        <button className={`chip ${kind === 'text' ? 'on' : ''}`} onClick={() => setKind('text')}>
          Text
        </button>
        <button className={`chip ${kind === 'image' ? 'on' : ''}`} onClick={() => setKind('image')}>
          Image / logo
        </button>
      </div>
      <div className="split-2">
        <div>
          {kind === 'text' ? (
            <>
              <Field label="Text">
                <input className="input" value={text} onChange={(e) => setText(e.target.value)} />
              </Field>
              <TextStyleEditor st={style} onChange={(p) => setStyle({ ...style, ...p })} />
            </>
          ) : (
            <>
              <button
                className="btn"
                onClick={async () => {
                  const [f] = await pickFiles('.png,.jpg,.jpeg');
                  if (!f) return;
                  const blob = new Blob([f.bytes.slice()], { type: /\.png$/i.test(f.name) ? 'image/png' : 'image/jpeg' });
                  const r = new FileReader();
                  r.onload = () => setImage(String(r.result));
                  r.readAsDataURL(blob);
                }}
              >
                <Icon name="upload" size={15} /> Choose image
              </button>
              {image && <img src={image} className="wm-preview" alt="" />}
              <Field label={`Width: ${Math.round(scale * 100)}% of page`}>
                <input type="range" min={0.05} max={1} step={0.05} value={scale} onChange={(e) => setScale(+e.target.value)} />
              </Field>
            </>
          )}
        </div>
        <div>
          <Field label={`Opacity ${Math.round(opacity * 100)}%`}>
            <input type="range" min={0.03} max={1} step={0.01} value={opacity} onChange={(e) => setOpacity(+e.target.value)} />
          </Field>
          <Field label={`Rotation ${rotation}°`}>
            <input type="range" min={-90} max={90} step={1} value={rotation} onChange={(e) => setRotation(+e.target.value)} />
          </Field>
          <Field label="Position">
            <PositionGrid value={position} onChange={setPosition} />
          </Field>
          <label className="chk">
            <input type="checkbox" checked={tile} onChange={(e) => setTile(e.target.checked)} /> Tile across the page
          </label>
          <label className="chk">
            <input type="checkbox" checked={behind} onChange={(e) => setBehind(e.target.checked)} /> Place behind page content
          </label>
          {range.ui}
        </div>
      </div>
      <Foot onOk={run} disabled={kind === 'image' && !image} />
    </Modal>
  );
}

function HeaderFooterDialog() {
  const tab = activeTab()!;
  const range = usePageRange(tab);
  const [slots, setSlots] = useState<ops.HeaderFooterOpts['slots']>({ bc: 'Page {page} of {pages}' });
  const [style, setStyle] = useState<TextStyle>({ ...defaultText, size: 10, color: '#444444' });
  const [margin, setMargin] = useState(28);
  const [start, setStart] = useState(1);
  const slot = (k: keyof ops.HeaderFooterOpts['slots'], label: string) => (
    <input className="input sm" placeholder={label} value={slots[k] ?? ''} onChange={(e) => setSlots({ ...slots, [k]: e.target.value })} />
  );
  const run = async () => {
    closeDialog();
    await busy('Adding header & footer', async () => {
      const out = await ops.addHeaderFooter(tab.bytes, { slots, style, margin, startNumber: start, pages: range.pages, fileName: tab.name });
      await replaceBytes(tab, 'Header & footer', out);
    });
  };
  return (
    <Modal title="Header, footer & page numbers" icon="header" wide onClose={closeDialog}>
      <p className="hint">
        Tokens: <code>{'{page}'}</code> <code>{'{pages}'}</code> <code>{'{roman}'}</code> <code>{'{date}'}</code> <code>{'{time}'}</code> <code>{'{file}'}</code>
      </p>
      <div className="hf-grid">
        <b>Header</b>
        {slot('tl', 'Left')}
        {slot('tc', 'Centre')}
        {slot('tr', 'Right')}
        <b>Footer</b>
        {slot('bl', 'Left')}
        {slot('bc', 'Centre')}
        {slot('br', 'Right')}
      </div>
      <div className="row gap wrap">
        {[
          ['Page 1', { bc: '{page}' }],
          ['Page 1 of N', { bc: 'Page {page} of {pages}' }],
          ['Roman', { bc: '{roman}' }],
          ['Right: n / N', { br: '{page} / {pages}' }],
          ['File + date', { tl: '{file}', tr: '{date}', bc: '{page}' }],
        ].map(([l, v]) => (
          <button key={l as string} className="chip" onClick={() => setSlots(v as any)}>
            {l as string}
          </button>
        ))}
      </div>
      <div className="split-2">
        <TextStyleEditor st={style} onChange={(p) => setStyle({ ...style, ...p })} />
        <div>
          <Field label="Margin (pt)">
            <input className="input sm" type="number" value={margin} onChange={(e) => setMargin(+e.target.value)} />
          </Field>
          <Field label="Start numbering at">
            <input className="input sm" type="number" value={start} onChange={(e) => setStart(+e.target.value)} />
          </Field>
          {range.ui}
        </div>
      </div>
      <Foot onOk={run} />
    </Modal>
  );
}

function BatesDialog() {
  const tab = activeTab()!;
  const [prefix, setPrefix] = useState('ABC');
  const [start, setStart] = useState(1);
  const [digits, setDigits] = useState(6);
  const [suffix, setSuffix] = useState('');
  const [pos, setPos] = useState<ops.Position>('br');
  const [style, setStyle] = useState<TextStyle>({ ...defaultText, size: 9, color: '#000000', bold: true });
  return (
    <Modal title="Bates numbering" icon="hash" onClose={closeDialog}>
      <div className="row gap">
        <Field label="Prefix">
          <input className="input sm" value={prefix} onChange={(e) => setPrefix(e.target.value)} />
        </Field>
        <Field label="Start">
          <input className="input sm" type="number" value={start} onChange={(e) => setStart(+e.target.value)} />
        </Field>
        <Field label="Digits">
          <input className="input sm" type="number" min={1} max={12} value={digits} onChange={(e) => setDigits(+e.target.value)} />
        </Field>
        <Field label="Suffix">
          <input className="input sm" value={suffix} onChange={(e) => setSuffix(e.target.value)} />
        </Field>
      </div>
      <p className="hint">
        Preview: <b>{`${prefix}${String(start).padStart(digits, '0')}${suffix}`}</b>
      </p>
      <Field label="Position">
        <PositionGrid value={pos} onChange={setPos} />
      </Field>
      <TextStyleEditor st={style} onChange={(p) => setStyle({ ...style, ...p })} />
      <Foot
        onOk={async () => {
          closeDialog();
          await busy('Bates numbering', async () => replaceBytes(tab, 'Bates numbering', await ops.addBates(tab.bytes, prefix, start, digits, suffix, pos, style)));
        }}
      />
    </Modal>
  );
}

function BackgroundDialog() {
  const tab = activeTab()!;
  const range = usePageRange(tab);
  const [color, setColor] = useState('#fff8e7');
  const [op, setOp] = useState(1);
  return (
    <Modal title="Page background" icon="palette" onClose={closeDialog}>
      <div className="row gap">
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        {['#fff8e7', '#eef6ff', '#f1fff2', '#f7f0ff', '#1e1e24'].map((c) => (
          <button key={c} className={`swatch ${color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} />
        ))}
      </div>
      <Field label={`Opacity ${Math.round(op * 100)}%`}>
        <input type="range" min={0.05} max={1} step={0.05} value={op} onChange={(e) => setOp(+e.target.value)} />
      </Field>
      {range.ui}
      <Foot
        onOk={async () => {
          closeDialog();
          await busy('Background', async () => replaceBytes(tab, 'Background', await ops.addBackground(tab.bytes, color, range.pages, op)));
        }}
      />
    </Modal>
  );
}

function CropDialog() {
  const s = useStore();
  const tab = activeTab()!;
  const pg = tab.pages[s.dialog?.data?.page ?? tab.currentPage];
  const init = s.dialog?.data?.rect ?? { x: 36, y: 36, w: pg.width - 72, h: pg.height - 72 };
  const [m, setM] = useState({ top: Math.round(init.y), left: Math.round(init.x), right: Math.round(pg.width - init.x - init.w), bottom: Math.round(pg.height - init.y - init.h) });
  const range = usePageRange(tab);
  const [media, setMedia] = useState(false);
  const run = async () => {
    closeDialog();
    const r = { x: m.left, y: m.top, w: pg.width - m.left - m.right, h: pg.height - m.top - m.bottom };
    await busy('Cropping', async () => applyOp(tab, 'Crop', await ops.cropPages(tab.bytes, range.pages, r, media)));
  };
  return (
    <Modal title="Crop pages" icon="crop" onClose={closeDialog}>
      <p className="hint">Margins in points (72 pt = 1 inch). Tip: use the Crop tool in the Edit studio to drag the area.</p>
      <div className="crop-grid">
        {(['top', 'left', 'right', 'bottom'] as const).map((k) => (
          <Field key={k} label={k[0].toUpperCase() + k.slice(1)}>
            <input className="input sm" type="number" min={0} value={m[k]} onChange={(e) => setM({ ...m, [k]: Math.max(0, +e.target.value) })} />
          </Field>
        ))}
      </div>
      {range.ui}
      <label className="chk">
        <input type="checkbox" checked={media} onChange={(e) => setMedia(e.target.checked)} /> Also shrink the media box (permanently discard outside area)
      </label>
      <Foot onOk={run} ok="Crop" />
    </Modal>
  );
}

function ResizeDialog() {
  const tab = activeTab()!;
  const range = usePageRange(tab);
  const [paper, setPaper] = useState<keyof typeof ops.PAPER>('A4');
  const [fit, setFit] = useState<'scale' | 'canvas'>('scale');
  return (
    <Modal title="Resize pages" icon="fitPage" onClose={closeDialog}>
      <Field label="Paper size">
        <div className="row gap wrap">
          {Object.keys(ops.PAPER).map((p) => (
            <button key={p} className={`chip ${paper === p ? 'on' : ''}`} onClick={() => setPaper(p as any)}>
              {p}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Content">
        <div className="row gap">
          <button className={`chip ${fit === 'scale' ? 'on' : ''}`} onClick={() => setFit('scale')}>
            Scale to fit
          </button>
          <button className={`chip ${fit === 'canvas' ? 'on' : ''}`} onClick={() => setFit('canvas')}>
            Keep size, centre on new canvas
          </button>
        </div>
      </Field>
      {range.ui}
      <Foot
        onOk={async () => {
          closeDialog();
          await busy('Resizing', async () => applyOp(tab, 'Resize pages', await ops.resizePages(tab.bytes, range.pages, ops.PAPER[paper], fit)));
        }}
      />
    </Modal>
  );
}

function SplitDialog() {
  const tab = activeTab()!;
  const [mode, setMode] = useState<'every' | 'ranges' | 'bookmarks'>('every');
  const [n, setN] = useState(1);
  const [spec, setSpec] = useState('1-2, 3-');
  const run = async () => {
    closeDialog();
    await busy('Splitting', async (progress) => {
      const src = await produceBytes(tab, { noSecurity: true });
      const parts = await ops.splitPdf(src, mode === 'every' ? { kind: 'every', n } : mode === 'ranges' ? { kind: 'ranges', spec } : { kind: 'bookmarks', starts: (tab.bookmarks ?? tab.outline).filter((b) => b.level === 0).map((b) => b.page) });
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();
      parts.forEach((p, i) => zip.file(`${baseName(tab.name)}-part${String(i + 1).padStart(2, '0')}.pdf`, p));
      progress(1);
      await saveBytes(`${baseName(tab.name)}-split.zip`, await zip.generateAsync({ type: 'blob' }));
      toast(`Split into ${parts.length} files`, 'ok');
    });
  };
  return (
    <Modal title="Split document" icon="split" onClose={closeDialog}>
      <div className="row gap">
        <button className={`chip ${mode === 'every' ? 'on' : ''}`} onClick={() => setMode('every')}>
          Every N pages
        </button>
        <button className={`chip ${mode === 'ranges' ? 'on' : ''}`} onClick={() => setMode('ranges')}>
          Page ranges
        </button>
        <button className={`chip ${mode === 'bookmarks' ? 'on' : ''}`} onClick={() => setMode('bookmarks')} disabled={!(tab.bookmarks ?? tab.outline).length}>
          Top-level bookmarks
        </button>
      </div>
      {mode === 'every' && (
        <Field label="Pages per file">
          <input className="input sm" type="number" min={1} value={n} onChange={(e) => setN(Math.max(1, +e.target.value))} />
        </Field>
      )}
      {mode === 'ranges' && (
        <Field label="Ranges (each becomes a file)" hint="Separate with commas: 1-3, 4, 5-">
          <input className="input" value={spec} onChange={(e) => setSpec(e.target.value)} />
        </Field>
      )}
      <Foot onOk={run} ok="Split" />
    </Modal>
  );
}

function ProtectDialog() {
  const tab = activeTab()!;
  const [user, setUser] = useState('');
  const [owner, setOwner] = useState('');
  const [alg, setAlg] = useState<ops.ProtectOpts['algorithm']>('AES-256');
  const [perm, setPerm] = useState({ printing: 'highResolution' as ops.ProtectOpts['printing'], modifying: false, copying: false, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: false });
  const run = async () => {
    if (!user && !owner) return toast('Set at least one password', 'err');
    closeDialog();
    await busy('Encrypting', async () => {
      const src = await produceBytes(tab, { noSecurity: true });
      const out = await ops.protectPdf(src, { userPassword: user, ownerPassword: owner, algorithm: alg, ...perm });
      await saveBytes(`${baseName(tab.name)}-protected.pdf`, out);
      tab.security = { userPassword: user, ownerPassword: owner };
      notify();
      toast('Protected copy saved. This document will also be saved encrypted from now on.', 'ok');
    });
  };
  const chk = (k: keyof typeof perm, label: string) => (
    <label className="chk">
      <input type="checkbox" checked={!!perm[k]} onChange={(e) => setPerm({ ...perm, [k]: k === 'printing' ? (e.target.checked ? 'highResolution' : false) : e.target.checked })} /> {label}
    </label>
  );
  return (
    <Modal title="Encrypt with password" icon="lock" onClose={closeDialog}>
      <Field label="Password to open (user password)">
        <input className="input" type="password" value={user} onChange={(e) => setUser(e.target.value)} />
      </Field>
      <Field label="Permissions password (owner password)" hint="Required to change the restrictions below.">
        <input className="input" type="password" value={owner} onChange={(e) => setOwner(e.target.value)} />
      </Field>
      <Field label="Encryption">
        <select className="input sm" value={alg} onChange={(e) => setAlg(e.target.value as any)}>
          <option value="AES-256">AES 256-bit (Acrobat X and later)</option>
          <option value="AES-128">AES 128-bit (Acrobat 7 and later)</option>
          <option value="RC4-128">RC4 128-bit (legacy compatibility)</option>
        </select>
      </Field>
      <div className="perm-grid">
        {chk('printing', 'Allow printing')}
        {chk('copying', 'Allow copying text & images')}
        {chk('modifying', 'Allow editing')}
        {chk('annotating', 'Allow comments')}
        {chk('fillingForms', 'Allow form filling')}
        {chk('documentAssembly', 'Allow page assembly')}
        {chk('contentAccessibility', 'Allow screen readers')}
      </div>
      <Foot onOk={run} ok="Encrypt & save copy" />
    </Modal>
  );
}

function CompressDialog() {
  const tab = activeTab()!;
  const [level, setLevel] = useState<ops.CompressOpts['level']>('balanced');
  const [q, setQ] = useState(0.7);
  const [maxDim, setMaxDim] = useState(1800);
  const [dpi, setDpi] = useState(110);
  const [strip, setStrip] = useState(true);
  const [result, setResult] = useState<{ before: number; after: number; bytes: Uint8Array } | null>(null);
  const run = async () => {
    await busy('Compressing', async (progress) => {
      const src = await produceBytes(tab, { noSecurity: true });
      const out = await ops.compressPdf(src, { level, imageQuality: q, maxImageDim: maxDim, dpi, stripMetadata: strip }, progress);
      setResult({ before: src.length, after: out.length, bytes: out });
    });
  };
  const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${(n / 1024).toFixed(0)} KB`);
  return (
    <Modal title="Compress / optimise" icon="compress" onClose={closeDialog}>
      <div className="level-pick">
        {(
          [
            ['lossless', 'Lossless', 'Rewrite structure with object streams. Nothing visible changes.'],
            ['balanced', 'Balanced', 'Re-compress photos; text & vectors stay sharp.'],
            ['strong', 'Maximum', 'Rasterise every page. Smallest, text becomes image.'],
          ] as const
        ).map(([k, l, d]) => (
          <button key={k} className={`level ${level === k ? 'on' : ''}`} onClick={() => setLevel(k)}>
            <b>{l}</b>
            <small>{d}</small>
          </button>
        ))}
      </div>
      {level !== 'lossless' && (
        <Field label={`Image quality ${Math.round(q * 100)}%`}>
          <input type="range" min={0.2} max={0.95} step={0.05} value={q} onChange={(e) => setQ(+e.target.value)} />
        </Field>
      )}
      {level === 'balanced' && (
        <Field label={`Max image size ${maxDim}px`}>
          <input type="range" min={600} max={4000} step={100} value={maxDim} onChange={(e) => setMaxDim(+e.target.value)} />
        </Field>
      )}
      {level === 'strong' && (
        <Field label={`Resolution ${dpi} DPI`}>
          <input type="range" min={50} max={300} step={5} value={dpi} onChange={(e) => setDpi(+e.target.value)} />
        </Field>
      )}
      <label className="chk">
        <input type="checkbox" checked={strip} onChange={(e) => setStrip(e.target.checked)} /> Remove metadata & XMP
      </label>
      {result && (
        <div className="result-box">
          {kb(result.before)} → <b>{kb(result.after)}</b> ({Math.round((1 - result.after / result.before) * 100)}% smaller)
        </div>
      )}
      <div className="modal-foot">
        <span className="grow" />
        <button className="btn" onClick={run}>
          {result ? 'Recompute' : 'Compress'}
        </button>
        {result && (
          <>
            <button className="btn" onClick={() => saveBytes(`${baseName(tab.name)}-compressed.pdf`, result.bytes)}>
              Save as copy
            </button>
            <button
              className="btn primary"
              onClick={async () => {
                closeDialog();
                checkpoint(tab, 'Compress');
                tab.objects = [];
                tab.formValues = {};
                await replaceBytes(tab, 'Compress', result.bytes);
              }}
            >
              Use in document
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}

function OcrDialog() {
  const tab = activeTab()!;
  const range = usePageRange(tab);
  const [lang, setLang] = useState('eng');
  const [lang2, setLang2] = useState('');
  return (
    <Modal title="Recognise text (OCR)" icon="ocr" onClose={closeDialog}>
      <p className="hint">Adds an invisible, searchable and selectable text layer to scanned pages – exactly like “Recognize Text” in Acrobat. The recognition engine and language data are downloaded on first use.</p>
      <div className="row gap">
        <Field label="Language">
          <select className="input sm" value={lang} onChange={(e) => setLang(e.target.value)}>
            {OCR_LANGS.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Second language (optional)">
          <select className="input sm" value={lang2} onChange={(e) => setLang2(e.target.value)}>
            <option value="">—</option>
            {OCR_LANGS.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {range.ui}
      <Foot
        ok="Recognise"
        onOk={async () => {
          closeDialog();
          await busy('Recognising text', async (progress) => {
            const r = await ocrPdf(tab.bytes, range.pages, lang2 ? `${lang}+${lang2}` : lang, progress);
            await replaceBytes(tab, 'OCR', r.bytes);
            toast('Text recognised – the document is now searchable', 'ok');
          });
        }}
      />
    </Modal>
  );
}

function CompareDialog() {
  const tab = activeTab();
  const [a, setA] = useState<OpenedFile | null>(null);
  const [b, setB] = useState<OpenedFile | null>(null);
  const [res, setRes] = useState<PageDiff[] | null>(null);
  const [onlyChanged, setOnlyChanged] = useState(true);
  const run = async () => {
    const left = a ?? (tab ? { name: tab.name, bytes: tab.bytes } : null);
    if (!left || !b) return toast('Choose two files', 'err');
    const r = await busy('Comparing', (p) => comparePdfs(left.bytes, b.bytes, p));
    if (r) setRes(r);
  };
  const totals = res?.reduce((s, p) => ({ a: s.a + p.added, r: s.r + p.removed }), { a: 0, r: 0 });
  return (
    <Modal title="Compare documents" icon="compare" wide onClose={closeDialog}>
      <div className="row gap">
        <button className="btn" onClick={async () => setA((await pickFiles('.pdf'))[0] ?? null)}>
          Original: {a?.name ?? tab?.name ?? 'choose…'}
        </button>
        <Icon name="chevronR" />
        <button className="btn" onClick={async () => setB((await pickFiles('.pdf'))[0] ?? null)}>
          Revised: {b?.name ?? 'choose…'}
        </button>
        <span className="grow" />
        <button className="btn primary" onClick={run} disabled={!b}>
          Compare
        </button>
      </div>
      {res && (
        <>
          <div className="row gap">
            <span className="tag add">+{totals!.a} words</span>
            <span className="tag del">−{totals!.r} words</span>
            <span>{res.filter((p) => p.added || p.removed).length} pages changed</span>
            <span className="grow" />
            <label className="chk">
              <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} /> Only changed pages
            </label>
          </div>
          <div className="diff">
            {res
              .filter((p) => !onlyChanged || p.added || p.removed)
              .map((p) => (
                <div key={p.page} className="diff-page">
                  <h4>
                    Page {p.page + 1} <small>+{p.added} −{p.removed}</small>
                  </h4>
                  <p>
                    {p.ops.map((o, i) =>
                      o.type === 'same' ? (
                        <span key={i}>{o.text.length > 300 ? o.text.slice(0, 140) + ' … ' + o.text.slice(-140) : o.text} </span>
                      ) : (
                        <span key={i} className={o.type}>
                          {o.text}{' '}
                        </span>
                      ),
                    )}
                  </p>
                </div>
              ))}
          </div>
        </>
      )}
    </Modal>
  );
}

function PropertiesDialog() {
  const tab = activeTab()!;
  const [m, setM] = useState<DocMeta>(tab.meta ?? tab.originalMeta);
  const f = (k: keyof DocMeta, label: string) => (
    <Field label={label}>
      <input className="input" value={m[k]} onChange={(e) => setM({ ...m, [k]: e.target.value })} disabled={k === 'producer'} />
    </Field>
  );
  return (
    <Modal title="Document properties" icon="info" onClose={closeDialog}>
      {f('title', 'Title')}
      {f('author', 'Author')}
      {f('subject', 'Subject')}
      {f('keywords', 'Keywords (comma separated)')}
      {f('creator', 'Application')}
      {f('producer', 'PDF producer')}
      <div className="kv">
        <span>File</span>
        <b>{tab.path ?? tab.name}</b>
      </div>
      <div className="kv">
        <span>Size</span>
        <b>{(tab.bytes.length / 1024).toFixed(1)} KB</b>
      </div>
      <div className="kv">
        <span>Pages</span>
        <b>{tab.pages.length}</b>
      </div>
      <div className="kv">
        <span>PDF version</span>
        <b>{tab.pdfVersion || '—'}</b>
      </div>
      <Foot
        ok="Save properties"
        onOk={() => {
          checkpoint(tab, 'Properties');
          tab.meta = m;
          notify();
          closeDialog();
        }}
      />
    </Modal>
  );
}

function SettingsDialog() {
  const s = useStore();
  return (
    <Modal title="Preferences" icon="settings" onClose={closeDialog}>
      <Field label="Your name (used for comments, stamps and signatures)">
        <input className="input" value={s.author} onChange={(e) => setState({ author: e.target.value })} />
      </Field>
      <Field label="Theme">
        <div className="row gap wrap">
          {(['ink', 'paper', 'aurora', 'contrast'] as const).map((t) => (
            <button key={t} className={`theme-chip t-${t} ${s.theme === t ? 'on' : ''}`} onClick={() => setState({ theme: t })}>
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Default page layout">
        <div className="row gap wrap">
          {(['continuous', 'single', 'two', 'book'] as const).map((v) => (
            <button key={v} className={`chip ${s.viewMode === v ? 'on' : ''}`} onClick={() => setState({ viewMode: v })}>
              {v}
            </button>
          ))}
        </div>
      </Field>
      <label className="chk">
        <input type="checkbox" checked={s.showFormHighlight} onChange={(e) => setState({ showFormHighlight: e.target.checked })} /> Highlight form fields
      </label>
      <div className="row gap">
        <button
          className="btn sm danger"
          onClick={() => {
            if (confirm('Clear saved signatures, fonts and recent files from this device?')) {
              ['signatures', 'fonts', 'recent'].forEach((k) => localStorage.removeItem('vellora.' + k));
              setState({ recent: [] });
              toast('Local data cleared', 'ok');
            }
          }}
        >
          Clear local data
        </button>
      </div>
      <Foot ok="Done" onOk={closeDialog} />
    </Modal>
  );
}

function ShortcutsDialog() {
  return (
    <Modal title="Keyboard shortcuts" icon="command" wide onClose={closeDialog}>
      <div className="shortcuts">
        {commands
          .filter((c) => c.keys)
          .map((c) => (
            <div key={c.id} className="kv">
              <span>{c.label}</span>
              <kbd>{fmtKeys(c.keys)}</kbd>
            </div>
          ))}
        <div className="kv">
          <span>Pan temporarily</span>
          <kbd>Space + drag</kbd>
        </div>
        <div className="kv">
          <span>Move selection</span>
          <kbd>Arrows (Shift = 10pt)</kbd>
        </div>
        <div className="kv">
          <span>Next / previous search result</span>
          <kbd>Enter / Shift+Enter</kbd>
        </div>
      </div>
    </Modal>
  );
}

function AboutDialog() {
  return (
    <Modal title="About Vellora" icon="logo" onClose={closeDialog}>
      <div className="about">
        <div className="about-logo">
          <Icon name="logo" size={54} />
        </div>
        <h2>Vellora PDF Studio</h2>
        <p>Version 1.0.0 · {platformName()}</p>
        <p>Read, annotate, edit, fill, sign, organise, protect and convert PDFs — privately, on your own device.</p>
        <p className="hint">Built with PDF.js, pdf-lib, Tesseract, docx, SheetJS and PptxGenJS.</p>
      </div>
    </Modal>
  );
}

function ReadAloudDialog() {
  const tab = activeTab()!;
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voice, setVoice] = useState('');
  const [rate, setRate] = useState(1);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    const load = () => setVoices(speechSynthesis.getVoices());
    load();
    speechSynthesis.onvoiceschanged = load;
    return () => speechSynthesis.cancel();
  }, []);
  const speak = async (all: boolean) => {
    speechSynthesis.cancel();
    const start = tab.currentPage;
    const end = all ? tab.pages.length - 1 : start;
    setSpeaking(true);
    for (let i = start; i <= end; i++) {
      const pt = await getPageText(await tab.pdf.getPage(i + 1), i);
      const u = new SpeechSynthesisUtterance(pt.plain.replace(/\s+/g, ' '));
      u.rate = rate;
      const v = voices.find((x) => x.name === voice);
      if (v) u.voice = v;
      goToPage(i);
      await new Promise<void>((res) => {
        u.onend = () => res();
        u.onerror = () => res();
        speechSynthesis.speak(u);
      });
      if (!getState().dialog) break;
    }
    setSpeaking(false);
  };
  return (
    <Modal title="Read aloud" icon="speaker" onClose={() => (speechSynthesis.cancel(), closeDialog())}>
      <Field label="Voice">
        <select className="input sm" value={voice} onChange={(e) => setVoice(e.target.value)}>
          <option value="">System default</option>
          {voices.map((v) => (
            <option key={v.name} value={v.name}>
              {v.name} ({v.lang})
            </option>
          ))}
        </select>
      </Field>
      <Field label={`Speed ${rate.toFixed(1)}×`}>
        <input type="range" min={0.5} max={2} step={0.1} value={rate} onChange={(e) => setRate(+e.target.value)} />
      </Field>
      <div className="modal-foot">
        <span className="grow" />
        {speaking ? (
          <>
            <button className="btn" onClick={() => speechSynthesis.pause()}>
              Pause
            </button>
            <button className="btn" onClick={() => speechSynthesis.resume()}>
              Resume
            </button>
            <button className="btn danger" onClick={() => (speechSynthesis.cancel(), setSpeaking(false))}>
              Stop
            </button>
          </>
        ) : (
          <>
            <button className="btn" onClick={() => speak(false)}>
              Read this page
            </button>
            <button className="btn primary" onClick={() => speak(true)}>
              Read to end
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}

const REDACT_PATTERNS: [string, string][] = [
  ['Email addresses', '[\\w.+-]+@[\\w-]+\\.[\\w.]+'],
  ['Phone numbers', '\\+?\\d[\\d\\s().-]{7,}\\d'],
  ['Credit card numbers', '\\b(?:\\d[ -]?){13,16}\\b'],
  ['US SSN', '\\b\\d{3}-\\d{2}-\\d{4}\\b'],
  ['Dates', '\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b'],
  ['URLs', 'https?://\\S+'],
];

function RedactSearchDialog() {
  const tab = activeTab()!;
  const [q, setQ] = useState('');
  const [regex, setRegex] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const run = async (apply: boolean) => {
    const res = await busy('Searching', async () => {
      const hits = [];
      for (let i = 0; i < tab.pages.length; i++) hits.push(...searchPage(await getPageText(await tab.pdf.getPage(i + 1), i), i, q, { regex }));
      return hits;
    });
    if (!res) return;
    setCount(res.length);
    if (apply && res.length) {
      checkpoint(tab, 'Mark redactions');
      tab.objects = [...tab.objects, ...res.flatMap((h) => h.rects.map((r) => ({ id: uid(), type: 'redact' as const, page: h.page, rect: { x: r.x - 1, y: r.y - 1, w: r.w + 2, h: r.h + 2 }, fill: getState().props.redactFill, author: getState().author, created: Date.now() })))];
      notify();
      closeDialog();
      toast(`${res.length} matches marked. Review them, then use “Apply redactions”.`, 'ok');
    }
  };
  return (
    <Modal title="Find & redact" icon="redact" onClose={closeDialog}>
      <Field label="Text or pattern">
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </Field>
      <div className="row gap wrap">
        {REDACT_PATTERNS.map(([l, p]) => (
          <button
            key={l}
            className="chip"
            onClick={() => {
              setQ(p);
              setRegex(true);
            }}
          >
            {l}
          </button>
        ))}
      </div>
      <label className="chk">
        <input type="checkbox" checked={regex} onChange={(e) => setRegex(e.target.checked)} /> Regular expression
      </label>
      {count != null && <div className="result-box">{count} matches</div>}
      <div className="modal-foot">
        <span className="grow" />
        <button className="btn" onClick={() => run(false)} disabled={!q}>
          Count
        </button>
        <button className="btn primary" onClick={() => run(true)} disabled={!q}>
          Mark all
        </button>
      </div>
    </Modal>
  );
}

function FontsDialog() {
  const tab = activeTab()!;
  const [fonts, setFonts] = useState<{ id: string; name: string; bold: boolean; italic: boolean; embedded: boolean; pages: number[] }[]>([]);
  useEffect(() => {
    (async () => {
      const { getFontInfo } = await import('../../core/text');
      const { registerEmbeddedFont, embeddedInfo } = await import('../../core/fonts');
      const map = new Map<string, { id: string; name: string; bold: boolean; italic: boolean; embedded: boolean; pages: number[] }>();
      for (let i = 0; i < Math.min(tab.pages.length, 60); i++) {
        const page = await tab.pdf.getPage(i + 1);
        await page.getOperatorList();
        const pt = await getPageText(page, i);
        for (const r of pt.runs) {
          const fi = getFontInfo(page, r.fontId);
          if (!fi) continue;
          const key = fi.data ? registerEmbeddedFont(fi) : null;
          const label = key ? embeddedInfo(key)?.label.replace(' (from PDF)', '') : fi.fallbackName;
          const ex = map.get(fi.loadedName) ?? { id: fi.loadedName, name: label ?? fi.loadedName, bold: fi.bold, italic: fi.italic, embedded: !!fi.data, pages: [] };
          if (!ex.pages.includes(i)) ex.pages.push(i);
          map.set(fi.loadedName, ex);
        }
      }
      setFonts([...map.values()]);
    })();
  }, [tab]);
  return (
    <Modal title="Fonts in this document" icon="text" onClose={closeDialog}>
      <p className="hint">Embedded fonts are reused automatically when you edit text, so edits match the original typeface. You can also add your own TTF/OTF fonts from the font picker.</p>
      {!fonts.length && <p className="empty">Scanning…</p>}
      {fonts.map((f) => (
        <div key={f.id} className="kv">
          <span style={{ fontFamily: f.id }}>
            {f.name} {f.bold && <b>Bold</b>} {f.italic && <i>Italic</i>}
          </span>
          <small>
            {f.embedded ? 'embedded' : 'system/standard'} · p.{f.pages.slice(0, 6).map((p) => p + 1).join(', ')}
          </small>
        </div>
      ))}
      <p className="hint">Available for new text: {listFonts().length} fonts.</p>
    </Modal>
  );
}

export function Dialogs() {
  const s = useStore();
  const id = s.dialog?.id;
  if (!id) return null;
  const needsDoc = !['password', 'create', 'compare', 'settings', 'shortcuts', 'about', 'signature'].includes(id);
  if (needsDoc && !activeTab()) return null;
  switch (id) {
    case 'password':
      return <PasswordDialog />;
    case 'goto':
      return <GotoDialog />;
    case 'export':
      return <ExportDialog />;
    case 'create':
      return <CreateDialog />;
    case 'watermark':
      return <WatermarkDialog />;
    case 'headerfooter':
      return <HeaderFooterDialog />;
    case 'bates':
      return <BatesDialog />;
    case 'background':
      return <BackgroundDialog />;
    case 'crop':
      return <CropDialog />;
    case 'resize':
      return <ResizeDialog />;
    case 'split':
      return <SplitDialog />;
    case 'protect':
      return <ProtectDialog />;
    case 'compress':
      return <CompressDialog />;
    case 'ocr':
      return <OcrDialog />;
    case 'compare':
      return <CompareDialog />;
    case 'properties':
      return <PropertiesDialog />;
    case 'settings':
      return <SettingsDialog />;
    case 'shortcuts':
      return <ShortcutsDialog />;
    case 'about':
      return <AboutDialog />;
    case 'readaloud':
      return <ReadAloudDialog />;
    case 'redactsearch':
      return <RedactSearchDialog />;
    case 'fonts':
      return <FontsDialog />;
    case 'signature':
      return <SignatureDialog />;
  }
  return null;
}
