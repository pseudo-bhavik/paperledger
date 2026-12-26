import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import './index.css';

function Root() {
  const [swReady, setSwReady] = useState(false);

  useEffect(() => {
    registerSW({
      immediate: true,
      onOfflineReady() {
        setSwReady(true);
      },
      onRegisteredSW() {
        if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
          setSwReady(true);
        }
      },
    });

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then(() => setSwReady(true))
        .catch(() => {
          // Leave offline indicator false if SW is unavailable.
        });
    }
  }, []);

  return <App swReady={swReady} />;
}

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element missing');
}

createRoot(rootEl).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
