import pkg from '../../../package.json';
import { HELP_LINKS } from '@/lib/help-links';
import { t } from '@/i18n/en';

/** §4.1 small footer on content pages. */
export function Footer() {
  return (
    <footer className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t px-4 py-4 text-xs text-muted-foreground md:px-6 print:hidden">
      <span>{t.app.footer(pkg.version)}</span>
      <a href={HELP_LINKS.docs} className="rounded-sm hover:text-foreground hover:underline" target="_blank" rel="noreferrer">
        {t.app.help}
      </a>
    </footer>
  );
}
