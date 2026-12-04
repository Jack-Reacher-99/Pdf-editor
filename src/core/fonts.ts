import { PDFDocument, PDFFont, StandardFonts } from '@cantoo/pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { FontFamilyKey, TextStyle } from '../types';

interface RegisteredFont {
  key: FontFamilyKey;
  label: string;
  css: string; // css font-family for on-screen rendering
  bytes?: Uint8Array;
  bold?: boolean;
  italic?: boolean;
  generic?: string;
  kit?: any; // parsed fontkit font for glyph coverage checks
}

const registry = new Map<string, RegisteredFont>();

export const STANDARD_FAMILIES: { key: FontFamilyKey; label: string; css: string }[] = [
  { key: 'Helvetica', label: 'Helvetica / Arial', css: 'Helvetica, Arial, "Liberation Sans", sans-serif' },
  { key: 'Times', label: 'Times / Times New Roman', css: '"Times New Roman", Times, "Liberation Serif", serif' },
  { key: 'Courier', label: 'Courier / Monospace', css: '"Courier New", Courier, "Liberation Mono", monospace' },
];

export function cssFamily(key: FontFamilyKey): string {
  const std = STANDARD_FAMILIES.find((f) => f.key === key);
  if (std) return std.css;
  const r = registry.get(key);
  return r ? `"${r.css}", ${r.generic ?? 'sans-serif'}` : 'sans-serif';
}

export function fontLabel(key: FontFamilyKey): string {
  return STANDARD_FAMILIES.find((f) => f.key === key)?.label ?? registry.get(key)?.label ?? key;
}

export function listFonts(includeEmbedded = true) {
  const out = STANDARD_FAMILIES.map((f) => ({ key: f.key, label: f.label }));
  for (const r of registry.values()) {
    if (!includeEmbedded && r.key.startsWith('embedded:')) continue;
    out.push({ key: r.key, label: r.label });
  }
  return out;
}

function parseKit(bytes: Uint8Array) {
  try {
    return (fontkit as any).create(bytes);
  } catch {
    return null;
  }
}

/** Register a user supplied TTF/OTF font. Persisted to localStorage. */
export async function registerCustomFont(name: string, bytes: Uint8Array, persist = true): Promise<FontFamilyKey> {
  const kit = parseKit(bytes);
  const label = kit?.familyName ? `${kit.familyName}${kit.subfamilyName && kit.subfamilyName !== 'Regular' ? ' ' + kit.subfamilyName : ''}` : name;
  const css = `vf-custom-${label.replace(/[^a-z0-9]+/gi, '-')}`;
  const key = `custom:${label}` as FontFamilyKey;
  try {
    const face = new FontFace(css, bytes.slice().buffer as ArrayBuffer);
    await face.load();
    (document.fonts as any).add(face);
  } catch {
    /* rendering will fall back */
  }
  registry.set(key, { key, label, css, bytes, kit, generic: 'sans-serif' });
  if (persist) {
    try {
      const all = JSON.parse(localStorage.getItem('vellora.fonts') || '{}');
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      all[label] = btoa(bin);
      localStorage.setItem('vellora.fonts', JSON.stringify(all));
    } catch {
      /* storage quota – font remains for this session */
    }
  }
  return key;
}

export async function restoreCustomFonts() {
  try {
    const all = JSON.parse(localStorage.getItem('vellora.fonts') || '{}');
    for (const [name, b64] of Object.entries(all)) {
      const bin = atob(b64 as string);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      await registerCustomFont(name, bytes, false);
    }
  } catch {
    /* ignore */
  }
}

/** Register a font extracted from the open PDF (via pdf.js) so edits can reuse it. */
export function registerEmbeddedFont(info: {
  loadedName: string;
  data?: Uint8Array;
  bold: boolean;
  italic: boolean;
  fallbackName: string;
}): FontFamilyKey {
  const key = `embedded:${info.loadedName}` as FontFamilyKey;
  if (!registry.has(key)) {
    const kit = info.data ? parseKit(info.data) : null;
    const fam = kit?.familyName && !/^[A-Z]{6}\+/.test(kit.familyName) ? kit.familyName : kit?.postscriptName?.replace(/^[A-Z]{6}\+/, '');
    registry.set(key, {
      key,
      label: `${fam || 'Document font'} (from PDF)`,
      css: info.loadedName,
      bytes: info.data,
      kit,
      bold: info.bold,
      italic: info.italic,
      generic: info.fallbackName,
    });
  }
  return key;
}

