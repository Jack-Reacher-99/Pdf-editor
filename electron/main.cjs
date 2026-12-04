// Vellora PDF Studio — desktop shell (Windows, macOS, Linux)
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');

const DIST = path.join(__dirname, '..', 'dist');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2', '.icc': 'application/vnd.iccprofile',
  '.pdf': 'application/pdf', '.traineddata': 'application/octet-stream', '.gz': 'application/gzip',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

/** @type {Map<number, boolean>} */
const dirty = new Map();
const pendingFiles = [];
let mainWindow = null;

const isPdfArg = (a) => typeof a === 'string' && !a.startsWith('-') && /\.(pdf|png|jpe?g|gif|webp|bmp|tiff?|docx|xlsx|xls|csv|pptx|txt|md|html?|rtf|json|svg)$/i.test(a) && fs.existsSync(a);

function sendFile(win, file) {
  try {
    const data = fs.readFileSync(file);
    win.webContents.send('vellora:open-file', { name: path.basename(file), path: file, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) });
  } catch (e) {
    dialog.showErrorBox('Could not open file', `${file}\n${e.message}`);
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 720,
    minHeight: 480,
    title: 'Vellora PDF Studio',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1115' : '#f5f3ee',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL('app://vellora/index.html');
  win.webContents.on('did-finish-load', () => {
    while (pendingFiles.length) sendFile(win, pendingFiles.shift());
  });
  // external links open in the system browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://')) {
      e.preventDefault();
      if (/^(https?|mailto):/.test(url)) shell.openExternal(url);
    }
  });
  win.on('close', (e) => {
    if (!dirty.get(win.webContents.id)) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Discard changes and quit', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: 'You have unsaved changes.',
      detail: 'Close Vellora anyway? Unsaved edits will be lost.',
    });
    if (choice === 1) e.preventDefault();
  });
  win.on('closed', () => {
    dirty.delete(win.webContents?.id);
    if (mainWindow === win) mainWindow = null;
  });
  mainWindow = win;
  return win;
}

// ------------------------------------------------------------------ menu

function buildMenu() {
  const isMac = process.platform === 'darwin';
  // Accelerators are shown for discoverability; the renderer handles the actual keys.
  const c = (label, cmd, accelerator) => ({
    label,
    accelerator,
    registerAccelerator: false,
    click: () => BrowserWindow.getFocusedWindow()?.webContents.send('vellora:menu', cmd),
  });
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        c('Open…', 'file.open', 'CmdOrCtrl+O'),
        c('New Blank PDF', 'file.new', 'CmdOrCtrl+N'),
        c('Create PDF from Files…', 'file.create'),
        { type: 'separator' },
        c('Save', 'file.save', 'CmdOrCtrl+S'),
        c('Save As…', 'file.saveas', 'CmdOrCtrl+Shift+S'),
        c('Export / Convert…', 'file.export', 'CmdOrCtrl+E'),
        { type: 'separator' },
        c('Print…', 'file.print', 'CmdOrCtrl+P'),
        c('Properties…', 'file.props', 'CmdOrCtrl+D'),
        { type: 'separator' },
        c('Close Document', 'file.close', 'CmdOrCtrl+W'),
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit' }]),
      ],
    },
    {
      label: 'Edit',
      submenu: [
        c('Undo', 'edit.undo', 'CmdOrCtrl+Z'),
        c('Redo', 'edit.redo', 'CmdOrCtrl+Shift+Z'),
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        c('Duplicate', 'edit.dup', 'CmdOrCtrl+J'),
        c('Delete', 'edit.delete'),
        { type: 'separator' },
        c('Find…', 'edit.find', 'CmdOrCtrl+F'),
        c('Command Palette…', 'app.palette', 'CmdOrCtrl+K'),
        { type: 'separator' },
        c('Preferences…', 'app.settings', 'CmdOrCtrl+,'),
      ],
    },
    {
      label: 'View',
      submenu: [
        c('Zoom In', 'view.zoomin', 'CmdOrCtrl+='),
        c('Zoom Out', 'view.zoomout', 'CmdOrCtrl+-'),
        c('Actual Size', 'view.actual', 'CmdOrCtrl+0'),
        c('Fit Width', 'view.fitw', 'CmdOrCtrl+1'),
        c('Fit Page', 'view.fitp', 'CmdOrCtrl+2'),
        { type: 'separator' },
        c('Continuous', 'view.cont'),
        c('Single Page', 'view.single'),
        c('Two-Page Spread', 'view.two'),
        c('Book Spread', 'view.book'),
        { type: 'separator' },
        c('Presentation Mode', 'view.present', 'F5'),
        c('Toggle Navigator', 'view.sidebar', 'F4'),
        c('Toggle Inspector', 'view.inspector', 'F6'),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
      ],
    },
    {
      label: 'Studios',
      submenu: [
        c('Read', 'mode.read', 'CmdOrCtrl+Alt+1'),
        c('Annotate', 'mode.annotate', 'CmdOrCtrl+Alt+2'),
        c('Edit Content', 'mode.edit', 'CmdOrCtrl+Alt+3'),
        c('Forms', 'mode.forms', 'CmdOrCtrl+Alt+4'),
        c('Fill & Sign', 'mode.sign', 'CmdOrCtrl+Alt+5'),
        c('Organize Pages', 'mode.organize', 'CmdOrCtrl+Alt+6'),
        c('Protect & Redact', 'mode.protect', 'CmdOrCtrl+Alt+7'),
        c('Convert', 'mode.convert', 'CmdOrCtrl+Alt+8'),
      ],
    },
    {
      label: 'Pages',
      submenu: [
        c('Rotate Clockwise', 'page.rotr'),
        c('Rotate Counter-clockwise', 'page.rotl'),
        c('Insert Blank Page', 'page.blank'),
        c('Insert from File…', 'page.insert'),
        c('Extract Pages…', 'page.extract'),
        c('Split Document…', 'page.split'),
        c('Merge Files…', 'page.merge'),
        c('Delete Pages', 'page.del'),
        { type: 'separator' },
        c('Crop…', 'page.crop'),
        c('Resize / Paper Size…', 'page.resize'),
        c('Header, Footer & Page Numbers…', 'page.number'),
        c('Bates Numbering…', 'page.bates'),
        c('Watermark…', 'page.watermark'),
        c('Background…', 'page.background'),
      ],
    },
    {
      label: 'Tools',
      submenu: [
        c('Recognise Text (OCR)…', 'tool.ocr'),
        c('Compress / Optimise…', 'tool.compress'),
        c('Compare Documents…', 'tool.compare'),
        { type: 'separator' },
        c('Encrypt with Password…', 'tool.protect'),
        c('Remove Security', 'tool.unprotect'),
        c('Find & Redact…', 'tool.redactsearch'),
        c('Apply Redactions', 'tool.redactapply'),
        c('Sanitize Document', 'tool.sanitize'),
        { type: 'separator' },
        c('Flatten Form Fields', 'tool.flattenforms'),
        c('Export Form Data', 'tool.exportform'),
        c('Import Form Data', 'tool.importform'),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [c('Keyboard Shortcuts', 'app.shortcuts'), c('About Vellora', 'app.about')],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------ IPC

ipcMain.handle('vellora:open', async (e, opts = {}) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile', ...(opts.multi ? ['multiSelections'] : [])],
    filters: [...(opts.filters || []), { name: 'All files', extensions: ['*'] }],
  });
  if (r.canceled) return [];
  return r.filePaths.map((p) => {
    const d = fs.readFileSync(p);
    return { name: path.basename(p), path: p, data: d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) };
  });
});

