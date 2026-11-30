'use client';
import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Search } from 'lucide-react';
import { accountGroup, formatDateTime, tallyDate } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, PageHeader } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { trpc, type RouterOutputs } from '@/lib/trpc';
import { dateInput, inr, money, sel } from './common';

type AuditArea = RouterOutputs['accountsSetup']['audit']['areas'][number]['key'];
type Item = RouterOutputs['accountsSetup']['audit']['list']['items'][number];

const AREA_TONE: Record<AuditArea, 'navy' | 'teal' | 'neutral' | 'ok' | 'warn'> = {
  CONTROLS: 'navy', LEDGERS: 'teal', VOUCHERS: 'neutral', SALES: 'ok', PURCHASES: 'warn', BANK: 'teal',
};

const FIELD_NAMES: Record<string, string> = {
  booksFrom: 'Books start date', booksLockedUntil: 'Books locked up to', openingBalance: 'Opening balance', openings: 'Opening', result: 'Result',
  source: 'Source', fileName: 'File', group: 'Group', name: 'Name', isActive: 'Active', bankAccountNo: 'Bank account no.', bankIfsc: 'IFSC', note: 'Note', value: 'Value',
};
const SOURCE_NAMES: Record<string, string> = { TALLY_XML: 'Tally XML', SHEET_LEDGERS: 'Ledgers from Excel', SHEET_BILLS: 'Pending bills from Excel' };
const words = (k: string) => FIELD_NAMES[k] ?? k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/ ([A-Z])(?=[a-z])/g, (_, c: string) => ` ${c.toLowerCase()}`);

/** "openings.Cash" → "Opening: Cash"; keys that aren't field names (bank reconciliation's "VCH-12 (deposit ₹500)") stay as they are. */
function fieldLabel(field: string) {
  const dot = field.indexOf('.');
  const head = dot < 0 ? field : field.slice(0, dot);
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(head)) return field;
  return dot < 0 ? words(head) : `${words(head)}: ${/^[a-z][A-Za-z0-9]*$/.test(field.slice(dot + 1)) ? words(field.slice(dot + 1)) : field.slice(dot + 1)}`;
}

