import { activeTab, openDialog, useStore } from '../store';
import { Icon } from './Icon';
import { EXPORT_FORMATS } from '../core/convert';
import * as A from '../actions';

const fmtIcon: Record<string, string> = { docx: 'word', xlsx: 'excel', csv: 'excel', pptx: 'ppt', html: 'html', md: 'file', txt: 'file', json: 'file', png: 'image', jpg: 'image', webp: 'image', svg: 'image' };

export function ConvertCenter() {
  useStore();
  const tab = activeTab();
  return (
    <div className="convert-center">
      <section>
        <h2>
          <Icon name="export" /> Export PDF to…
        </h2>
        {!tab && <p className="empty">Open a PDF to export it. You can still create, merge and compare files below.</p>}
        <div className="fmt-grid">
          {EXPORT_FORMATS.map((f) => (
            <button key={f.id} className={`fmt-card g-${f.group.toLowerCase()}`} disabled={!tab} onClick={() => openDialog('export', { format: f.id })}>
              <Icon name={fmtIcon[f.id] ?? 'file'} size={26} />
              <b>{f.label}</b>
              <small>.{f.ext}</small>
            </button>
          ))}
        </div>
      </section>
      <section>
        <h2>
          <Icon name="sparkle" /> Create & transform
        </h2>
        <div className="tool-grid">
          <Card icon="plus" title="Create PDF" text="From images, Word, Excel, PowerPoint, HTML, Markdown, RTF or text" run={() => openDialog('create')} />
          <Card icon="merge" title="Combine files" text="Merge several files of any supported type into one PDF" run={A.mergeWithFiles} />
          <Card icon="split" title="Split PDF" text="By page count, page ranges or top-level bookmarks" run={() => openDialog('split')} disabled={!tab} />
          <Card icon="ocr" title="Recognise text (OCR)" text="Turn scans into searchable, selectable PDFs in 15 languages" run={() => openDialog('ocr')} disabled={!tab} />
          <Card icon="compress" title="Compress / optimise" text="Shrink images, strip metadata, or rasterise for maximum reduction" run={() => openDialog('compress')} disabled={!tab} />
          <Card icon="compare" title="Compare files" text="Word-level differences between two versions" run={() => openDialog('compare')} />
          <Card icon="lock" title="Protect" text="AES-256 password encryption and permission control" run={() => openDialog('protect')} disabled={!tab} />
          <Card icon="layers" title="Flatten" text="Burn annotations, edits and form fields into the pages" run={A.flattenObjects} disabled={!tab} />
          <Card icon="image" title="Images to PDF" text="Turn photos and scans into a PDF in one step" run={() => openDialog('create', { images: true })} />
        </div>
      </section>
    </div>
  );
}

function Card({ icon, title, text, run, disabled }: { icon: string; title: string; text: string; run: () => unknown; disabled?: boolean }) {
  return (
    <button className="tool-card" onClick={run} disabled={disabled}>
      <span className="q-icon">
        <Icon name={icon} size={22} />
      </span>
      <b>{title}</b>
      <small>{text}</small>
    </button>
  );
}
