import { useState } from 'react';
import { activeTab, openDialog, setMode, useStore } from '../store';
import type { Mode } from '../types';
import { Icon } from './Icon';
import * as A from '../actions';
import { isElectron, isTouch, platformName } from '../platform';
import { EXPORT_FORMATS } from '../core/convert';

/** Pick a file, then jump straight into the studio / dialog the shortcut is for. */
const openThen = (then: () => void) => async () => {
  await A.openFiles();
  if (activeTab()) then();
};
const toMode = (m: Mode) => openThen(() => setMode(m));

const QUICK = [
  { icon: 'open', title: 'Open a file', short: 'Open', sub: 'PDF, Word, Excel, PowerPoint, images, HTML, text', run: A.openFiles, accent: 'a1' },
  { icon: 'plus', title: 'New blank PDF', short: 'New', sub: 'Start from an empty A4 page', run: () => A.newBlank(), accent: 'a2' },
  { icon: 'merge', title: 'Combine files', short: 'Combine', sub: 'Merge any files into one PDF', run: A.mergeWithFiles, accent: 'a3' },
  { icon: 'convert', title: 'Convert PDF', short: 'Convert', sub: 'To Word, Excel, PowerPoint, images…', run: () => setMode('convert'), accent: 'a4' },
  { icon: 'sign', title: 'Fill & Sign', short: 'Sign', sub: 'Sign contracts, fill forms', run: toMode('sign'), accent: 'a5' },
  { icon: 'compress', title: 'Compress', short: 'Compress', sub: 'Shrink file size', run: openThen(() => openDialog('compress')), accent: 'a6' },
  { icon: 'ocr', title: 'Scan to text (OCR)', short: 'OCR', sub: 'Make scans searchable', run: openThen(() => openDialog('ocr')), accent: 'a7' },
  { icon: 'protect', title: 'Protect', short: 'Protect', sub: 'Passwords & redaction', run: toMode('protect'), accent: 'a8' },
];

export function Home() {
  const s = useStore();
  const [drag, setDrag] = useState(false);
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  return (
    <div
      className={`home ${drag ? 'drag' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={() => setDrag(false)}
    >
      <div className="home-hero">
        <div className="orb" />
        <div className="phone-brand">
          <Icon name="logo" size={22} />
          <b>Vellora</b>
          <button className="icon-btn" onClick={() => openDialog('settings')} aria-label="Settings">
            <Icon name="settings" size={20} />
          </button>
        </div>
        <h1>
          {greet}
          {s.author && s.author !== 'Me' ? `, ${s.author}` : ''}.
        </h1>
        <p>What would you like to do with your documents today?</p>
        <button className="drop-zone" onClick={A.openFiles}>
          <Icon name="upload" size={30} />
          <b>{isTouch() ? 'Open a PDF or document' : 'Drop files anywhere, or click to browse'}</b>
          <small>Everything is processed on this device — nothing is uploaded.</small>
        </button>
      </div>
      <div className="quick-grid">
        {QUICK.map((q) => (
          <button key={q.title} className={`quick ${q.accent}`} onClick={q.run}>
            <span className="q-icon">
              <Icon name={q.icon} size={22} />
            </span>
            <b className="q-long">{q.title}</b>
            <b className="q-short">{q.short}</b>
            <small>{q.sub}</small>
          </button>
        ))}
      </div>
      <div className="home-cols">
        <section>
          <h3>Recent</h3>
          {!s.recent.length && <p className="empty">Files you open will appear here.</p>}
          {s.recent.map((r) => (
            <button
              key={r.time}
              className="recent"
              onClick={async () => {
                if (r.path && isElectron()) {
                  try {
                    const data = await window.vellora!.readFile(r.path);
                    await A.openAny(r.name, new Uint8Array(data), r.path);
                    return;
                  } catch {
                    /* moved or deleted */
                  }
                }
                A.openFiles();
              }}
            >
              <Icon name="file" size={16} />
              <span>{r.name}</span>
              <small>{new Date(r.time).toLocaleDateString()}</small>
            </button>
          ))}
        </section>
        <section className="home-side">
          <h3>Converts to</h3>
          <div className="fmt-cloud">
            {EXPORT_FORMATS.map((f) => (
              <span key={f.id} className="fmt">
                {f.ext.toUpperCase()}
              </span>
            ))}
          </div>
          <h3 className="desk-only">Tips</h3>
          <ul className="tips desk-only">
            <li>
              Press <kbd>Ctrl</kbd> + <kbd>K</kbd> to open the command palette and run any of 120+ actions.
            </li>
            <li>Numbers 1–8 switch studios. Letters pick tools (H highlight, P pen, T text…).</li>
            <li>In the Edit studio, click any line of text to retype it in the document's own font.</li>
            <li>
              <a onClick={() => openDialog('shortcuts')}>All keyboard shortcuts</a> · <a onClick={() => openDialog('about')}>About</a> · running on {platformName()}
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