ipcMain.handle('vellora:save', async (e, opts) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showSaveDialog(win, { defaultPath: opts.defaultPath, filters: opts.filters });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, Buffer.from(opts.data));
  return r.filePath;
});

ipcMain.handle('vellora:write', async (_e, file, data) => {
  fs.writeFileSync(file, Buffer.from(data));
  return true;
});

ipcMain.handle('vellora:read', async (_e, file) => {
  const d = fs.readFileSync(file);
  return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength);
});

ipcMain.on('vellora:title', (e, t) => BrowserWindow.fromWebContents(e.sender)?.setTitle(String(t)));
ipcMain.on('vellora:dirty', (e, d) => {
  dirty.set(e.sender.id, !!d);
  const win = BrowserWindow.fromWebContents(e.sender);
  if (process.platform === 'darwin') win?.setDocumentEdited(!!d);
});
ipcMain.on('vellora:reveal', (_e, p) => shell.showItemInFolder(p));

// Print: load the PDF in a hidden window using Chromium's built-in PDF viewer, then print
ipcMain.handle('vellora:print', async (_e, data) => {
  const tmp = path.join(app.getPath('temp'), `vellora-print-${Date.now()}.pdf`);
  fs.writeFileSync(tmp, Buffer.from(data));
  const pw = new BrowserWindow({ show: false, webPreferences: { plugins: true } });
  await pw.loadURL('file://' + tmp);
  await new Promise((r) => setTimeout(r, 800));
  await new Promise((resolve) => {
    pw.webContents.print({ silent: false, printBackground: true }, () => resolve());
  });
  pw.destroy();
  fs.rm(tmp, () => {});
});

// ------------------------------------------------------------------ lifecycle

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const win = mainWindow || createWindow();
    if (win.isMinimized()) win.restore();
    win.focus();
    argv.slice(1).filter(isPdfArg).forEach((f) => sendFile(win, f));
  });

  // macOS: files dropped on the dock icon / opened from Finder
  app.on('open-file', (e, file) => {
    e.preventDefault();
    if (mainWindow && !mainWindow.webContents.isLoading()) sendFile(mainWindow, file);
    else pendingFiles.push(file);
  });

  process.argv.slice(1).filter(isPdfArg).forEach((f) => pendingFiles.push(f));

  app.whenReady().then(() => {
    protocol.handle('app', async (req) => {
      const url = new URL(req.url);
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      const file = path.normalize(path.join(DIST, rel));
      if (!file.startsWith(DIST)) return new Response('Forbidden', { status: 403 });
      try {
        const body = await fs.promises.readFile(file);
        return new Response(body, { headers: { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' } });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (!BrowserWindow.getAllWindows().length) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
