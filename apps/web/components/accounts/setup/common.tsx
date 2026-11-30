'use client';
import { useRef, useState, type ReactNode } from 'react';
import { Check, Upload } from 'lucide-react';
import { formatINR } from '@kush/core';
import { Badge, Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import type { RouterInputs, RouterOutputs } from '@/lib/trpc';

export const SETUP = '/app/accounts/setup';
export const BANK = '/app/accounts/bank';
export const AUDIT = '/app/accounts/audit';

export const sel = 'h-9 rounded-lg border border-line bg-white px-2 text-sm';
export const dateInput = 'h-9 rounded-lg border border-line bg-white px-2 text-sm';

export type Status = RouterOutputs['accountsSetup']['status'];
export type SheetData = RouterOutputs['accountsSetup']['readSheet'];
export type SheetInfo = SheetData['sheets'][number];
export type ImportInput = RouterInputs['accountsSetup']['previewImport'];
export type Preview = RouterOutputs['accountsSetup']['previewImport'];
export type GroupChoice = RouterOutputs['accountsSetup']['groups'][number];
export type UploadedFile = { fileName: string; base64: string };

/** Tally's balance with the rupee sign: "₹12,500.00 Dr" / "₹1,200.00 Cr"; "₹0.00" for nothing. */
export const money = (n: number | null | undefined) =>
  n == null ? '—' : Math.round(n * 100) === 0 ? '₹0.00' : `₹${formatINR(Math.abs(n))} ${n < 0 ? 'Cr' : 'Dr'}`;
/** A plain rupee amount (no side). */
export const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${formatINR(n)}`);
export const isZero = (n: number | null | undefined) => n == null || Math.round(n * 100) === 0;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const MAX_FILE = 15 * 1024 * 1024;

/** Reads a chosen file as base64 for an upload mutation (the bytes travel in the request body, never in a URL). */
export async function readFileBase64(f: File): Promise<UploadedFile> {
  if (!f.size) throw new Error('The file is empty');
  if (f.size > MAX_FILE) throw new Error('The file must be under 15 MB');
  const url = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error ?? new Error('Could not read the file'));
    r.readAsDataURL(f);
  });
  return { fileName: f.name.slice(0, 200), base64: url.slice(url.indexOf(',') + 1) };
}

/** "Choose file" button that reads the file and hands back its base64. */
export function FilePicker({ accept, label = 'Choose file', busy, onFile, onError, variant = 'primary' }: {
  accept: string; label?: string; busy?: boolean; onFile: (f: UploadedFile) => void; onError: (message: string) => void; variant?: 'primary' | 'secondary';
}) {
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  return (
    <>
      <input
        ref={input} type="file" accept={accept} className="sr-only" aria-label={label} tabIndex={-1}
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          setReading(true);
          try { onFile(await readFileBase64(f)); } catch (err) { onError(err instanceof Error ? err.message : 'Could not read the file'); } finally { setReading(false); }
        }}
      />
      <Button type="button" variant={variant} loading={busy || reading} onClick={() => input.current?.click()}><Upload className="size-4" aria-hidden /> {label}</Button>
    </>
  );
}

/** One numbered step of the setup checklist. */
export function Step({ n, title, state, description, children }: {
  n: number; title: string; state: 'done' | 'todo' | 'optional'; description?: ReactNode; children: ReactNode;
}) {
  return (
    <Card>
      <div className="flex flex-wrap items-start gap-4 border-b border-line px-5 py-4">
        <span
          aria-hidden
          className={cn('flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold', state === 'done' ? 'bg-ok text-white' : 'bg-aqua-100 text-navy ring-1 ring-aqua')}
        >
          {state === 'done' ? <Check className="size-4" /> : n}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-ink">
            <span className="sr-only">Step {n}:</span>{title}
            {state === 'done' ? <Badge tone="ok">Done</Badge> : state === 'todo' ? <Badge tone="warn">To do</Badge> : <Badge>Optional</Badge>}
          </h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
      </div>
      <div className="px-5 py-4">{children}</div>
    </Card>
  );
}

/** A small figure with a label, for the summary rows inside a step. */
export function Figure({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'ok' | 'warn' | 'danger' }) {
  return (
    <div className="rounded-lg border border-line bg-white px-3 py-2">
      <p className="text-xs text-muted">{label}</p>
      <p className={cn('tabular-nums text-lg font-semibold', tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : tone === 'danger' ? 'text-danger' : 'text-navy')}>{value}</p>
      {sub && <div className="text-xs text-muted">{sub}</div>}
    </div>
  );
}

/** A list of messages that folds after the first few. */
export function MessageList({ items, max = 6 }: { items: string[]; max?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, max);
  return (
    <>
      <ul className="list-disc space-y-0.5 pl-5">{shown.map((m, i) => <li key={i}>{m}</li>)}</ul>
      {items.length > max && (
        <button type="button" className="mt-1 text-xs font-semibold underline" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button>
      )}
    </>
  );
}

/** Choice buttons (a radio group styled as segments). */
export function Segmented<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex w-fit flex-wrap rounded-lg bg-white p-0.5 ring-1 ring-line">
      {options.map(([k, l]) => (
        <button
          key={k} type="button" role="radio" aria-checked={value === k} disabled={disabled} onClick={() => onChange(k)}
          className={cn('h-8 rounded-md px-3 text-sm disabled:opacity-60', value === k ? 'bg-aqua-100 font-semibold text-navy' : 'text-muted hover:text-ink')}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

/** Spreadsheet column letter: 0 → A, 26 → AA. */
export function colLetter(i: number): string {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