export function embeddedInfo(key: FontFamilyKey) {
  return registry.get(key);
}

/** Map a generic family + flags onto the closest PDF base-14 font. */
export function standardFontFor(family: string, bold: boolean, italic: boolean): StandardFonts {
  const f = family.toLowerCase();
  if (f.includes('courier') || f.includes('mono')) {
    return bold && italic ? StandardFonts.CourierBoldOblique : bold ? StandardFonts.CourierBold : italic ? StandardFonts.CourierOblique : StandardFonts.Courier;
  }
  if (f.includes('times') || (f.includes('serif') && !f.includes('sans'))) {
    return bold && italic ? StandardFonts.TimesRomanBoldItalic : bold ? StandardFonts.TimesRomanBold : italic ? StandardFonts.TimesRomanItalic : StandardFonts.TimesRoman;
  }
  return bold && italic ? StandardFonts.HelveticaBoldOblique : bold ? StandardFonts.HelveticaBold : italic ? StandardFonts.HelveticaOblique : StandardFonts.Helvetica;
}

/** Guess the family of a pdf.js font from its names (e.g. "ABCDEF+TimesNewRomanPS-BoldMT"). */
export function guessGeneric(name: string): string {
  const n = name.toLowerCase();
  if (/courier|mono|consol|menlo/.test(n)) return 'monospace';
  if (/times|serif|georgia|garamond|cambria|book|roman|minion|palatino/.test(n) && !/sans/.test(n)) return 'serif';
  return 'sans-serif';
}

export class FontEmbedder {
  private cache = new Map<string, PDFFont>();
  constructor(private doc: PDFDocument) {
    doc.registerFontkit(fontkit as any);
  }

  private async std(f: StandardFonts) {
    const k = 'std:' + f;
    let font = this.cache.get(k);
    if (!font) {
      font = await this.doc.embedFont(f);
      this.cache.set(k, font);
    }
    return font;
  }

  /** Returns a font able to draw `text` and the (possibly sanitized) text. */
  async get(style: TextStyle, text: string): Promise<{ font: PDFFont; text: string; fauxBold: boolean; fauxItalic: boolean }> {
    const key = style.font;
    const reg = registry.get(key);
    if (reg?.bytes) {
      const covered = !reg.kit || [...text].every((ch) => ch === '\n' || ch === ' ' || reg.kit.hasGlyphForCodePoint(ch.codePointAt(0)!));
      if (covered) {
        try {
          let font = this.cache.get(key);
          if (!font) {
            font = await this.doc.embedFont(reg.bytes, { subset: !key.startsWith('embedded:') });
            this.cache.set(key, font);
          }
          font.widthOfTextAtSize(text.replace(/\n/g, ''), 10); // throws if unencodable
          return {
            font,
            text,
            fauxBold: style.bold && !reg.bold,
            fauxItalic: style.italic && !reg.italic,
          };
        } catch {
          /* fall through to a standard font */
        }
      }
    }
    const generic = key === 'Times' ? 'serif' : key === 'Courier' ? 'monospace' : reg?.generic ?? (key === 'Helvetica' ? 'sans-serif' : 'sans-serif');
    const font = await this.std(standardFontFor(generic, style.bold || !!reg?.bold, style.italic || !!reg?.italic));
    return { font, text: sanitizeWinAnsi(font, text), fauxBold: false, fauxItalic: false };
  }
}

const REPL: Record<string, string> = { '−': '-', '‐': '-', '‑': '-', ' ': ' ', '​': '' };

export function sanitizeWinAnsi(font: PDFFont, text: string): string {
  let out = '';
  for (const ch of text) {
    const c = REPL[ch] ?? ch;
    if (c === '\n') {
      out += c;
      continue;
    }
    try {
      font.encodeText(c);
      out += c;
    } catch {
      out += '?';
    }
  }
  return out;
}
