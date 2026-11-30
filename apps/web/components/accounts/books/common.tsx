'use client';
import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { FileDown, FileSpreadsheet, Printer } from 'lucide-react';
import { addDays, financialYear, formatINR, istDateString } from '@kush/core';
import { cn } from '@/lib/cn';

export const ACCOUNTS = '/app/accounts';
export const LEDGERS = '/app/accounts/ledgers';
export const VOUCHERS = '/app/accounts/vouchers';
export const DAYBOOK = '/app/accounts/daybook';
export const REPORTS = '/app/accounts/reports';

export const sel = 'h-9 rounded-lg border border-line bg-white px-2 text-sm';
export const cellInput = 'h-9 w-full rounded-md border border-line bg-white px-2 text-sm aria-[invalid=true]:border-danger';

/** Tally's amount: "12,500.00 Dr" / "Cr"; blank for nothing. */
export const drcr = (n: number | null | undefined) => (n == null || Math.round(n * 100) === 0 ? '' : `${formatINR(Math.abs(n))} ${n < 0 ? 'Cr' : 'Dr'}`);
/** A plain amount, blank for zero, "(-)" in Tally's style when it is on the wrong side. */
export const amt = (n: number | null | undefined) => (n == null || Math.round(n * 100) === 0 ? '' : n < 0 ? `(-)${formatINR(-n)}` : formatINR(n));

/** The accounts section's own tabs. */
const TABS: [string, string][] = [[ACCOUNTS, 'Home'], [VOUCHERS, 'Vouchers'], [DAYBOOK, 'Day Book'], [LEDGERS, 'Ledgers'], [REPORTS, 'Reports']];
export function BooksTabs() {
  const path = usePathname();
  const active = (href: string) => (href === ACCOUNTS ? path === href : path.startsWith(href));
  return (
    <nav aria-label="Accounts" className="mb-5 flex w-fit flex-wrap rounded-lg bg-white p-0.5 ring-1 ring-line">
      {TABS.map(([href, label]) => (
        <Link key={href} href={href} aria-current={active(href) ? 'page' : undefined} className={cn('h-9 rounded-md px-3 text-sm leading-9', active(href) ? 'bg-aqua-100 font-semibold text-navy' : 'text-muted hover:text-ink')}>{label}</Link>
      ))}
    </nav>
  );
}

export type Range = { from: string; to: string };
export function rangePresets(today = istDateString()): [string, Range][] {
  const monthStart = `${today.slice(0, 8)}01`;
  const lastMonthEnd = addDays(monthStart, -1);
  const fy = Number(financialYear(today).slice(0, 4));
  return [
    ['Today', { from: today, to: today }],
    ['This month', { from: monthStart, to: today }],
    ['Last month', { from: `${lastMonthEnd.slice(0, 8)}01`, to: lastMonthEnd }],
    ['This financial year', { from: `${fy}-04-01`, to: today }],
    ['Last financial year', { from: `${fy - 1}-04-01`, to: `${fy}-03-31` }],
  ];
}

/** Period picker: presets plus from / to dates (Tally's F2 period). */
export function RangeBar({ value, onChange, presets = true, children }: { value: Range; onChange: (r: Range) => void; presets?: boolean; children?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {presets && rangePresets().map(([label, r]) => (
        <button key={label} type="button" onClick={() => onChange(r)} className={cn('h-9 rounded-lg border px-3 text-sm', value.from === r.from && value.to === r.to ? 'border-teal bg-aqua-100 font-semibold text-navy' : 'border-line bg-white text-muted hover:text-ink')}>{label}</button>
      ))}
      <input aria-label="From date" type="date" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} className={sel} />
      <span className="text-sm text-muted">to</span>
      <input aria-label="To date" type="date" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} className={sel} />
      {children}
    </div>
  );
}

/** "As on" date picker for balance reports (Trial Balance, Balance Sheet). */
export function AsOnBar({ value, onChange, children }: { value: string; onChange: (d: string) => void; children?: ReactNode }) {
  const today = istDateString();
  const fy = Number(financialYear(today).slice(0, 4));
  const quick: [string, string][] = [['Today', today], ['End of last month', addDays(`${today.slice(0, 8)}01`, -1)], ['31 March', `${fy}-03-31`]];
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {quick.map(([label, d]) => <button key={label} type="button" onClick={() => onChange(d)} className={cn('h-9 rounded-lg border px-3 text-sm', value === d ? 'border-teal bg-aqua-100 font-semibold text-navy' : 'border-line bg-white text-muted hover:text-ink')}>{label}</button>)}
      <label className="flex items-center gap-2 text-sm text-muted">As on <input aria-label="As on date" type="date" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} className={sel} /></label>
      {children}
    </div>
  );
}

