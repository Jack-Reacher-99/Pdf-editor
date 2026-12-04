import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { restoreCustomFonts } from './core/fonts';
import { openAny } from './actions';
import { isElectron, isNative } from './platform';

restoreCustomFonts();
if (isElectron() && window.vellora!.platform === 'darwin') document.documentElement.classList.add('electron-mac');
createRoot(document.getElementById('root')!).render(<App />);

// Development / automation hook: open a PDF from ?open=<url>
const params = new URLSearchParams(location.search);
const url = params.get('open');
if (url) {
  fetch(url)
    .then((r) => r.arrayBuffer())
    .then((b) => openAny(decodeURIComponent(url.split('/').pop() || 'document.pdf'), new Uint8Array(b)));
}

// Android/iOS: files shared to / opened with the app arrive as URLs
if (isNative()) {
  Promise.all([import('@capacitor/core'), import('@capacitor/app')]).then(([{ Capacitor }, { App: CapApp }]) => {
    CapApp.addListener('appUrlOpen', async (ev) => {
      try {
        const res = await fetch(Capacitor.convertFileSrc(ev.url));
        await openAny(decodeURIComponent(ev.url.split('/').pop()?.split('?')[0] || 'document.pdf'), new Uint8Array(await res.arrayBuffer()));
      } catch (e) {
        console.error(e);
      }
    });
    // Android hardware back: close dialogs/palette first, then minimise
    CapApp.addListener('backButton', async () => {
      const { getState, setState, closeDialog } = await import('./store');
      const st = getState();
      if (st.dialog) closeDialog();
      else if (st.palette) setState({ palette: false });
      else CapApp.minimizeApp();
    });
  });
}

// Automation hook for end-to-end tests (enabled with ?debug)
if (params.has('debug')) {
  Promise.all([import('./store'), import('./actions')]).then(([store, actions]) => {
    (window as any).__vellora = { store, actions };
  });
}
