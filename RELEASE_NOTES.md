## Vellora PDF Studio 1.1.0

The first full release of Vellora PDF Studio, a cross-platform PDF viewer, editor, converter, form filler and signer. Every file is processed locally on your device and never uploaded.

### Downloads

| Platform | File |
|---|---|
| Windows (installer, x64 + ARM64) | `Vellora-PDF-Studio-1.1.0-win-*.exe` (`setup` is the installer; the other is portable) |
| macOS (Intel / Apple Silicon) | `Vellora-PDF-Studio-1.1.0-mac-*.dmg` |
| Linux | `.AppImage` (any distro), `.deb` (Debian/Ubuntu), `.rpm` (Fedora/openSUSE) |
| Android | `Vellora-PDF-Studio-android.apk` (debug-signed; allow "install unknown apps") |
| iOS | `Vellora-PDF-Studio-ios-simulator.zip`: Simulator build only. For a real iPhone/iPad, build and sign in Xcode (see README) |
| Web | `Vellora-PDF-Studio-web.zip`: static build you can host on any web server |

### Highlights
- **Read:** continuous, single, spread and book layouts; thumbnails, bookmarks, search, layers, attachments; presentation mode, reading filters, read-aloud.
- **Comment:** highlight, underline, strike, ink, shapes, clouds, arrows, notes with replies, stamps, distance/area measurement.
- **Edit content:** click any text to edit it in the PDF's original font. On save, the old glyphs are removed from the page, not covered up.
- **Forms, Fill & Sign:** fill and create fields; drawn, typed or uploaded signatures and initials.
- **Pages:** reorder, rotate, insert, extract, split, merge, crop, resize, headers/footers, Bates numbering, watermarks.
- **Protect:** AES-256 passwords with permissions, true redaction, sanitize.
- **Convert:** PDF ⇄ Word, Excel, PowerPoint, images, HTML, Markdown, text; OCR in 15 languages; compress; compare.

### Known limitations
- Desktop builds are **not code-signed**:
  - Windows SmartScreen: choose **More info → Run anyway**.
  - macOS: right-click the app and choose **Open**, or run `xattr -cr "/Applications/Vellora PDF Studio.app"`.
- OCR downloads its language data from a CDN the first time each language is used.
