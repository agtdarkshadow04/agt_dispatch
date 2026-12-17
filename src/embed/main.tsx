import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { embedLocale, embedOptions } from '../lib/embed';
import EmbedApp from './EmbedApp';
import './embed.css';

// The embed (#12, plan §8, spec §10.11): its options come from the address only, and it keeps nothing in the browser.
const options = embedOptions(window.location.search);
const locale = embedLocale(options.lang, navigator.languages ?? [navigator.language]);
document.documentElement.lang = locale;
document.documentElement.dataset.embedTheme = options.theme;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <EmbedApp options={options} locale={locale} />
  </StrictMode>,
);
