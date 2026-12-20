import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/instrument-sans';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { t } from './lib/i18n';

function BrandMark() {
  return (
    <span className="wordmark-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <rect x="3" y="5" width="18" height="14" rx="3" fill="currentColor" />
        <path d="M10 9.2v5.6l4.7-2.8L10 9.2Z" fill="#102a25" />
      </svg>
    </span>
  );
}

function Landing() {
  return (
    <div className="landing-shell">
      <header className="landing-top">
        <span className="wordmark">
          <BrandMark />
          ReelGate
        </span>
        <span className="landing-note">{t('landing.note')}</span>
      </header>
      <main className="landing-main">
        <p className="landing-kicker">{t('landing.kicker')}</p>
        <h1 className="landing-title">{t('landing.title')}</h1>
        <p className="landing-copy">{t('landing.copy')}</p>
        <div className="landing-screen" aria-hidden="true">
          <div className="landing-screen-inner">
            <svg viewBox="0 0 64 64" fill="currentColor">
              <path d="M22 13.5v37l29-18.5-29-18.5Z" />
            </svg>
          </div>
        </div>
        <div className="landing-actions">
          <a className="btn btn-primary" href="/parent">
            {t('landing.parentSignIn')}
          </a>
        </div>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Landing />);
