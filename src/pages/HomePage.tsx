import { ROUTE_PATHS, type RouteId } from '../lib/routes';
import { IconCheck, IconLock, IconShield, IconUpload } from '../components/Icons';

interface HomePageProps {
  onNavigate: (route: RouteId) => void;
}

const STEPS = [
  {
    step: '01',
    title: 'Upload',
    body: 'Drop digital PDFs, scanned PDFs, JPG/PNG/TIFF photos, Excel, or CSV bank statements. Everything is read in browser memory.',
  },
  {
    step: '02',
    title: 'Unlock and read',
    body: 'PDF passwords stay strictly in memory. Pages with a clean text layer are extracted directly; garbled or scanned pages run dual-engine local OCR.',
  },
  {
    step: '03',
    title: 'Review and classify',
    body: 'Every row is checked to the paisa against the running balance chain and independent readings. Export stays locked until checks pass or you confirm flagged cells.',
  },
  {
    step: '04',
    title: 'Export and import',
    body: 'Generate Tally XML (plus Excel, CSV, JSON, and reconciliation report), verified by an automatic round-trip parse before download.',
  },
];

const FAQS = [
  {
    q: 'Does my bank statement get uploaded to a server?',
    a: 'No. Conversion, OCR, validation, and Tally XML generation run entirely inside your browser. Session-only mode is ON by default, so statement rows and page images are not written to IndexedDB either. The sole optional network feature is an unticked-by-default sanitised beta diagnostic report (/api/report), which never contains file contents.',
  },
  {
    q: 'Why does the app say Beta and "Not yet verified with real files"?',
    a: 'Current development uses synthetic digital statements and synthetic degraded scans with known ground truth. Bank templates and Tally export profiles will only be marked verified after passing tests against real bank exports and real Tally imports.',
  },
  {
    q: 'Can PaperLedger guarantee zero errors?',
    a: 'No automated reader can guarantee perfection on every damaged photo or stamp-covered page. Instead, PaperLedger cross-checks independent engines, exact integer-paise arithmetic, totals, and references—and locks export whenever evidence disagrees so you verify the crop yourself.',
  },
  {
    q: 'Are MCS exports supported?',
    a: 'Not yet. We will not guess the MCS format; MCS support will only be added after a format specification and sample file are provided and tested.',
  },
];

