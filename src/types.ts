// Shared types for Vellora PDF Studio
// All overlay geometry is stored in "page view space": the page's viewport at
// scale 1 (PDF points, origin top-left, page /Rotate already applied).

export type Mode =
  | 'read'
  | 'annotate'
  | 'edit'
  | 'forms'
  | 'sign'
  | 'organize'
  | 'protect'
  | 'convert';

export type Tool =
  | 'select'
  | 'pan'
  | 'highlight'
  | 'underline'
  | 'strikeout'
  | 'squiggly'
  | 'ink'
  | 'marker'
  | 'eraser'
  | 'rect'
  | 'ellipse'
  | 'line'
  | 'arrow'
  | 'polygon'
  | 'cloud'
  | 'text'
  | 'callout'
  | 'note'
  | 'stamp'
  | 'image'
  | 'link'
  | 'measure'
  | 'area'
  | 'editText'
  | 'addText'
  | 'whiteout'
  | 'redact'
  | 'crop'
  | 'field-text'
  | 'field-multiline'
  | 'field-check'
  | 'field-radio'
  | 'field-dropdown'
  | 'field-signature'
  | 'field-date'
  | 'signature'
  | 'initials'
  | 'checkmark'
  | 'crossmark'
  | 'dot'
  | 'date';

export interface Pt { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }

export type FontFamilyKey =
  | 'Helvetica'
  | 'Times'
  | 'Courier'
  | `custom:${string}`
  | `embedded:${string}`;

export interface TextStyle {
  font: FontFamilyKey;
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline?: boolean;
  strike?: boolean;
  align?: 'left' | 'center' | 'right';
  lineHeight?: number;
  letterSpacing?: number;
  bg?: string | null;
}

interface Base {
  id: string;
  page: number; // page index in current document
  author?: string;
  created?: number;
  comment?: string; // attached comment / reply text
  replies?: { author: string; text: string; time: number }[];
  status?: 'none' | 'accepted' | 'rejected' | 'completed' | 'cancelled';
  locked?: boolean;
  hidden?: boolean;
}

export interface MarkupObj extends Base {
  type: 'highlight' | 'underline' | 'strikeout' | 'squiggly';
  rects: Rect[];
  color: string;
  opacity: number;
  text?: string;
}

export interface InkObj extends Base {
  type: 'ink';
  paths: Pt[][];
  color: string;
  width: number;
  opacity: number;
}

export interface ShapeObj extends Base {
  type: 'rect' | 'ellipse' | 'cloud';
  rect: Rect;
  stroke: string;
  fill: string | null;
  width: number;
  opacity: number;
  dash?: boolean;
  radius?: number;
}

export interface LineObj extends Base {
  type: 'line' | 'arrow' | 'measure';
  a: Pt;
  b: Pt;
  stroke: string;
  width: number;
  opacity: number;
  dash?: boolean;
  label?: string;
}

export interface PolyObj extends Base {
  type: 'polygon' | 'area';
  points: Pt[];
  stroke: string;
  fill: string | null;
  width: number;
  opacity: number;
  closed: boolean;
  label?: string;
}

export interface TextObj extends Base {
  type: 'text' | 'callout';
  rect: Rect;
  text: string;
  style: TextStyle;
  border?: string | null;
  anchor?: Pt; // callout leader target
  rotation?: number;
}

export interface NoteObj extends Base {
  type: 'note';
  at: Pt;
  color: string;
  text: string;
  icon: 'Comment' | 'Note' | 'Key' | 'Help' | 'Insert' | 'Paragraph';
}

export interface StampObj extends Base {
  type: 'stamp';
  rect: Rect;
  label: string;
  sub?: string;
  color: string;
  rotation?: number;
}

export interface ImageObj extends Base {
  type: 'image' | 'signature';
  rect: Rect;
  src: string; // data URL (png/jpeg)
  opacity: number;
  rotation?: number;
}

export interface LinkObj extends Base {
  type: 'link';
  rect: Rect;
  url?: string;
  toPage?: number;
}

export interface TextEditObj extends Base {
  type: 'textedit';
  /** original run bounds that will be covered */
  cover: Rect;
  /** where the new text is drawn (top-left of text box) */
  rect: Rect;
  baseline: number; // y of baseline inside page view space
  original: string;
  text: string;
  style: TextStyle;
  coverColor: string;
  sourceFontId?: string; // pdf.js loaded font id
}

export interface WhiteoutObj extends Base {
  type: 'whiteout';
  rect: Rect;
  color: string;
}

export interface RedactObj extends Base {
  type: 'redact';
  rect: Rect;
  fill: string;
  overlayText?: string;
}

export type FieldKind = 'text' | 'multiline' | 'check' | 'radio' | 'dropdown' | 'signature' | 'date';
export interface FieldObj extends Base {
  type: 'field';
  kind: FieldKind;
  rect: Rect;
  name: string;
  options?: string[];
  required?: boolean;
  value?: string;
  group?: string;
  fontSize?: number;
}

export type PdfObject =
  | MarkupObj
  | InkObj
  | ShapeObj
  | LineObj
  | PolyObj
  | TextObj
  | NoteObj
  | StampObj
  | ImageObj
  | LinkObj
  | TextEditObj
  | WhiteoutObj
  | RedactObj
  | FieldObj;

export interface PageInfo {
  width: number; // view width at scale 1
  height: number;
  rotation: number;
}

export interface Bookmark {
  id: string;
  title: string;
  page: number;
  level: number;
}

export interface DocMeta {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
}

export interface FormFieldWidget {
  id: string;
  name: string;
  page: number;
  rect: Rect;
  kind: 'text' | 'check' | 'radio' | 'choice' | 'signature' | 'button';
  multiline?: boolean;
  options?: { value: string; label: string }[];
  exportValue?: string;
  readOnly?: boolean;
  combo?: boolean;
  maxLen?: number;
  fontSize?: number;
}

export interface Snapshot {
  bytes: Uint8Array;
  objects: PdfObject[];
  formValues: Record<string, string | boolean>;
  bookmarks: Bookmark[] | null;
  meta: DocMeta | null;
  label: string;
}

export interface SearchHit {
  page: number;
  rects: Rect[];
  context: string;
}
