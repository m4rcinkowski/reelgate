import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/instrument-sans';
import '../styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { WatchApp } from './WatchApp';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WatchApp />
  </StrictMode>,
);
