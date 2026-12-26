import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import './index.css';

function Root() {
  const [swReady, setSwReady] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);

  useEffect(() => {
    const hadController = Boolean(
      typeof navigator !== 'undefined' &&
        'serviceWorker' in navigator &&
        navigator.serviceWorker.controller,
    );

    let registration: ServiceWorkerRegistration | undefined;
    registerSW({
      immediate: true,
      onOfflineReady() {
        setSwReady(true);
      },
      onNeedRefresh() {
        setUpdateAvailable(true);
      },
      onRegisteredSW(_url, reg) {
        registration = reg;
        if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
          setSwReady(true);
        }
        // Check right away for newer deployments instead of waiting for browser heuristics.
        void reg?.update().catch(() => {});
      },
    });

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void registration?.update().catch(() => {});
      }
    };
    const onControllerChange = () => {
      if (hadController) setUpdateAvailable(true);
    };

    document.addEventListener('visibilitychange', onVisible);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
      navigator.serviceWorker.ready
        .then(() => setSwReady(true))
        .catch(() => {
          // Leave offline indicator false if SW is unavailable.
        });
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      }
    };
  }, []);

  return (
    <>
      {updateAvailable && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-center gap-3 border-b border-ledger bg-ledger-soft px-4 py-2 text-xs text-ledger-dark"
        >
          <span>A newer version of PaperLedger is ready (finish/export any open file before reloading).</span>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-sm bg-ledger px-2.5 py-1 font-medium text-paper hover:bg-ledger-dark"
          >
            Reload to update
          </button>
        </div>
      )}
      <App swReady={swReady} />
    </>
  );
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