const linkBtn = 'inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-white px-3 text-sm font-semibold text-ink hover:bg-aqua-50';
/** Print (opens the PDF) and Excel buttons for a report. */
export function PrintExcel({ pdf, excel, label = 'Print' }: { pdf?: string; excel?: string; label?: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {pdf && <a href={pdf} target="_blank" rel="noopener" className={linkBtn}><Printer className="size-4 text-navy" aria-hidden /> {label}</a>}
      {pdf && <a href={`${pdf}${pdf.includes('?') ? '&' : '?'}download=1`} className={linkBtn}><FileDown className="size-4 text-navy" aria-hidden /> PDF</a>}
      {excel && <a href={excel} className={linkBtn}><FileSpreadsheet className="size-4 text-ok" aria-hidden /> Excel</a>}
    </div>
  );
}
export const qs = (o: Record<string, string | undefined | null>) => {
  const p = Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join('&');
  return p ? `?${p}` : '';
};
export const excelUrl = (name: string, r: Partial<Range>) => `/api/reports/${name}.xlsx${qs({ from: r.from, to: r.to })}`;

// ------------------------------------------------------------------ T-format (P&L, Balance Sheet)

export interface TItem { label: string; amount: number; href?: string; sub?: boolean }
export interface TEntry { key: string; label: string; amount: number; href?: string; items?: TItem[]; tone?: 'profit' | 'loss' | 'note' }

/** Tally's two-column layout: each side lists heads with their total on the right and items in the inner column. */
export function TFormat({ left, right, total, leftTitle, rightTitle, detailed }: { left: TEntry[]; right: TEntry[]; total: number; leftTitle: string; rightTitle: string; detailed: boolean }) {
  const side = (entries: TEntry[], title: string) => (
    <div className="flex min-w-0 flex-col">
      <div className="flex justify-between border-y border-ink/70 bg-canvas px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted"><span>{title}</span><span>Amount</span></div>
      <div className="flex-1">
        {entries.map((e) => (
          <Fragment key={e.key}>
            <div className={cn('flex items-baseline justify-between gap-3 px-3 pt-2 pb-1', e.tone === 'profit' && 'text-ok', e.tone === 'loss' && 'text-danger', e.tone === 'note' && 'italic')}>
              <span className="font-semibold">{e.href ? <Link href={e.href} className="hover:underline">{e.label}</Link> : e.label}</span>
              <span className="num font-semibold whitespace-nowrap">{amt(e.amount) || '0.00'}</span>
            </div>
            {detailed && e.items?.map((i, n) => (
              <div key={`${e.key}-${n}`} className={cn('flex items-baseline justify-between gap-3 py-0.5 pr-28 text-sm text-muted', i.sub ? 'pl-10' : 'pl-6')}>
                <span className="truncate italic">{i.href ? <Link href={i.href} className="hover:text-teal-700 hover:underline">{i.label}</Link> : i.label}</span>
                <span className="num whitespace-nowrap">{amt(i.amount) || '0.00'}</span>
              </div>
            ))}
          </Fragment>
        ))}
      </div>
      <div className="flex justify-between border-y-2 border-double border-ink/70 px-3 py-2 font-bold"><span>Total</span><span className="num">{formatINR(total)}</span></div>
    </div>
  );
  return (
    <div className="grid gap-0 md:grid-cols-2 md:divide-x md:divide-ink/40">
      {side(left, leftTitle)}
      {side(right, rightTitle)}
    </div>
  );
}

export function Stat({ label, value, sub, tone, href }: { label: string; value: string; sub?: ReactNode; tone?: 'ok' | 'danger' | 'navy'; href?: string }) {
  const body = (
    <>
      <p className="text-xs text-muted">{label}</p>
      <p className={cn('text-2xl font-semibold tabular-nums', tone === 'ok' ? 'text-ok' : tone === 'danger' ? 'text-danger' : 'text-navy')}>{value}</p>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </>
  );
  const cls = 'block rounded-[var(--radius-card)] border border-line bg-white px-4 py-3';
  return href ? <Link href={href} className={cn(cls, 'hover:border-teal hover:bg-aqua-50')}>{body}</Link> : <div className={cls}>{body}</div>;
}
