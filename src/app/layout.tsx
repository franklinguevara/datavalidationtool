import type { Metadata } from 'next';
import Link from 'next/link';
import { Toaster } from '@/components/ui/sonner';
import './globals.css';

export const metadata: Metadata = {
  title: 'Data Validation Tool',
  description: 'Validate data after a database migration',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col font-sans">
        <header className="border-b bg-background px-6 py-3 print:hidden">
          <Link href="/" className="text-lg font-semibold">
            Data Validation Tool
          </Link>
        </header>
        <div className="flex flex-1">
          <nav aria-label="Main" className="w-48 shrink-0 border-r px-4 py-6 print:hidden">
            <Link href="/" className="block rounded px-2 py-1 text-sm font-medium hover:bg-muted">
              Projects
            </Link>
          </nav>
          <main className="min-w-0 flex-1 p-6 print:p-0">{children}</main>
        </div>
        <Toaster richColors position="top-right" />
      </body>
    </html>
  );
}
