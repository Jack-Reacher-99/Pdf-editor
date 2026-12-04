import { useEffect, useRef, useState } from 'react';
import { activeTab, checkpoint, deleteObjects, getState, notify, setState, updateObject, useStore, type DocTab } from '../store';
import { Icon } from './Icon';
import { Thumb } from './Thumb';
import { goToPage, movePages } from '../actions';
import { getPageText, searchPage } from '../core/text';
import { objBounds, uid } from '../core/geom';
import { saveBytes } from '../platform';
import type { Bookmark, PdfObject } from '../types';

const PANELS = [
  { id: 'pages', icon: 'pages', label: 'Pages' },
  { id: 'outline', icon: 'bookmark', label: 'Bookmarks' },
  { id: 'comments', icon: 'comments', label: 'Comments' },
  { id: 'search', icon: 'search', label: 'Search' },
  { id: 'fields', icon: 'forms', label: 'Form fields' },
  { id: 'attachments', icon: 'attach', label: 'Attachments' },
  { id: 'layers', icon: 'layers', label: 'Layers' },
] as const;

export function Sidebar({ tab }: { tab: DocTab }) {
  const s = useStore();
  if (!s.panel) return null;
  return (
    <aside className="navigator">
      <div className="nav-tabs">
        {PANELS.map((p) => (
          <button key={p.id} className={s.panel === p.id ? 'on' : ''} title={p.label} onClick={() => setState({ panel: p.id })}>
            <Icon name={p.icon} size={17} />
          </button>
        ))}
        <span className="grow" />
        <button title="Hide panel" onClick={() => setState({ panel: null })}>
          <Icon name="chevronL" size={16} />
        </button>
      </div>
      <div className="nav-body">
        {s.panel === 'pages' && <PagesPanel tab={tab} />}
        {s.panel === 'outline' && <OutlinePanel tab={tab} />}
        {s.panel === 'comments' && <CommentsPanel tab={tab} />}
        {s.panel === 'search' && <SearchPanel tab={tab} />}
        {s.panel === 'fields' && <FieldsPanel tab={tab} />}
        {s.panel === 'attachments' && <AttachmentsPanel tab={tab} />}
        {s.panel === 'layers' && <LayersPanel tab={tab} />}
      </div>
    </aside>
  );
}

function PagesPanel({ tab }: { tab: DocTab }) {
  const s = useStore();
  const [dragOver, setDragOver] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('.thumb.current')?.scrollIntoView({ block: 'nearest' });
  }, [tab.currentPage]);
  const click = (e: React.MouseEvent, i: number) => {
    let sel = s.pageSel;
    if (e.shiftKey && sel.length) {
      const a = sel[sel.length - 1];
      const [lo, hi] = a < i ? [a, i] : [i, a];
      sel = Array.from({ length: hi - lo + 1 }, (_, k) => lo + k);
    } else if (e.metaKey || e.ctrlKey) sel = sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i];
    else sel = [i];
    setState({ pageSel: sel });
    goToPage(i);
  };
  return (
    <div className="thumbs" ref={listRef}>
      <div className="panel-title">
        {tab.pages.length} pages {s.pageSel.length > 1 && <em>· {s.pageSel.length} selected</em>}
      </div>
      {tab.pages.map((_, i) => (
        <div
          key={i}
          className={`thumb ${i === tab.currentPage ? 'current' : ''} ${s.pageSel.includes(i) ? 'sel' : ''} ${dragOver === i ? 'drop' : ''}`}
          draggable
          onDragStart={(e) => {
            const sel = s.pageSel.includes(i) ? s.pageSel : [i];
            e.dataTransfer.setData('application/x-vellora-pages', JSON.stringify(sel));
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('application/x-vellora-pages')) {
              e.preventDefault();
              setDragOver(i);
            }
          }}
          onDragLeave={() => setDragOver(null)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(null);
            const from = JSON.parse(e.dataTransfer.getData('application/x-vellora-pages') || '[]');
            if (from.length) movePages(from, i);
          }}
          onClick={(e) => click(e, i)}
        >
          <Thumb tab={tab} index={i} width={128} />
          <span className="thumb-n">{i + 1}</span>
        </div>
      ))}
    </div>
  );
}

