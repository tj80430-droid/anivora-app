import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { I18nProvider } from './i18n/I18nContext';
import './index.css';

if (typeof window !== 'undefined') {
  window.addEventListener('unhandledrejection', (event) => {
    // Prevent unhandled promise rejections (transient offline queries, network dropouts) from bubbling to red error badge
    event.preventDefault();
  });
  window.addEventListener('error', (event) => {
    // Suppress non-fatal ResizeObserver loops and third-party script quirks
    if (
      event.message?.includes('ResizeObserver') ||
      event.message?.includes('Script error') ||
      event.message?.includes('Loading chunk')
    ) {
      event.preventDefault();
    }
  });

  if ('caches' in window) {
    try {
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((k) => k !== 'anivora-pwa-v6' && k !== 'anivora-stream-cache-v1')
              .map((k) => caches.delete(k).catch(() => {}))
          )
        )
        .catch(() => {});
    } catch {
      // ignore partitioned storage restriction errors in iframes
    }
  }
}

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let isEmbeddedIframe = false;
  try {
    isEmbeddedIframe = window.self !== window.top;
  } catch {
    isEmbeddedIframe = true;
  }
  if (!isEmbeddedIframe) {
    const registerSw = () => {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then((reg) => {
          reg.update().catch(() => {});
        })
        .catch(() => {});
    };
    if (document.readyState === 'complete') {
      registerSw();
    } else {
      window.addEventListener('load', registerSw, { once: true });
    }
  }
}

createRoot(document.getElementById('root')!).render(
  <I18nProvider>
    <App />
  </I18nProvider>
);

