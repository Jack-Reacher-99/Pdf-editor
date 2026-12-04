import { useEffect, useMemo, useRef, useState } from 'react';
import { activeTab, setState, useStore } from '../store';
import { commands } from '../actions';
import { Icon } from './Icon';
import { isMac } from '../platform';

export const fmtKeys = (k?: string) => (k ? k.replace('Mod', isMac() ? '⌘' : 'Ctrl').replace('Shift', isMac() ? '⇧' : 'Shift') : '');

function score(label: string, q: string) {
  const l = label.toLowerCase();
  if (!q) return 1;
  if (l.includes(q)) return 100 - l.indexOf(q);
  // fuzzy: all chars in order
  let i = 0;
  for (const ch of l) if (ch === q[i]) i++;
  return i === q.length ? 10 : 0;
}

export function CommandPalette() {
  const s = useStore();
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  const hasDoc = !!activeTab();
  const list = useMemo(() => {
    const qq = q.toLowerCase().trim();
    return commands
      .filter((c) => !c.needsDoc || hasDoc)
      .map((c) => ({ c, sc: Math.max(score(c.label, qq), score(c.group, qq) / 2) }))
      .filter((x) => x.sc > 0)
      .sort((a, b) => b.sc - a.sc)
      .slice(0, 60)
      .map((x) => x.c);
  }, [q, hasDoc]);
  useEffect(() => {
    if (s.palette) {
      setQ('');
      setI(0);
      setTimeout(() => ref.current?.focus(), 10);
    }
  }, [s.palette]);
  if (!s.palette) return null;
  const run = (k: number) => {
    const c = list[k];
    setState({ palette: false });
    if (c) setTimeout(() => c.run(), 0);
  };
  return (
    <div className="palette-backdrop" onPointerDown={() => setState({ palette: false })}>
      <div className="palette" onPointerDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Icon name="command" size={18} />
          <input
            ref={ref}
            placeholder="Type a command — “rotate”, “word”, “sign”, “watermark”…"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setI(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setI((x) => Math.min(list.length - 1, x + 1)));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setI((x) => Math.max(0, x - 1)));
              else if (e.key === 'Enter') run(i);
              else if (e.key === 'Escape') setState({ palette: false });
            }}
          />
        </div>
        <div className="palette-list">
          {list.map((c, k) => (
            <button key={c.id} className={k === i ? 'on' : ''} onMouseEnter={() => setI(k)} onClick={() => run(k)}>
              <small className="grp">{c.group}</small>
              <span>{c.label}</span>
              {c.keys && <kbd>{fmtKeys(c.keys)}</kbd>}
            </button>
          ))}
          {!list.length && <p className="empty">No matching commands</p>}
        </div>
      </div>
    </div>
  );
}
