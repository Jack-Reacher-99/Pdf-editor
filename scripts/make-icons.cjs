// Renders public/icon.svg into PNG icons for desktop (electron-builder) and mobile.
// Usage: node scripts/make-icons.cjs   (requires Playwright + Chromium)
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

(async () => {
  const root = path.join(__dirname, '..');
  const svg = fs.readFileSync(path.join(root, 'public/icon.svg'), 'utf8');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const render = async (size, out, pad = 0, bg = 'transparent') => {
    await page.setViewportSize({ width: size, height: size });
    const inner = size - pad * 2;
    await page.setContent(`<html><body style="margin:0;background:${bg}"><div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center">${svg.replace('<svg', `<svg width="${inner}" height="${inner}"`)}</div></body></html>`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await page.screenshot({ path: out, omitBackground: bg === 'transparent' });
  };
  await render(1024, path.join(root, 'build/icon.png'));
  await render(512, path.join(root, 'build/icons/512x512.png'));
  await render(256, path.join(root, 'build/icons/256x256.png'));
  await render(128, path.join(root, 'build/icons/128x128.png'));
  await render(64, path.join(root, 'build/icons/64x64.png'));
  await render(32, path.join(root, 'build/icons/32x32.png'));
  // mobile sources (icon-only and splash) for @capacitor/assets
  await render(1024, path.join(root, 'assets/icon-only.png'), 0, '#0f1115');
  await render(1024, path.join(root, 'assets/icon-foreground.png'), 220);
  await render(1024, path.join(root, 'assets/icon-background.png'), 1024, '#0f1115');
  await render(2732, path.join(root, 'assets/splash.png'), 1050, '#0f1115');
  await render(2732, path.join(root, 'assets/splash-dark.png'), 1050, '#0f1115');
  await browser.close();
  console.log('icons written');
})();
