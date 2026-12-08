'use client';

import { AlertCircle, Eye, EyeOff, KeyRound, Upload } from 'lucide-react';
import { cloneElement, isValidElement, useId, useState, type ReactElement, type ReactNode } from 'react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { t } from '@/i18n/en';

/**
 * A labelled form field (DESIGN_SPEC §6.6): label above, "Required" as text, helper text under
 * the label, error text under the field. Wires `id`, `aria-invalid` and `aria-describedby` into
 * the single child control.
 */
export function Field({
  label,
  id,
  required,
  hint,
  error,
  className,
  children,
}: {
  label: ReactNode;
  id: string;
  required?: boolean;
  hint?: ReactNode;
  error?: string;
  className?: string;
  children: ReactElement<Record<string, unknown>>;
}) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  const control = isValidElement(children)
    ? cloneElement(children, { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy, 'aria-required': required || undefined })
    : children;
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={id} className="flex items-baseline gap-2 text-sm font-medium">
        {label}
        {required ? <span className="text-xs font-normal text-muted-foreground">{t.form.required}</span> : null}
      </label>
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {control}
      {error ? (
        <p id={errorId} className="flex items-start gap-1 text-xs font-medium text-status-fail">
          <AlertCircle className="mt-px size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      ) : null}
    </div>
  );
}

type InputProps = React.ComponentProps<typeof Input>;

/**
 * A secret field (§6.6): masked with a Show toggle while typing; when a value is already saved it
 * shows "•••••• Saved" with a Replace button until the user chooses to replace it.
 */
export function SecretInput({ label, saved, value, onChange, ...rest }: Omit<InputProps, 'value' | 'onChange' | 'type'> & { label: string; saved?: boolean; value: string; onChange: (v: string) => void }) {
  const [shown, setShown] = useState(false);
  const [replacing, setReplacing] = useState(false);
  if (saved && !replacing && !value) {
    return (
      <div className="flex h-9 items-center justify-between gap-2 rounded-sm border border-border-input bg-surface-sunken px-3 text-sm" id={rest.id} aria-describedby={rest['aria-describedby']}>
        <span className="flex items-center gap-2">
          <span aria-hidden className="tracking-widest">
            ••••••
          </span>
          <span className="font-medium">{t.form.saved}</span>
        </span>
        <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => setReplacing(true)} aria-label={`${t.form.replace} ${label}`}>
          {t.form.replace}
        </Button>
      </div>
    );
  }
  return (
    <div className="relative">
      <Input {...rest} type={shown ? 'text' : 'password'} autoComplete="new-password" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} className={cn('pr-16', rest.className)} />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        aria-label={shown ? t.form.hideSecret(label) : t.form.showSecret(label)}
        aria-pressed={shown}
        className="absolute top-1/2 right-1 inline-flex h-7 -translate-y-1/2 items-center gap-1 rounded-sm px-2 text-xs font-medium text-muted-foreground hover:bg-surface-sunken hover:text-foreground"
      >
        {shown ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
        {shown ? t.form.hide : t.form.show}
      </button>
    </div>
  );
}

/** A multi-line secret (private keys, CA certificates): paste, or load from a file. */
export function SecretFile({
  label,
  saved,
  value,
  onChange,
  accept,
  maxBytes,
  placeholder,
  onFileError,
  ...rest
}: {
  label: string;
  saved?: boolean;
  value: string;
  onChange: (v: string) => void;
  accept?: string;
  maxBytes: number;
  placeholder?: string;
  onFileError: (msg: string | null) => void;
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  onBlur?: () => void;
}) {
  const [replacing, setReplacing] = useState(false);
  const fileId = useId();
  if (saved && !replacing && !value) {
    return (
      <div className="flex h-9 items-center justify-between gap-2 rounded-sm border border-border-input bg-surface-sunken px-3 text-sm" id={rest.id} aria-describedby={rest['aria-describedby']}>
        <span className="flex items-center gap-2">
          <KeyRound className="size-4 text-muted-foreground" aria-hidden />
          <span className="font-medium">{t.form.saved}</span>
        </span>
        <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => setReplacing(true)} aria-label={`${t.form.replace} ${label}`}>
          {t.form.replace}
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <Textarea {...rest} rows={3} className="font-mono text-xs" value={value} placeholder={placeholder} spellCheck={false} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
      <label htmlFor={fileId} className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-brand hover:underline">
        <Upload className="size-3.5" aria-hidden />
        {t.form.loadFromFile}
      </label>
      <input
        id={fileId}
        type="file"
        accept={accept}
        aria-label={t.form.loadLabel(label)}
        className="sr-only"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (f.size > maxBytes) return onFileError(t.form.fileTooBig(Math.round(maxBytes / 1024)));
          onFileError(null);
          onChange(await f.text());
        }}
      />
    </div>
  );
}