/** A logged value, the way an accountant reads it. */
function fmt(field: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  const money_ = /opening|amount|balance|difference/i.test(field);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number') {
    if (money_) return money(v);
    if (/total|paid|price|rate|value|tax|mrp|cgst|sgst|igst/i.test(field)) return inr(v);
    return v.toLocaleString('en-IN');
  }
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return tallyDate(v);
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return formatDateTime(v);
    if (money_ && /^-?\d+(\.\d+)?$/.test(v)) return money(Number(v));
    if (/(^|\.)group$/i.test(field) && accountGroup(v)) return accountGroup(v)!.name;
    if (field === 'source' && SOURCE_NAMES[v]) return SOURCE_NAMES[v]!;
    return v;
  }
  try { return JSON.stringify(v); } catch { return String(v); }
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Owner's accounting audit trail: every change to the books with who, when and the values before → after. */
export function AuditTrail() {
  const areas = trpc.accountsSetup.audit.areas.useQuery(undefined, { staleTime: Infinity });
  const actors = trpc.activity.actors.useQuery();
  const [area, setArea] = useState<AuditArea | ''>('');
  const [actorId, setActorId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [term, setTerm] = useState('');
  const q = useDebounced(term.trim(), 300);
  const list = trpc.accountsSetup.audit.list.useInfiniteQuery(
    { area: area || null, actorId: actorId || null, from: from || null, to: to || null, q: q || null, limit: 50 },
    { getNextPageParam: (p) => p.nextCursor ?? undefined },
  );
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const areaLabel = new Map(areas.data?.map((a) => [a.key, a.label]) ?? []);
  const filtered = !!(area || actorId || from || to || q);

  return (
    <>
      <PageHeader title="Accounting audit trail" description="Every change to the books: who made it, when, and the values before and after. Entries cannot be edited or deleted." />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select aria-label="Area" className={sel} value={area} onChange={(e) => setArea(e.target.value as AuditArea | '')}>
          <option value="">All areas</option>
          {areas.data?.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
        </select>
        <select aria-label="Person" className={sel} value={actorId} onChange={(e) => setActorId(e.target.value)}>
          <option value="">Everyone</option>
          {actors.data?.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <label className="flex items-center gap-2 text-sm text-muted">From <input type="date" className={dateInput} value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From date" /></label>
        <label className="flex items-center gap-2 text-sm text-muted">to <input type="date" className={dateInput} value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To date" /></label>
        <label className="relative"><span className="sr-only">Search</span><Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search: ledger, voucher no., party…" className={cn(sel, 'w-64 pl-8')} maxLength={100} /></label>
        {filtered && <Button variant="ghost" size="sm" onClick={() => { setArea(''); setActorId(''); setFrom(''); setTo(''); setTerm(''); }}>Clear filters</Button>}
      </div>
      {list.error && <div className="mb-4"><Alert>{errorMessage(list.error)}</Alert></div>}
      <Card className="overflow-hidden">
        <ul className="divide-y divide-line">
          {list.isLoading && <li className="px-5 py-10 text-center text-sm text-muted">Loading…</li>}
          {!list.isLoading && !list.error && rows.length === 0 && <li className="px-5 py-10 text-center text-sm text-muted">{filtered ? 'No accounting changes match these filters.' : 'No accounting changes yet.'}</li>}
          {rows.map((r) => <AuditRow key={r.id} r={r} areaLabel={r.area ? areaLabel.get(r.area) ?? r.area : null} />)}
        </ul>
        {list.hasNextPage && (
          <div className="border-t border-line p-3 text-center">
            <Button variant="secondary" size="sm" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Load older</Button>
          </div>
        )}
      </Card>
    </>
  );
}

function AuditRow({ r, areaLabel }: { r: Item; areaLabel: string | null }) {
  const [open, setOpen] = useState(false);
  const has = r.changes.length > 0;
  return (
    <li>
      <div className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:items-start sm:gap-4">
        <time className="w-36 shrink-0 pt-0.5 text-xs text-muted" dateTime={new Date(r.at).toISOString()}>{formatDateTime(r.at)}</time>
        <span className="w-36 shrink-0 truncate text-sm font-medium">{r.actor?.name ?? 'System'}</span>
        {areaLabel && r.area ? <Badge tone={AREA_TONE[r.area]} className="w-fit shrink-0">{areaLabel}</Badge> : <Badge className="w-fit shrink-0 font-mono">{r.action}</Badge>}
        <span className="min-w-0 flex-1 text-sm text-ink">
          {r.summary}
          {has && (
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="ml-2 inline-flex items-center gap-0.5 text-xs font-semibold text-teal-700 hover:underline">
              {open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
              {open ? 'Hide' : 'Before → after'} ({r.changes.length})
            </button>
          )}
        </span>
        {r.ip && <span className="shrink-0 font-mono text-xs text-muted">{r.ip}</span>}
      </div>
      {open && has && (
        <div className="px-5 pb-4 sm:pl-[calc(9rem+2.25rem)]">
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full min-w-[520px] text-sm">
              <thead className="bg-canvas text-left text-xs uppercase tracking-wide text-muted">
                <tr><th className="px-3 py-2 font-medium">Field</th><th className="px-3 py-2 font-medium">Before</th><th className="px-3 py-2 font-medium">After</th></tr>
              </thead>
              <tbody>
                {r.changes.map((c) => (
                  <tr key={c.field} className="border-t border-line align-top">
                    <td className="px-3 py-1.5 font-medium">{fieldLabel(c.field)}</td>
                    <td className="px-3 py-1.5 text-muted"><span className="tabular-nums">{fmt(c.field, c.before)}</span></td>
                    <td className="px-3 py-1.5"><span className="tabular-nums">{fmt(c.field, c.after)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </li>
  );
}
