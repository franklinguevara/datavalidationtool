'use client';

import { ChevronDown, Download, FileJson, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/i18n/en';

/** Run report Export menu (§6.4): CSV of all stored defects, JSON report, print view. */
export function ExportMenu({ runId, printHref }: { runId: string; printHref: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>
        <Download aria-hidden />
        {t.report.export}
        <ChevronDown aria-hidden className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuItem render={<a href={`/api/runs/${runId}/defects.csv`} download />}>
          <Download aria-hidden />
          {t.report.downloadCsv}
        </DropdownMenuItem>
        <DropdownMenuItem render={<a href={`/api/runs/${runId}/report.json`} download />}>
          <FileJson aria-hidden />
          {t.report.downloadJson}
        </DropdownMenuItem>
        <DropdownMenuItem render={<a href={printHref} />}>
          <Printer aria-hidden />
          {t.report.printView}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
