import { useState } from 'react';
import { openDialog, setState, useStore, type DocTab } from '../store';
import { Thumb } from './Thumb';
import { Icon } from './Icon';
import * as A from '../actions';

export function Organizer({ tab }: { tab: DocTab }) {
  const s = useStore();
  const [size, setSize] = useState(170);
  const [over, setOver] = useState<number | null>(null);
  const sel = s.pageSel;
  const click = (e: React.MouseEvent, i: number) => {
    let next = sel;
    if (e.shiftKey && sel.length) {
      const a = sel[sel.length - 1];
      const [lo, hi] = a < i ? [a, i] : [i, a];
      next = [...new Set([...sel, ...Array.from({ length: hi - lo + 1 }, (_, k) => lo + k)])];
    } else if (e.metaKey || e.ctrlKey) next = sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i];
    else next = sel.length === 1 && sel[0] === i ? [] : [i];
    tab.currentPage = i;
    setState({ pageSel: next });
  };
  const all = () => setState({ pageSel: tab.pages.map((_, i) => i) });
  const actions: { icon: string; label: string; run: () => unknown; needSel?: boolean }[] = [
    { icon: 'rotateL', label: 'Rotate left', run: () => A.rotateSelected(-90) },
    { icon: 'rotateR', label: 'Rotate right', run: () => A.rotateSelected(90) },
    { icon: 'copy', label: 'Duplicate', run: A.duplicateSelectedPages },
    { icon: 'trash', label: 'Delete', run: A.deleteSelectedPages },
    { icon: 'plus', label: 'Blank page', run: () => A.insertBlankPage() },
    { icon: 'upload', label: 'Insert file', run: A.insertFromFile },
    { icon: 'export', label: 'Extract', run: () => A.extractSelected() },
    { icon: 'split', label: 'Split', run: () => openDialog('split') },
    { icon: 'merge', label: 'Merge files', run: A.mergeWithFiles },
    { icon: 'convert', label: 'Reverse', run: A.reversePages },
    { icon: 'crop', label: 'Crop', run: () => openDialog('crop') },
    { icon: 'fitPage', label: 'Resize', run: () => openDialog('resize') },
    { icon: 'hash', label: 'Numbering', run: () => openDialog('headerfooter') },
  ];
  return (
    <div className="organizer">
      <div className="org-bar">
        <div className="org-title">
          <b>Organize pages</b>
          <small>{sel.length ? `${sel.length} of ${tab.pages.length} selected` : `${tab.pages.length} pages · drag to reorder, Shift/Ctrl to multi-select`}</small>
        </div>
        <div className="org-actions">
          {actions.map((a) => (
            <button key={a.label} className="org-btn" onClick={a.run} title={a.label}>
              <Icon name={a.icon} size={18} />
              <span>{a.label}</span>
            </button>
          ))}
        </div>
        <div className="row gap">
          <button className="chip" onClick={all}>
            Select all
          </button>
          <button className="chip" onClick={() => setState({ pageSel: [] })}>
            None
          </button>
          <input type="range" min={90} max={320} value={size} onChange={(e) => setSize(+e.target.value)} title="Thumbnail size" />
        </div>
      </div>
      <div className="org-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${size + 24}px, 1fr))` }}>
        {tab.pages.map((p, i) => (
          <div
            key={i}
            className={`org-page ${sel.includes(i) ? 'sel' : ''} ${over === i ? 'drop' : ''}`}
            draggable
            onDragStart={(e) => {
              const from = sel.includes(i) ? sel : [i];
              e.dataTransfer.setData('application/x-vellora-pages', JSON.stringify(from));
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(i);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const from = JSON.parse(e.dataTransfer.getData('application/x-vellora-pages') || '[]');
              if (from.length) A.movePages(from, i);
            }}
            onClick={(e) => click(e, i)}
            onDoubleClick={() => {
              setState({ mode: 'read' });
              setTimeout(() => A.goToPage(i), 50);
            }}
          >
            <Thumb tab={tab} index={i} width={p.width > p.height ? size : (size * p.width) / p.height} />
            <div className="org-meta">
              <b>{i + 1}</b>
              <small>
                {Math.round((p.width / 72) * 25.4)}×{Math.round((p.height / 72) * 25.4)} mm{p.rotation ? ` · ${p.rotation}°` : ''}
              </small>
            </div>
            <div className="org-hover">
              <button
                title="Rotate"
                onClick={(e) => {
                  e.stopPropagation();
                  setState({ pageSel: [i] });
                  A.rotateSelected(90);
                }}
              >
                <Icon name="rotateR" size={15} />
              </button>
              <button
                title="Delete"
                onClick={(e) => {
                  e.stopPropagation();
                  setState({ pageSel: [i] });
                  A.deleteSelectedPages();
                }}
              >
                <Icon name="trash" size={15} />
              </button>
            </div>
          </div>
        ))}
        <button className="org-page add" onClick={() => A.insertBlankPage()} title="Add blank page at the end">
          <Icon name="plus" size={30} />
          <span>Add page</span>
        </button>
      </div>
    </div>
  );
}
