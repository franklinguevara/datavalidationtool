'use client';

import { ChevronDown, Download, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/i18n/en';

/** Saved view Export menu: CSV of the latest status and of the runs list, print view. */
export function ViewExportMenu({ viewId, printHref }: { viewId: string; printHref: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
        <Download aria-hidden />
        {t.views.export}
        <ChevronDown aria-hidden className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem
          render={<a href={`/api/views/${viewId}/export.csv?widget=latestStatus`} download />}
        >
          <Download aria-hidden />
          {t.views.csvLatest}
        </DropdownMenuItem>
        <DropdownMenuItem render={<a href={`/api/views/${viewId}/export.csv?widget=runsList`} download />}>
          <Download aria-hidden />
          {t.views.csvRuns}
        </DropdownMenuItem>
        <DropdownMenuItem render={<a href={printHref} />}>
          <Printer aria-hidden />
          {t.views.print}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
