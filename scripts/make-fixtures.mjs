// Generates test PDFs used for automated UI checks.
import { PDFDocument, StandardFonts, rgb, degrees } from '@cantoo/pdf-lib';
import { writeFileSync, mkdirSync } from 'node:fs';
const out = process.argv[2] ?? 'scripts/fixtures';
mkdirSync(out, { recursive: true });
const doc = await PDFDocument.create();
const times = await doc.embedFont(StandardFonts.TimesRoman);
const timesB = await doc.embedFont(StandardFonts.TimesRomanBold);
const helv = await doc.embedFont(StandardFonts.Helvetica);
for (let i = 0; i < 4; i++) {
  const p = doc.addPage([612, 792]);
  p.drawText(`Quarterly Report — Section ${i + 1}`, { x: 72, y: 720, size: 22, font: timesB, color: rgb(0.1, 0.1, 0.3) });
  p.drawText('The quick brown fox jumps over the lazy dog. Revenue grew 12% year over year.', { x: 72, y: 680, size: 12, font: times });
  p.drawText('Contact: finance@example.com  Phone: +1 555 123 4567', { x: 72, y: 660, size: 11, font: helv });
  const rows = [['Region', 'Q1', 'Q2', 'Q3'], ['North', '120', '135', '150'], ['South', '98', '101', '120'], ['West', '77', '83', '95']];
  rows.forEach((r, ri) => r.forEach((c, ci) => p.drawText(c, { x: 72 + ci * 110, y: 600 - ri * 22, size: 11, font: ri === 0 ? timesB : helv })));
  p.drawRectangle({ x: 72, y: 300, width: 200, height: 120, color: rgb(0.85, 0.92, 1) });
}
doc.getPage(3).setRotation(degrees(90));
const form = doc.getForm();
const p0 = doc.getPage(0);
p0.drawText('Name:', { x: 72, y: 250, size: 12, font: helv });
const tf = form.createTextField('applicant.name');
tf.addToPage(p0, { x: 130, y: 244, width: 200, height: 20 });
const cb = form.createCheckBox('agree');
cb.addToPage(p0, { x: 130, y: 214, width: 14, height: 14 });
p0.drawText('I agree', { x: 150, y: 216, size: 12, font: helv });
const dd = form.createDropdown('country');
dd.addOptions(['Sri Lanka', 'India', 'USA']);
dd.addToPage(p0, { x: 130, y: 180, width: 120, height: 20 });
doc.setTitle('Vellora fixture');
writeFileSync(`${out}/sample.pdf`, await doc.save());
console.log('fixtures written');
