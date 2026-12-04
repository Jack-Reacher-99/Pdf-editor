import { useEffect, useRef, useState } from 'react';
import { activeTab, addObject, closeDialog, getState, setState, setTool, toast, useStore } from '../../store';
import { Icon } from '../Icon';
import { pickFiles } from '../../platform';
import { uid } from '../../core/geom';
import { SCRIPT_FONTS, imageToSignature, loadSignatures, saveSignatures, trimCanvas, type SavedSig } from './signatures';
import { Modal } from './Modal';

export function SignatureDialog() {
  const s = useStore();
  const data = s.dialog?.data ?? {};
  const [kind, setKind] = useState<'signature' | 'initials'>(data.kind === 'initials' ? 'initials' : 'signature');
  const [tabName, setTabName] = useState<'draw' | 'type' | 'upload' | 'saved'>(loadSignatures().length ? 'saved' : 'draw');
  const [saved, setSaved] = useState<SavedSig[]>(loadSignatures());
  const [color, setColor] = useState('#1b2a6b');
  const [width, setWidth] = useState(3);
  const [typed, setTyped] = useState(kind === 'initials' ? '' : s.author !== 'Me' ? s.author : '');
  const [font, setFont] = useState(0);
  const [remember, setRemember] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<{ last: { x: number; y: number; t: number }; w: number } | null>(null);
  const [hasInk, setHasInk] = useState(false);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = 2;
    c.width = c.clientWidth * dpr;
    c.height = c.clientHeight * dpr;
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);
    setHasInk(false);
  }, [tabName]);

  const place = (sig: { src: string; w: number; h: number }) => {
    const tab = activeTab();
    if (remember && !saved.some((x) => x.src === sig.src)) {
      const next = [{ id: uid('s'), kind, ...sig, created: Date.now() }, ...saved];
      saveSignatures(next);
      setSaved(next);
    }
    if (!tab) {
      closeDialog();
      toast('Signature saved', 'ok');
      return;
    }
    if (data.placeRect) {
      const r = data.placeRect.rect;
      const sc = Math.min(r.w / sig.w, r.h / sig.h);
      const w = sig.w * sc;
      const h = sig.h * sc;
      addObject({ id: uid(), type: 'signature', page: data.placeRect.page, rect: { x: r.x + (r.w - w) / 2, y: r.y + (r.h - h) / 2, w, h }, src: sig.src, opacity: 1 });
    } else if (data.placeAt) {
      const w = kind === 'initials' ? 60 : 160;
      const h = (w * sig.h) / sig.w;
      addObject({ id: uid(), type: 'signature', page: data.placeAt.page, rect: { x: data.placeAt.at.x - w / 2, y: data.placeAt.at.y - h / 2, w, h }, src: sig.src, opacity: 1 });
    } else {
      setState({ pendingImage: sig.src, mode: 'sign' });
      setTool(kind);
      toast('Click on the page where you want to sign', 'info');
    }
    closeDialog();
  };

  const ctx = () => canvasRef.current!.getContext('2d')!;
  const pos = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, t: performance.now() };
  };

  const finishDrawn = () => {
    const t = trimCanvas(canvasRef.current!);
    if (!t) return toast('Draw your signature first', 'err');
    // downscale from the 2x canvas for natural sizing
    place({ src: t.src, w: t.w / 2, h: t.h / 2 });
  };

  const finishTyped = () => {
    if (!typed.trim()) return toast('Type your name first', 'err');
    const f = SCRIPT_FONTS[font];
    const c = document.createElement('canvas');
    const size = 120;
    const cx = c.getContext('2d')!;
    cx.font = `${f.italic ? 'italic ' : ''}${size}px ${f.css}`;
    c.width = Math.ceil(cx.measureText(typed).width + 60);
    c.height = Math.ceil(size * 1.6);
    const cx2 = c.getContext('2d')!;
    cx2.font = `${f.italic ? 'italic ' : ''}${size}px ${f.css}`;
    cx2.fillStyle = color;
    cx2.textBaseline = 'middle';
    cx2.fillText(typed, 30, c.height / 2);
    const t = trimCanvas(c);
    if (t) place({ src: t.src, w: t.w / 4, h: t.h / 4 });
  };

  const upload = async () => {
    const [f] = await pickFiles('.png,.jpg,.jpeg,.webp,.bmp,.gif');
    if (!f) return;
    const t = await imageToSignature(new Blob([f.bytes.slice()]), color);
    if (!t) return toast('No signature found in the image', 'err');
    place({ src: t.src, w: t.w / 3, h: t.h / 3 });
  };

  const list = saved.filter((x) => x.kind === kind);

  return (
    <Modal title={kind === 'initials' ? 'Initials' : 'Signature'} icon="sign" wide onClose={closeDialog}>
      <div className="row gap">
        <div className="seg">
          <button className={`seg-btn ${kind === 'signature' ? 'on' : ''}`} onClick={() => setKind('signature')}>
            Signature
          </button>
          <button className={`seg-btn ${kind === 'initials' ? 'on' : ''}`} onClick={() => setKind('initials')}>
            Initials
          </button>
        </div>
        <span className="grow" />
        <div className="seg">
          {(['saved', 'draw', 'type', 'upload'] as const).map((t) => (
            <button key={t} className={`seg-btn ${tabName === t ? 'on' : ''}`} onClick={() => setTabName(t)}>
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {tabName !== 'saved' && (
        <div className="row gap sig-opts">
          {['#1b2a6b', '#000000', '#0b5cff', '#7a1f1f'].map((c) => (
            <button key={c} className={`swatch ${color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setColor(c)} />
          ))}
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          {tabName === 'draw' && (
            <label className="field inline">
              <span>Pen</span>
              <input type="range" min={1} max={8} step={0.5} value={width} onChange={(e) => setWidth(+e.target.value)} />
            </label>
          )}
        </div>
      )}

      {tabName === 'saved' && (
        <div className="sig-saved">
          {!list.length && <p className="empty">No saved {kind}s yet. Draw, type or upload one.</p>}
          {list.map((x) => (
            <div key={x.id} className="sig-card" onClick={() => place(x)}>
              <img src={x.src} alt="" />
              <button
                className="x"
                onClick={(e) => {
                  e.stopPropagation();
                  const next = saved.filter((y) => y.id !== x.id);
                  saveSignatures(next);
                  setSaved(next);
                }}
              >
                <Icon name="trash" size={13} />
              </button>
            </div>
          ))}
        </div>
      )}

      {tabName === 'draw' && (
        <div className="sig-pad-wrap">
          <canvas
            ref={canvasRef}
            className="sig-pad"
            onPointerDown={(e) => {
              (e.target as Element).setPointerCapture(e.pointerId);
              const p = pos(e);
              drawing.current = { last: p, w: width };
              const c = ctx();
              c.fillStyle = color;
              c.beginPath();
              c.arc(p.x, p.y, width / 2, 0, Math.PI * 2);
              c.fill();
              setHasInk(true);
            }}
            onPointerMove={(e) => {
              const d = drawing.current;
              if (!d) return;
              const p = pos(e);
              const dist = Math.hypot(p.x - d.last.x, p.y - d.last.y);
              const v = dist / Math.max(1, p.t - d.last.t);
              // pressure-like variable width: faster strokes are thinner
              const target = Math.max(width * 0.35, width * (1.25 - Math.min(1, v * 0.9)) * (e.pressure && e.pointerType === 'pen' ? e.pressure * 1.6 : 1));
              const w = d.w * 0.7 + target * 0.3;
              const c = ctx();
              c.strokeStyle = color;
              c.lineWidth = w;
              c.lineCap = 'round';
              c.lineJoin = 'round';
              c.beginPath();
              c.moveTo(d.last.x, d.last.y);
              c.quadraticCurveTo(d.last.x, d.last.y, (d.last.x + p.x) / 2, (d.last.y + p.y) / 2);
              c.lineTo(p.x, p.y);
              c.stroke();
              drawing.current = { last: p, w };
            }}
            onPointerUp={() => (drawing.current = null)}
          />
          <div className="sig-line">
            <span>✕</span>
          </div>
          {!hasInk && <div className="sig-hint">Sign here with mouse, finger or stylus</div>}
        </div>
      )}

      {tabName === 'type' && (
        <div className="sig-type">
          <input className="input lg" placeholder={kind === 'initials' ? 'Your initials' : 'Your full name'} value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
          <div className="sig-fonts">
            {SCRIPT_FONTS.map((f, i) => (
              <button key={f.label} className={`sig-font ${font === i ? 'on' : ''}`} style={{ fontFamily: f.css, fontStyle: f.italic ? 'italic' : 'normal', color }} onClick={() => setFont(i)}>
                {typed || (kind === 'initials' ? 'AB' : 'Your Name')}
              </button>
            ))}
          </div>
        </div>
      )}

      {tabName === 'upload' && (
        <div className="sig-upload">
          <button className="drop-zone" onClick={upload}>
            <Icon name="upload" size={28} />
            <b>Upload a photo or scan of your signature</b>
            <small>The paper background is removed automatically and the ink is recoloured.</small>
          </button>
        </div>
      )}

      <div className="modal-foot">
        <label className="chk">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Save for later (stored only on this device)
        </label>
        <span className="grow" />
        {tabName === 'draw' && (
          <button
            className="btn"
            onClick={() => {
              const c = canvasRef.current!;
              c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
              setHasInk(false);
            }}
          >
            Clear
          </button>
        )}
        <button className="btn" onClick={closeDialog}>
          Cancel
        </button>
        {tabName === 'draw' && (
          <button className="btn primary" onClick={finishDrawn}>
            {getState().tabs.length ? 'Place' : 'Save'}
          </button>
        )}
        {tabName === 'type' && (
          <button className="btn primary" onClick={finishTyped}>
            {getState().tabs.length ? 'Place' : 'Save'}
          </button>
        )}
      </div>
    </Modal>
  );
}
