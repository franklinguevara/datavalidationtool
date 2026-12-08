import { DvtLogo } from '@/components/brand/DvtLogo';
import { MotionPattern } from '@/components/brand/MotionPattern';
import { t } from '@/i18n/en';

/**
 * Sign-in pages (DESIGN_SPEC §4.2): left 40 % navy panel with the motion pattern, the white DVT
 * logo (48 px), descriptor and tagline; below 1024 px the panel becomes a slim navy band.
 */
export default function AuthLayout({ children }: LayoutProps<'/'>) {
  return (
    <div className="flex min-h-dvh flex-1 flex-col lg:flex-row">
      <aside className="relative overflow-hidden bg-navy text-on-navy lg:flex lg:w-2/5 lg:flex-col lg:justify-between">
        <MotionPattern className="pointer-events-none absolute inset-0 size-full text-brand opacity-10" />
        <div className="relative flex items-center gap-4 px-6 py-4 lg:px-12 lg:pt-12">
          <DvtLogo size={48} tone="onDark" className="hidden lg:block" />
          <DvtLogo size={28} tone="onDark" className="lg:hidden" />
          <span className="text-sm text-on-navy-muted lg:text-base">{t.app.descriptor}</span>
        </div>
        <p className="relative hidden max-w-md px-12 pb-16 text-3xl leading-tight font-semibold lg:block">{t.auth.tagline}</p>
      </aside>
      <main id="main" className="flex flex-1 items-center justify-center bg-page p-6 lg:p-12">
        {children}
      </main>
    </div>
  );
}
