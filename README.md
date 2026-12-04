# Vellora PDF Studio

A cross-platform PDF **viewer, editor, converter, form filler and signer**. One codebase runs on **Windows, macOS, Linux** (Electron), **Android and iOS** (Capacitor) and the **web**.

Vellora doesn't use the usual ribbon-and-toolbar layout. It is organised into **studios**: a left mode rail (Read, Comment, Edit, Forms, Sign, Pages, Protect, Convert). Each studio has a floating **tool capsule** at the bottom of the canvas, and a context-aware **inspector** on the right. A **command palette** (`Ctrl/⌘ K`) can run every action in the app. There are four themes: Ink, Paper, Aurora and High-contrast. On phones the rail becomes a bottom navigation bar.

## Download

Get the latest installers from the [**Releases** page](https://github.com/Jack-Reacher-99/Pdf-editor/releases/latest):

| Platform | File |
|---|---|
| Windows | `…-win-x64-setup.exe` / `…-win-arm64-setup.exe` (installer) or `…-win-portable.exe` |
| macOS | `…-mac-arm64.dmg` (Apple Silicon) / `…-mac-x64.dmg` (Intel) |
| Linux | `.AppImage`, `.deb`, `.rpm` |
| Android | `Vellora-PDF-Studio-android.apk` |
| iOS | build from source in Xcode (see below); the release includes a Simulator build |

Desktop builds are unsigned. On Windows choose *More info → Run anyway*; on macOS right-click the app and choose *Open*.

---

## Features

### Read
- Fast pdf.js rendering, lazy-loaded per page with an off-screen canvas, selectable text layer and HiDPI support.
- Continuous, single-page, two-page spread and book (cover alone) layouts.
- Fit width / fit page / actual size, Ctrl+wheel and pinch zoom, and hand-tool panning.
- Thumbnails, outline/bookmarks, comments list, full-text search with hit highlighting, form-field list, attachments, and optional-content layers.
- Presentation mode, Night/Sepia/Grayscale reading filters, read-aloud (speech synthesis), go-to-page, and multiple documents in tabs.
- Password-protected PDFs: AES/RC4 decryption on open, and security is preserved on save.

### Comment / annotate
- Highlight, underline, strikeout and squiggly on text.
- Freehand ink, rectangle, ellipse, cloud, line, arrow, polygon and polyline.
- Text box, callout, sticky note with replies and status, stamps (built-in and custom), images, and links.
- Measuring tools (distance, perimeter, area) with scale and units.
- Every object can be moved, resized, rotated, z-ordered, locked, copied, pasted and duplicated, with full undo/redo.
- Comments panel with filters, statuses and threaded replies, plus a printable comment summary export.
- Notes and links are saved as real PDF annotations, so they work in any reader.

### Edit content (font-faithful)
- Click any line of existing text to edit it in place. Vellora picks up the **original embedded font**, size, colour, letter spacing and position from the PDF.
- On save, the **original glyphs are removed from the page content stream** (not merely painted over), and the new text is written with the PDF's own embedded font when it covers the glyphs. If it doesn't, Vellora uses the closest standard font with faux bold/italic.
- Full text styling: font family (standard, PDF-embedded, or your own uploaded TTF/OTF), size, colour, bold, italic, underline, strike, alignment, letter spacing and line height.
- Add new text, images and whiteout. Also: font manager, and flatten edits into the page.

### Forms
- Fill existing AcroForm text fields, checkboxes, radio groups, dropdowns and list boxes.
- Create new fields: single-line and multi-line text, checkbox, radio, dropdown, date and signature.
- Reset/clear the form, export/import form data as JSON, and flatten fields.

### Fill & Sign
- Draw, type (several script fonts) or upload a signature or initials. Signatures are trimmed and saved for reuse.
- One-click placement of signatures, initials, date, text, ✓/✗ marks and dots.

### Pages / organize
- Drag-to-reorder grid with multi-select.
- Rotate, delete, duplicate, reverse, insert blank, insert from file, and extract.
- Split by ranges, every N pages, or bookmarks. Merge several files.
- Crop, resize to a paper size (A-series, Letter, Legal…).
- Headers and footers with tokens (`{page}`, `{pages}`, `{roman}`, `{date}`, `{file}`…), Bates numbering, text/image watermarks (tile, angle, opacity, behind content), and page backgrounds.

### Protect
- Password encryption (AES-256) with permissions: printing, copying, editing, annotating, form filling.
- Remove security.
- **True redaction**: mark areas or search-and-redact (text and regex). Affected pages are rasterised, so the underlying text is gone.
- Sanitize: strip metadata, JavaScript, attachments and hidden data.
- Document properties and metadata editor.

### Convert
- **PDF → Word (.docx)**: flowing mode (styled paragraphs, headings, fonts) or exact mode (page images).
- **PDF → Excel (.xlsx)** and CSV, with table detection by column clustering.
- **PDF → PowerPoint (.pptx)**: picture slides or editable text slides.
- **PDF → images**: PNG, JPG, WebP (zipped for multi-page documents), plus SVG, plain text, Markdown, HTML and JSON (structured text with positions and fonts).
- **Anything → PDF**: images (PNG/JPG/GIF/WebP/BMP/SVG), Word .docx (text, styles, tables, images), Excel/CSV, PowerPoint .pptx, HTML, Markdown, RTF, text and JSON.
- **OCR** for 15 languages (Tesseract). It adds an invisible, searchable and selectable text layer to scanned PDFs.
- **Compress / optimise**: lossless, balanced (JPEG re-encode) and strong.
- **Compare** two PDFs with a word-level diff.

---

## Project layout

```
src/
  core/          PDF engine (no UI)
    pdfjs.ts       loading & rendering (pdf.js)
    text.ts        text extraction, line runs, search
    fonts.ts       font registry + embedding (PDF fonts, custom fonts, fallbacks)
    content.ts     content-stream surgery (removes original text under edits)
    export.ts      writes all annotations/edits/forms into the PDF (pdf-lib)
    pageops.ts     page operations, watermark, Bates, redaction, compress, encrypt…
    convert.ts     PDF ⇄ Word/Excel/PowerPoint/images/HTML/Markdown…
    ocr.ts         OCR (tesseract.js)
    compare.ts     document diff
  components/    React UI (viewer, page overlay, studios, inspector, dialogs)
  store.ts       app state, undo/redo
  actions.ts     every command (also feeds the command palette & menus)
  platform.ts    Electron / Capacitor / web file & print abstraction
electron/        desktop shell (main process + preload bridge)
scripts/         asset copy, icon generation, native-project patching
.github/workflows/build.yml   CI builds for every platform
```

---

## Building

**Requirements:** Node.js 22+ (Node **24+** for the Capacitor CLI that mobile builds use) and npm.

```bash
npm install          # also copies pdf.js fonts/cmaps/wasm into public/pdfjs
npm run dev          # web dev server at http://localhost:5173
npm run build        # type-check + production web build in dist/
```

### Desktop (Windows / macOS / Linux)

```bash
npm run electron:dev   # run the desktop app locally
npm run dist:win       # → release/*.exe   (NSIS installer + portable)    run on Windows
npm run dist:mac       # → release/*.dmg, *.zip (Intel + Apple Silicon)    run on macOS
npm run dist:linux     # → release/*.AppImage, *.deb, *.rpm               run on Linux
```

Installers register Vellora as a handler for `.pdf` files. The app accepts files from the command line, from Finder/Explorer "Open with", and by drag-and-drop. Code signing is off by default; to sign, set the usual electron-builder variables (`CSC_LINK`, `CSC_KEY_PASSWORD`, and `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` for notarisation).

### Android

Requires Android Studio / the Android SDK and JDK 21.

```bash
npx cap add android            # first time only
npm run android:build          # → android/app/build/outputs/apk/debug/app-debug.apk
npx cap open android           # open in Android Studio to sign / publish (AAB)
```

### iOS

Requires macOS with Xcode.

```bash
npx cap add ios                # first time only
npm run ios:open               # syncs, patches Info.plist, opens Xcode → Run / Archive
```

`scripts/patch-native.mjs` (run by the scripts above) registers the app as a PDF handler: Android "Open with / Share" intent filters, and iOS document types with Files-app sharing. App icons and splash screens are generated from `assets/` with `npx @capacitor/assets generate`.

### Icons

`npm run icons` renders `public/icon.svg` into `build/` (desktop) and `assets/` (mobile). It needs Playwright.

### Continuous integration

`.github/workflows/build.yml` builds every target on each push:
- web bundle
- Windows installer
- macOS DMG
- Linux AppImage, deb and rpm
- Android debug APK
- unsigned iOS simulator build

Download the outputs from the workflow run's **Artifacts**. 

#### Publishing a release

To publish a release, use either of these:
- **From the GitHub website:** open **Actions → Build all platforms → Run workflow**. Pick the branch, enter a tag such as `v1.1.0`, and click **Run workflow**.
- **From the command line:** `git tag v1.1.0 && git push origin v1.1.0`.

Either way, the workflow builds every platform and then creates the GitHub Release with all installers and `RELEASE_NOTES.md` attached.

---

## Notes

- All processing happens **locally**: documents are never uploaded. The one exception is OCR, which downloads the Tesseract engine and language data from a CDN the first time each language is used.
- Keyboard: `Ctrl/⌘ K` command palette, `1`–`8` switch studios, single-letter tool keys (shown in tooltips), `Space` to pan, and `?` for the full shortcut list.

License: MIT
