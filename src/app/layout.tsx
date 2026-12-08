import type { Metadata, Viewport } from 'next';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
import { Toaster } from '@/components/ui/sonner';
import { mono, sans } from './fonts';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'DVT – Data Validation Tool', template: '%s · DVT' },
  description: 'Verify every migration with confidence.',
  applicationName: 'DVT – Data Validation Tool',
  manifest: '/manifest.webmanifest',
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#0a2240' }, // eslint-disable-line no-restricted-syntax -- raw-color-ok: = --brand-navy; browser UI needs a literal
    { media: '(prefers-color-scheme: dark)', color: '#0a1a30' }, // eslint-disable-line no-restricted-syntax -- raw-color-ok: = dark --brand-navy
  ],
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable} h-full antialiased`} suppressHydrationWarning>
      <body className="flex min-h-full flex-col font-sans">
        <ThemeProvider>
          {children}
          <Toaster position="top-right" />
        </ThemeProvider>
      </body>
    </html>
  );
}
