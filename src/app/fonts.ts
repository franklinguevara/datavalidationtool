import localFont from 'next/font/local';

/**
 * DESIGN_SPEC §3.2 fonts, self-hosted through next/font (display: swap).
 * TODO(brand): swap Inter for the official Crowley typeface once a web licence is confirmed;
 * this file and src/styles/tokens.css are the only places to change.
 */
export const sans = localFont({
  src: '../fonts/Inter-Variable.woff2',
  variable: '--font-inter',
  weight: '100 900',
  display: 'swap',
});

export const mono = localFont({
  src: '../fonts/JetBrainsMono-Variable.woff2',
  variable: '--font-jetbrains-mono',
  weight: '100 800',
  display: 'swap',
});