function OutlinePanel({ tab }: { tab: DocTab }) {
  const list: Bookmark[] = tab.bookmarks ?? tab.outline.map((o) => ({ ...o }));
  const [editing, setEditing] = useState<string | null>(null);
  const commit = (next: Bookmark[]) => {
    checkpoint(tab, 'Edit bookmarks');
    tab.bookmarks = next;
    notify();
  };
  const add = () => {
    const title = window.getSelection()?.toString().trim().slice(0, 120) || `Page ${tab.currentPage + 1}`;
    const b = { id: uid('b'), title, page: tab.currentPage, level: 0 };
    const idx = list.findIndex((x) => x.page > tab.currentPage);
    const next = [...list];
    next.splice(idx < 0 ? next.length : idx, 0, b);
    commit(next);
    setEditing(b.id);
  };
  return (
    <div className="outline">
      <div className="panel-title">
        Bookmarks
        <span className="grow" />
        <button className="mini" onClick={add} title="Add bookmark for current page">
          <Icon name="plus" size={14} /> Add
        </button>
      </div>
      {!list.length && <p className="empty">No bookmarks. Add one to build a navigable outline – it is saved into the PDF.</p>}
      {list.map((b, i) => (
        <div key={b.id} className={`bm ${b.page === tab.currentPage ? 'here' : ''}`} style={{ paddingLeft: 8 + b.level * 14 }}>
          {editing === b.id ? (
            <input
              autoFocus
              defaultValue={b.title}
              onBlur={(e) => {
                commit(list.map((x) => (x.id === b.id ? { ...x, title: e.target.value || x.title } : x)));
                setEditing(null);
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          ) : (
            <button className="bm-title" onClick={() => goToPage(b.page)} onDoubleClick={() => setEditing(b.id)}>
              {b.title}
              <small>{b.page + 1}</small>
            </button>
          )}
          <span className="bm-tools">
            <button title="Outdent" onClick={() => commit(list.map((x) => (x.id === b.id ? { ...x, level: Math.max(0, x.level - 1) } : x)))}>
              <Icon name="chevronL" size={12} />
            </button>
            <button title="Indent" onClick={() => i > 0 && commit(list.map((x) => (x.id === b.id ? { ...x, level: Math.min(list[i - 1].level + 1, x.level + 1) } : x)))}>
              <Icon name="chevronR" size={12} />
            </button>
            <button title="Set to current page" onClick={() => commit(list.map((x) => (x.id === b.id ? { ...x, page: tab.currentPage } : x)))}>
              <Icon name="pages" size={12} />
            </button>
            <button title="Delete" onClick={() => commit(list.filter((x) => x.id !== b.id))}>
              <Icon name="trash" size={12} />
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}

const typeLabel: Record<string, string> = {
  highlight: 'Highlight',
  underline: 'Underline',
  strikeout: 'Strikethrough',
  squiggly: 'Squiggly',
  ink: 'Drawing',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  cloud: 'Cloud',
  line: 'Line',
  arrow: 'Arrow',
  measure: 'Distance',
  polygon: 'Polygon',
  area: 'Area',
  text: 'Text box',
  callout: 'Callout',
  note: 'Sticky note',
  stamp: 'Stamp',
  image: 'Image',
  signature: 'Signature',
  link: 'Link',
  textedit: 'Text edit',
  whiteout: 'Whiteout',
  redact: 'Redaction',
  field: 'Form field',
};

export function objSummary(o: PdfObject) {
  if (o.type === 'note') return o.text;
  if (o.type === 'text' || o.type === 'callout') return o.text;
  if (o.type === 'textedit') return `“${o.original}” → “${o.text}”`;
  if (o.type === 'highlight' || o.type === 'underline' || o.type === 'strikeout' || o.type === 'squiggly') return o.text ?? '';
  if (o.type === 'stamp') return o.label;
  if (o.type === 'link') return o.url || (o.toPage != null ? `Go to page ${o.toPage + 1}` : '');
  if (o.type === 'measure' || o.type === 'area') return o.label ?? '';
  if (o.type === 'field') return o.name;
  return '';
}

function CommentsPanel({ tab }: { tab: DocTab }) {
  const s = useStore();
  const [filter, setFilter] = useState<string>('all');
  const [q, setQ] = useState('');
  const [reply, setReply] = useState<Record<string, string>>({});
  const list = tab.objects
    .filter((o) => filter === 'all' || o.type === filter || (filter === 'open' && (!o.status || o.status === 'none')))
    .filter((o) => !q || `${objSummary(o)} ${o.comment ?? ''} ${o.author ?? ''}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => a.page - b.page || objBounds(a).y - objBounds(b).y);
  const exportSummary = async () => {
    const lines = tab.objects.map((o) => `Page ${o.page + 1} · ${typeLabel[o.type]} · ${o.author ?? ''} · ${new Date(o.created ?? 0).toLocaleString()}\n${objSummary(o)}${o.comment ? '\nComment: ' + o.comment : ''}${(o.replies ?? []).map((r) => `\n  ↳ ${r.author}: ${r.text}`).join('')}\n`);
    await saveBytes(`${tab.name.replace(/\.pdf$/i, '')}-comments.txt`, new TextEncoder().encode(`Comment summary – ${tab.name}\n\n` + lines.join('\n')));
  };
  return (
    <div className="comments">
      <div className="panel-title">
        {tab.objects.length} items
        <span className="grow" />
        <button className="mini" onClick={exportSummary} title="Export comment summary">
          <Icon name="export" size={14} />
        </button>
      </div>
      <div className="row gap">
        <input className="input sm" placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input sm" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">All</option>
          <option value="open">Open</option>
          {Object.entries(typeLabel).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      {!list.length && <p className="empty">No comments or markup yet.</p>}
      {list.map((o) => (
        <div key={o.id} className={`comment ${s.selection.includes(o.id) ? 'sel' : ''}`} onClick={() => (goToPage(o.page), setState({ selection: [o.id] }))}>
          <div className="c-head">
            <span className={`c-dot t-${o.type}`} style={{ background: (o as any).color ?? (o as any).stroke ?? '#888' }} />
            <b>{typeLabel[o.type]}</b>
            <small>
              p.{o.page + 1} · {o.author}
            </small>
            <span className="grow" />
            <select
              className="c-status"
              value={o.status ?? 'none'}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => updateObject(o.id, { status: e.target.value as any }, true, 'Set status')}
            >
              <option value="none">—</option>
              <option value="accepted">Accepted</option>
              <option value="rejected">Rejected</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
            </select>
            <button
              className="icon-btn"
              onClick={(e) => {
                e.stopPropagation();
                deleteObjects([o.id]);
              }}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
          {objSummary(o) && <div className="c-text">{objSummary(o)}</div>}
          {o.comment && <div className="c-comment">{o.comment}</div>}
          {(o.replies ?? []).map((r, k) => (
            <div key={k} className="c-reply">
              <b>{r.author}</b> {r.text}
            </div>
          ))}
          <div className="c-replybox" onClick={(e) => e.stopPropagation()}>
            <input
              className="input sm"
              placeholder="Reply…"
              value={reply[o.id] ?? ''}
              onChange={(e) => setReply({ ...reply, [o.id]: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && reply[o.id]?.trim()) {
                  updateObject(o.id, { replies: [...(o.replies ?? []), { author: getState().author, text: reply[o.id].trim(), time: Date.now() }] }, true, 'Reply');
                  setReply({ ...reply, [o.id]: '' });
                }
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

let searchToken = 0;
export async function runSearch(tab: DocTab, query: string) {
  const token = ++searchToken;
  const st = getState().search;
  setState({ search: { ...st, query, hits: [], index: 0, running: true } });
  if (!query.trim()) return setState({ search: { ...getState().search, running: false } });
  const hits = [];
  for (let i = 0; i < tab.pages.length; i++) {
    if (token !== searchToken) return;
    const page = await tab.pdf.getPage(i + 1);
    const pt = await getPageText(page, i);
    hits.push(...searchPage(pt, i, query, st));
    if (i % 5 === 4 || i === tab.pages.length - 1) setState({ search: { ...getState().search, hits: [...hits] } });
  }
  setState({ search: { ...getState().search, hits, running: false } });
  if (hits.length) goToPage(hits[0].page);
}

export function stepSearch(d: number) {
  const st = getState().search;
  if (!st.hits.length) return;
  const index = (st.index + d + st.hits.length) % st.hits.length;
  setState({ search: { ...st, index } });
  goToPage(st.hits[index].page);
}

function SearchPanel({ tab }: { tab: DocTab }) {
  const s = useStore();
  const st = s.search;
  const [q, setQ] = useState(st.query);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const opt = (k: 'caseSensitive' | 'wholeWord' | 'regex', label: string) => (
    <label className="chk">
      <input type="checkbox" checked={st[k]} onChange={(e) => setState({ search: { ...st, [k]: e.target.checked } })} /> {label}
    </label>
  );
  return (
    <div className="search">
      <form
        className="row gap"
        onSubmit={(e) => {
          e.preventDefault();
          if (q === st.query && st.hits.length) stepSearch(1);
          else runSearch(tab, q);
        }}
      >
        <input ref={ref} className="input" placeholder="Search document…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn sm" type="submit">
          <Icon name="search" size={15} />
        </button>
      </form>
      <div className="row gap wrap">
        {opt('caseSensitive', 'Match case')}
        {opt('wholeWord', 'Whole words')}
        {opt('regex', 'Regex')}
      </div>
      <div className="panel-title">
        {st.running ? 'Searching…' : `${st.hits.length} results`}
        <span className="grow" />
        <button className="mini" onClick={() => stepSearch(-1)} disabled={!st.hits.length}>
          <Icon name="chevronU" size={14} />
        </button>
        <button className="mini" onClick={() => stepSearch(1)} disabled={!st.hits.length}>
          <Icon name="chevronD" size={14} />
        </button>
      </div>
      <div className="hits">
        {st.hits.slice(0, 500).map((h, i) => (
          <button key={i} className={`hit ${i === st.index ? 'on' : ''}`} onClick={() => (setState({ search: { ...st, index: i } }), goToPage(h.page))}>
            <small>p.{h.page + 1}</small> {h.context}
          </button>
        ))}
      </div>
    </div>
  );
}

function FieldsPanel({ tab }: { tab: DocTab }) {
  const s = useStore();
  const created = tab.objects.filter((o) => o.type === 'field');
  const names = [...new Set(tab.widgets.map((w) => w.name))];
  const filled = names.filter((n) => {
    const v = tab.formValues[n];
    return v !== undefined && v !== '' && v !== false;
  }).length;
  return (
    <div className="fields">
      <div className="panel-title">
        {names.length} fields · {filled} filled
      </div>
      <label className="chk">
        <input type="checkbox" checked={s.showFormHighlight} onChange={(e) => setState({ showFormHighlight: e.target.checked })} /> Highlight fields
      </label>
      {names.map((n) => {
        const w = tab.widgets.find((x) => x.name === n)!;
        return (
          <button key={n} className="field-row" onClick={() => goToPage(w.page)}>
            <Icon name={w.kind === 'check' ? 'field-check' : w.kind === 'radio' ? 'field-radio' : w.kind === 'choice' ? 'field-dropdown' : w.kind === 'signature' ? 'field-signature' : 'field-text'} size={14} />
            <span>{n}</span>
            <small>{String(tab.formValues[n] ?? '').slice(0, 24)}</small>
          </button>
        );
      })}
      {!!created.length && <div className="panel-title">New fields (added on save)</div>}
      {created.map((o) => (
        <button key={o.id} className="field-row" onClick={() => (goToPage(o.page), setState({ selection: [o.id] }))}>
          <Icon name={'field-' + (o as any).kind} size={14} />
          <span>{(o as any).name}</span>
        </button>
      ))}
      {!names.length && !created.length && <p className="empty">This document has no form fields. Use the Forms studio to add text fields, checkboxes, radio buttons, dropdowns and signature fields.</p>}
    </div>
  );
}

function AttachmentsPanel({ tab }: { tab: DocTab }) {
  return (
    <div>
      <div className="panel-title">{tab.attachments.length} attachments</div>
      {!tab.attachments.length && <p className="empty">No embedded files.</p>}
      {tab.attachments.map((a, i) => (
        <div key={i} className="field-row">
          <Icon name="attach" size={14} />
          <span title={a.description}>{a.name}</span>
          <button className="mini" disabled={!a.content} onClick={() => a.content && saveBytes(a.name, a.content)}>
            <Icon name="export" size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

function LayersPanel({ tab }: { tab: DocTab }) {
  useStore();
  return (
    <div>
      <div className="panel-title">{tab.layers.length} layers</div>
      {!tab.layers.length && <p className="empty">This PDF has no optional content layers.</p>}
      {tab.layers.map((l) => (
        <label key={l.id} className="chk layer">
          <input
            type="checkbox"
            checked={l.visible}
            onChange={(e) => {
              l.visible = e.target.checked;
              try {
                tab.ocConfig.setVisibility(l.id, l.visible);
              } catch {
                /* older config */
              }
              notify();
            }}
          />
          <Icon name={l.visible ? 'eye' : 'eyeOff'} size={14} /> {l.name}
        </label>
      ))}
    </div>
  );
}

export { activeTab };
