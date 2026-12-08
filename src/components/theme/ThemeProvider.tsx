'use client';

import { ThemeProvider as NextThemes } from 'next-themes';
import { TooltipProvider } from '@/components/ui/tooltip';

/** §3.1: light by default; system / light / dark chosen by the user and remembered in this browser (D-084). */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemes attribute="class" defaultTheme="light" enableSystem disableTransitionOnChange>
      <TooltipProvider>{children}</TooltipProvider>
    </NextThemes>
  );
}