export function HomePage({ onNavigate }: HomePageProps) {
  const go = (e: React.MouseEvent<HTMLAnchorElement>, target: RouteId) => {
    e.preventDefault();
    onNavigate(target);
  };

  return (
    <div className="space-y-16">
      <section className="grid gap-10 border-b border-rule pb-14 lg:grid-cols-12 lg:items-center">
        <div className="lg:col-span-7">
          <p className="m-0 mb-3 inline-flex items-center gap-2 text-xs font-medium tracking-[0.08em] uppercase text-ledger">
            <IconShield className="h-4 w-4" />
            Browser-only · Offline-capable PWA · Beta
          </p>
          <h1 className="m-0 font-serif text-4xl leading-[1.12] font-medium text-ink sm:text-5xl">
            Bank statements to Tally, checked to the paisa on your own device.
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-relaxed text-ink-muted sm:text-lg">
            PaperLedger converts Indian bank statements into verified Tally XML, Excel, CSV, and
            JSON—without uploading your financial documents or guessing uncertain numbers.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-4">
            <a
              href={ROUTE_PATHS.converter}
              onClick={(e) => go(e, 'converter')}
              className="inline-flex items-center gap-2 rounded-sm bg-ledger px-5 py-2.5 text-sm font-medium text-paper no-underline transition-colors hover:bg-ledger-dark"
            >
              Open Converter workspace
            </a>
            <a
              href={ROUTE_PATHS.privacy}
              onClick={(e) => go(e, 'privacy')}
              className="inline-flex items-center gap-2 rounded-sm border border-rule-strong px-5 py-2.5 text-sm font-medium text-ink no-underline transition-colors hover:bg-paper-deep"
            >
              Review privacy controls
            </a>
          </div>
        </div>

        <div className="lg:col-span-5">
          <div className="border border-dashed border-rule-strong bg-paper-white p-8 text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-sm border border-rule bg-paper-deep text-ledger">
              <IconUpload className="h-5 w-5" />
            </div>
            <h2 className="m-0 font-serif text-xl font-medium text-ink">
              Ready to convert
            </h2>
            <p className="mt-2 mb-5 text-sm text-ink-muted">
              Digital PDF, scanned image/TIFF dual-engine OCR, Excel/CSV, per-company ledger rules,
              Contra pairing, post-import Tally reconciliation, and round-trip-checked Tally XML
              exports run locally in your browser.
            </p>
            <a
              href={ROUTE_PATHS.converter}
              onClick={(e) => go(e, 'converter')}
              className="text-sm font-medium text-ledger underline underline-offset-4 hover:text-ledger-dark"
            >
              Open Converter &amp; upload statements
            </a>
          </div>
        </div>
      </section>

      <section aria-labelledby="how-heading">
        <div className="mb-8 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="how-heading" className="m-0 font-serif text-3xl font-medium text-ink">
            How it works
          </h2>
          <span className="text-xs font-medium tracking-[0.06em] uppercase text-ink-muted">
            Four-stage local ledger pipeline
          </span>
        </div>
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((item) => (
            <div key={item.step} className="border-t-2 border-ink pt-4">
              <span className="font-mono text-xs font-medium text-ledger tabular-nums">
                {item.step}
              </span>
              <h3 className="mt-1 mb-2 font-serif text-xl font-medium text-ink">{item.title}</h3>
              <p className="m-0 text-sm text-ink-muted">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section
        aria-labelledby="privacy-heading"
        className="grid gap-8 border-y border-rule py-12 md:grid-cols-12"
      >
        <div className="md:col-span-5">
          <h2 id="privacy-heading" className="m-0 font-serif text-3xl font-medium text-ink">
            Built so private statements never leave your machine
          </h2>
          <p className="mt-3 text-sm text-ink-muted">
            Every font, script, WebAssembly module, and OCR model is self-hosted. A strict
            Content-Security-Policy blocks third-party origins at the browser level.
          </p>
        </div>
        <div className="md:col-span-7">
          <ul className="m-0 grid list-none gap-4 p-0 sm:grid-cols-2">
            {[
              {
                icon: IconLock,
                title: 'Session-only by default',
                desc: 'Statement rows and page images stay in RAM and are not saved to IndexedDB unless you turn this off.',
              },
              {
                icon: IconCheck,
                title: 'Integer-paise arithmetic',
                desc: 'Balances and totals are computed as exact integer paise—never floating point.',
              },
              {
                icon: IconShield,
                title: 'No silent edits',
                desc: 'Self-healing fixes apply only with a unique dual-read passing combination, logged and reversible.',
              },
              {
                icon: IconCheck,
                title: 'Explicit opt-in diagnostics',
                desc: 'Only sanitised technical counts may ever leave the browser, and only if you opt in.',
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <li key={item.title} className="border border-rule bg-paper-white p-4">
                  <div className="mb-1.5 flex items-center gap-2 text-ledger">
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="text-sm font-semibold text-ink">{item.title}</span>
                  </div>
                  <p className="m-0 text-xs leading-relaxed text-ink-muted">{item.desc}</p>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      <section aria-labelledby="faq-heading">
        <h2 id="faq-heading" className="m-0 mb-6 font-serif text-3xl font-medium text-ink">
          Frequently asked questions
        </h2>
        <div className="divide-y divide-rule border-y border-rule">
          {FAQS.map((item) => (
            <details key={item.q} className="group py-4">
              <summary className="cursor-pointer list-none font-serif text-lg font-medium text-ink marker:hidden">
                <span className="flex items-center justify-between gap-4">
                  <span>{item.q}</span>
                  <span
                    aria-hidden="true"
                    className="font-mono text-sm text-ledger transition-transform group-open:rotate-45"
                  >
                    +
                  </span>
                </span>
              </summary>
              <p className="mt-2 mb-1 max-w-3xl text-sm text-ink-muted">{item.a}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}
