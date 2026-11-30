'use client';
import { Fragment, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Search } from 'lucide-react';
import { accountGroup, tallyDate } from '@kush/core';
import { Alert, Badge } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/field';
import { EmptyRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { Figure, inr, isZero, MessageList, money, plural, Segmented, sel, type GroupChoice, type Preview } from './common';

type PLedger = Preview['ledgers'][number];
type MatchKind = PLedger['match']['kind'];
type PartyAction = 'CREATE' | 'LEDGER_ONLY' | 'LINK';

export interface Decisions {
  groupMap: Record<string, string>;
  parties: Record<string, { action: PartyAction; id?: string | null }>;
  pnl: 'AUTO' | 'KEEP' | 'CLOSE';
  setOpeningFromBills: boolean;
}
export const emptyDecisions = (): Decisions => ({ groupMap: {}, parties: {}, pnl: 'AUTO', setOpeningFromBills: false });

/** Parties the file has that matched nobody, with the look-alikes to link to; kept across re-previews (a linked party no longer lists its candidates). */
export type PartyChoices = Record<string, { side: 'CUSTOMER' | 'SUPPLIER'; candidates: { id: string; code: string; name: string }[] }>;
export function mergePartyChoices(prev: PartyChoices, p: Preview): PartyChoices {
  const next = { ...prev };
  for (const l of p.ledgers) {
    if (!l.party || (l.match.kind !== 'NEW_CUSTOMER' && l.match.kind !== 'NEW_SUPPLIER')) continue;
    const had = next[l.name];
    next[l.name] = { side: l.party.side, candidates: l.party.candidates.length ? l.party.candidates : had?.candidates ?? [] };
  }
  return next;
}

const KIND: Record<MatchKind, [string, 'neutral' | 'teal' | 'ok' | 'warn' | 'navy']> = {
  SYSTEM: ['App ledger', 'teal'],
  LEDGER: ['Existing ledger', 'teal'],
  CUSTOMER: ['Customer', 'ok'],
  SUPPLIER: ['Supplier', 'ok'],
  NEW_CUSTOMER: ['New customer', 'warn'],
  NEW_SUPPLIER: ['New supplier', 'warn'],
  NEW_LEDGER: ['New ledger', 'neutral'],
  NEW_SYSTEM: ['New app ledger', 'neutral'],
};
const BY: Record<NonNullable<PLedger['match']['by']>, string> = { GSTIN: 'by GSTIN', NAME: 'by name', ALIAS: 'by Tally’s name', LINK: 'linked by you', BANK: 'as your default bank' };
const ACTION: Record<PLedger['action'], [string, 'teal' | 'warn' | 'neutral']> = { CREATE: ['Create', 'teal'], UPDATE: ['Update', 'warn'], UNCHANGED: ['No change', 'neutral'] };
const BILL_ACTION: Record<NonNullable<PLedger['bills']>[number]['action'], [string, 'teal' | 'warn' | 'neutral' | 'ok']> = {
  CREATE: ['Add', 'teal'], UPDATE: ['Update', 'warn'], UNCHANGED: ['No change', 'neutral'], KEEP: ['Kept as is', 'ok'], SKIP: ['Stays on account', 'neutral'],
};

type Filter = 'ALL' | 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'NEW_PARTY' | 'WARN' | 'BILLS_OFF' | 'NO_GROUP';
const FILTERS: [Filter, string][] = [
  ['ALL', 'All ledgers'], ['CREATE', 'To create'], ['UPDATE', 'To update'], ['UNCHANGED', 'No change'], ['NEW_PARTY', 'New customers / suppliers'],
  ['WARN', 'With warnings'], ['BILLS_OFF', 'Bills don’t add up'], ['NO_GROUP', 'No group yet'],
];
const PAGE = 100;

/** Everything the import would do, with the choices that change it. Nothing is saved until "Import". */
export function ImportPreview({ preview, decisions, onDecisions, groups, partyChoices, updating }: {
  preview: Preview; decisions: Decisions; onDecisions: (d: Decisions) => void; groups: GroupChoice[]; partyChoices: PartyChoices; updating: boolean;
}) {
  const t = preview.totals;
  const billsOnly = preview.source === 'SHEET_BILLS';
  return (
    <div className={cn('flex flex-col gap-5 transition-opacity', updating && 'opacity-70')}>
      {updating && <p className="flex items-center gap-2 text-sm text-muted" role="status"><Loader2 className="size-4 animate-spin" aria-hidden /> Updating the preview…</p>}
      {preview.errors.length > 0 && (
        <Alert><p className="font-semibold">Fix these before importing:</p><MessageList items={preview.errors} /></Alert>
      )}
      {preview.warnings.length > 0 && (
        <Alert tone="warn"><p className="font-semibold">Please check:</p><MessageList items={preview.warnings} /></Alert>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Figure label="Ledgers in the file" value={t.ledgers} sub={`${t.create} to create · ${t.update} to update · ${t.unchanged} no change`} />
        <Figure label="New customers / suppliers" value={`${t.customersNew} / ${t.suppliersNew}`} sub={`${plural(t.partiesMatched, 'party', 'parties')} matched to existing ones`} />
        <Figure label="Opening bills" value={t.bills} sub={t.bills ? `${inr(t.billsAmount)} pending` : 'No bill-wise details'} />
        {t.bills > 0 || t.billsRemoved > 0 || t.billsKept > 0
          ? <Figure label="Old opening bills" value={`${t.billsRemoved} removed`} sub={t.billsKept ? `${t.billsKept} kept (already received / paid against)` : 'Opening bills no longer in the file are removed'} />
          : <Figure label="Parties whose bills don’t add up" value={t.partiesNotAddingUp} />}
      </div>

      {preview.unknownGroups.length > 0 && <UnknownGroups preview={preview} decisions={decisions} onDecisions={onDecisions} groups={groups} />}

      {!billsOnly && preview.pnl.ledgers > 0 && (
        <section className="rounded-lg border border-line px-4 py-3">
          <h3 className="text-sm font-semibold text-navy">Income and expense balances</h3>
          <p className="mt-1 text-sm text-muted">
            The file has opening balances on {plural(preview.pnl.ledgers, 'income / expense ledger')}, net {money(preview.pnl.net)}. A financial year starts with income and expenses at zero; their net belongs in {preview.pnl.into} (Tally does this at year end).
          </p>
          <p className="mt-1 text-sm">
            {preview.pnl.mode === 'CLOSE'
              ? <>Now: they start at zero and {money(preview.pnl.net)} goes into <span className="font-semibold">{preview.pnl.into}</span>.</>
              : <>Now: they are imported as they are in the file.</>}
          </p>
          <div className="mt-2">
            <Segmented label="Income and expense balances" value={decisions.pnl} onChange={(pnl) => onDecisions({ ...decisions, pnl })} disabled={updating}
              options={[['AUTO', 'Automatic (move when the books start on 1 April)'], ['CLOSE', `Move into ${preview.pnl.into}`], ['KEEP', 'Keep as in the file']]} />
          </div>
        </section>
      )}

      <section className="rounded-lg border border-line px-4 py-3">
        <h3 className="text-sm font-semibold text-navy">Opening balances{preview.booksFrom ? ` as on ${tallyDate(preview.booksFrom)}` : ''}</h3>
        <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-5">
          {!billsOnly && <Figure label="Debit openings in the file" value={inr(t.fileDebit)} />}
          {!billsOnly && <Figure label="Credit openings in the file" value={inr(t.fileCredit)} />}
          {!billsOnly && <Figure label="Difference in the file" value={money(t.fileDifference)} />}
          <Figure label="Opening stock in this app" value={inr(t.openingStock)} sub="From Stock, as on the day before the books start" />
          <Figure label="Trial balance will show" value={money(t.booksDifferenceAfter)} tone={isZero(t.booksDifferenceAfter) ? 'ok' : 'warn'}
            sub={isZero(t.booksDifferenceAfter) ? 'No difference in opening balances: the books balance' : '“Difference in opening balances” after this import'} />
        </div>
        {billsOnly && (
          <div className="mt-3">
            <Checkbox
              label="Set each party’s opening balance to the total of its bills"
              description="New parties always get it. Leave this off when the ledgers import already set the openings: any difference then stays on account."
              checked={decisions.setOpeningFromBills} disabled={updating}
              onChange={(e) => onDecisions({ ...decisions, setOpeningFromBills: e.target.checked })}
            />
            {t.partiesNotAddingUp > 0 && <p className="mt-1 text-sm text-warn">{plural(t.partiesNotAddingUp, 'party', 'parties')}: the bills don’t add up to the opening balance.</p>}
          </div>
        )}
      </section>

      <LedgerTable preview={preview} decisions={decisions} onDecisions={onDecisions} partyChoices={partyChoices} updating={updating} />
    </div>
  );
}

function UnknownGroups({ preview, decisions, onDecisions, groups }: { preview: Preview; decisions: Decisions; onDecisions: (d: Decisions) => void; groups: GroupChoice[] }) {
  return (
    <section className="rounded-lg border border-warn/30 bg-warn-50/40 px-4 py-3">
      <h3 className="text-sm font-semibold text-navy">Groups to match</h3>
      <p className="mt-0.5 text-sm text-muted">The file has groups that are not Tally’s own. Choose where each one belongs here; a guess from the name is filled in where we could make one. Please check it.</p>
      <div className="mt-3 flex flex-col divide-y divide-line rounded-lg border border-line bg-white">
        {preview.unknownGroups.map((u) => {
          const value = decisions.groupMap[u.name] ?? u.chosen ?? '';
          return (
            <div key={u.name} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="font-medium text-ink">{u.name}</p>
                <p className="text-xs text-muted">{plural(u.ledgers, 'ledger')}{u.examples.length ? `, e.g. ${u.examples.join(', ')}` : ''}</p>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <span className="sr-only">Group for {u.name}</span>
                <select className={cn(sel, 'w-64', !value && 'border-warn')} value={value} onChange={(e) => {
                  const groupMap = { ...decisions.groupMap };
                  if (e.target.value) groupMap[u.name] = e.target.value; else delete groupMap[u.name];
                  onDecisions({ ...decisions, groupMap });
                }}>
                  <option value="">Choose a group…</option>
                  {groups.map((g) => <option key={g.key} value={g.key}>{g.name}{g.key === u.suggestion ? ' (suggested)' : ''}</option>)}
                </select>
              </label>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function partyValue(d: Decisions['parties'][string] | undefined) {
  if (!d) return 'CREATE';
  return d.action === 'LINK' ? `LINK:${d.id ?? ''}` : d.action;
}

function LedgerTable({ preview, decisions, onDecisions, partyChoices, updating }: { preview: Preview; decisions: Decisions; onDecisions: (d: Decisions) => void; partyChoices: PartyChoices; updating: boolean }) {
  const [term, setTerm] = useState('');
  const [filter, setFilter] = useState<Filter>('ALL');
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const q = term.trim().toLowerCase();
  const rows = useMemo(() => preview.ledgers.filter((p) => {
    if (q && !`${p.name} ${p.fileGroup ?? ''} ${p.match.ledgerName ?? ''} ${p.match.partyName ?? ''} ${p.gstin ?? ''}`.toLowerCase().includes(q)) return false;
    switch (filter) {
      case 'CREATE': case 'UPDATE': case 'UNCHANGED': return p.action === filter;
      case 'NEW_PARTY': return p.match.kind === 'NEW_CUSTOMER' || p.match.kind === 'NEW_SUPPLIER' || !!partyChoices[p.name];
      case 'WARN': return p.warnings.length > 0;
      case 'BILLS_OFF': return !!p.bills && !p.billsMatch;
      case 'NO_GROUP': return !p.group;
      default: return true;
    }
  }), [preview.ledgers, q, filter, partyChoices]);
  const toggle = (name: string) => setOpen((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });
  const setParty = (name: string, v: string) => {
    const parties = { ...decisions.parties };
    if (v === 'CREATE') delete parties[name];
    else if (v === 'LEDGER_ONLY') parties[name] = { action: 'LEDGER_ONLY' };
    else parties[name] = { action: 'LINK', id: v.slice(5) };
    onDecisions({ ...decisions, parties });
  };
  const COLS = 7;

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="mr-2 text-sm font-semibold text-navy">Ledger by ledger</h3>
        <label className="relative"><span className="sr-only">Search ledgers</span><Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input value={term} onChange={(e) => { setTerm(e.target.value); setLimit(PAGE); }} placeholder="Name, group or GSTIN" className={cn(sel, 'w-60 pl-8')} /></label>
        <select aria-label="Show" className={sel} value={filter} onChange={(e) => { setFilter(e.target.value as Filter); setLimit(PAGE); }}>
          {FILTERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <span className="text-xs text-muted">{rows.length} of {preview.ledgers.length}</span>
      </div>
      <div className="overflow-hidden rounded-lg border border-line">
        <Table minWidth={1180}>
          <THead><tr><Th>Ledger in the file</Th><Th>Group</Th><Th>Matched to</Th><Th className="text-right">Opening</Th><Th>Changes</Th><Th>Warnings</Th><Th>Action</Th></tr></THead>
          <tbody>
            {rows.length === 0 && <EmptyRow cols={COLS}>No ledger matches.</EmptyRow>}
            {rows.slice(0, limit).map((p) => {
              const choice = partyChoices[p.name];
              const isOpen = open.has(p.name);
              const [kLabel, kTone] = KIND[p.match.kind];
              const matched = p.match.partyName ?? p.match.ledgerName;
              const cur = p.match.currentOpening;
              return (
                <Fragment key={p.name}>
                  <Tr className="align-top">
                    <Td>
                      <p className="font-medium text-ink">{p.name}</p>
                      <p className="text-xs text-muted">{[p.row ? `Row ${p.row}` : null, p.gstin, p.city].filter(Boolean).join(' · ')}</p>
                      {p.bills && (
                        <button type="button" onClick={() => toggle(p.name)} aria-expanded={isOpen} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-teal-700 hover:underline">
                          {isOpen ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}
                          {plural(p.bills.length, 'bill')}
                          {p.billsMatch ? <Badge tone="ok" className="ml-1">adds up</Badge> : <Badge tone="warn" className="ml-1">{money(p.onAccount)} on account</Badge>}
                        </button>
                      )}
                    </Td>
                    <Td className="text-sm">
                      <span className="text-muted">{p.fileGroup ?? '—'}</span>
                      <span className="block">→ {p.group ? accountGroup(p.group)?.name ?? p.group : <span className="text-warn">choose above</span>}</span>
                    </Td>
                    <Td className="text-sm">
                      <span className="flex flex-wrap items-center gap-1"><Badge tone={kTone}>{kLabel}</Badge>{p.match.by && <span className="text-xs text-muted">{BY[p.match.by]}</span>}</span>
                      {matched && <span className="mt-0.5 block text-xs">{matched}</span>}
                      {choice && (
                        <label className="mt-1 block">
                          <span className="sr-only">What to do with {p.name}</span>
                          <select className={cn(sel, 'h-8 w-56 text-xs')} disabled={updating} value={partyValue(decisions.parties[p.name])} onChange={(e) => setParty(p.name, e.target.value)}>
                            <option value="CREATE">Create new {choice.side === 'CUSTOMER' ? 'customer' : 'supplier'}</option>
                            <option value="LEDGER_ONLY">Plain ledger only (no {choice.side === 'CUSTOMER' ? 'customer' : 'supplier'})</option>
                            {choice.candidates.map((c) => <option key={c.id} value={`LINK:${c.id}`}>Link to {c.name} ({c.code})</option>)}
                          </select>
                        </label>
                      )}
                    </Td>
                    <Td className="num whitespace-nowrap">
                      {p.opening == null
                        ? <span className="text-xs text-muted">not changed{cur != null ? <><br />{money(cur)}</> : null}</span>
                        : <>{money(p.opening)}{cur != null && Math.round((cur - p.opening) * 100) !== 0 && <span className="block text-xs text-muted">now {money(cur)}</span>}</>}
                    </Td>
                    <Td className="text-xs">{p.changes.length ? <ul className="space-y-0.5">{p.changes.map((c, i) => <li key={i}>{c}</li>)}</ul> : <span className="text-muted">—</span>}</Td>
                    <Td className="max-w-xs text-xs text-warn">{p.warnings.length ? <ul className="space-y-0.5">{p.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul> : null}</Td>
                    <Td><Badge tone={ACTION[p.action][1]}>{ACTION[p.action][0]}</Badge></Td>
                  </Tr>
                  {isOpen && p.bills && (
                    <tr className="bg-canvas/60">
                      <td colSpan={COLS} className="px-5 py-3"><BillsTable p={p} /></td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </Table>
      </div>
      {rows.length > limit && (
        <div className="mt-2 text-center">
          <button type="button" className="text-sm font-semibold text-teal-700 hover:underline" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, rows.length - limit)} more</button>
        </div>
      )}
    </section>
  );
}

function BillsTable({ p }: { p: PLedger }) {
  const bills = p.bills ?? [];
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">
        Bills total <span className="font-semibold">{money(p.billsTotal)}</span>
        {' · '}on account <span className={cn('font-semibold', !p.billsMatch && 'text-warn')}>{money(p.onAccount)}</span>
        {' · '}{p.billsMatch ? <span className="text-ok">the bills add up to the opening balance</span> : <span className="text-warn">the bills don’t add up to the opening balance; the difference stays on account</span>}
      </p>
      <div className="overflow-x-auto rounded-lg border border-line bg-white">
        <table className="w-full min-w-[720px] text-sm">
          <thead className="bg-canvas text-left text-xs uppercase tracking-wide text-muted">
            <tr><th className="px-3 py-2 font-medium">Ref. no.</th><th className="px-3 py-2 font-medium">Date</th><th className="px-3 py-2 font-medium">Due on</th><th className="px-3 py-2 text-right font-medium">Amount</th><th className="px-3 py-2 font-medium">Kind</th><th className="px-3 py-2 font-medium">Action</th><th className="px-3 py-2 font-medium">Note</th></tr>
          </thead>
          <tbody>
            {bills.length === 0 && <tr><td colSpan={7} className="px-3 py-3 text-center text-muted">No pending bills in the file.</td></tr>}
            {bills.map((b, i) => (
              <tr key={`${b.ref}-${i}`} className="border-t border-line">
                <td className="px-3 py-1.5 font-medium">{b.ref}</td>
                <td className="whitespace-nowrap px-3 py-1.5">{tallyDate(b.date)}</td>
                <td className="whitespace-nowrap px-3 py-1.5">{tallyDate(b.dueDate)}</td>
                <td className="num whitespace-nowrap px-3 py-1.5">{money(b.amount)}</td>
                <td className="px-3 py-1.5">{b.kind === 'BILL' ? 'Bill' : <Badge>On account</Badge>}</td>
                <td className="px-3 py-1.5"><Badge tone={BILL_ACTION[b.action][1]}>{BILL_ACTION[b.action][0]}</Badge></td>
                <td className="px-3 py-1.5 text-xs text-warn">{b.warning ?? ''}</td>
              </tr>
            ))}
            {p.removedBills.map((r) => (
              <tr key={r.id} className="border-t border-line bg-danger-50/40">
                <td className="px-3 py-1.5 font-medium">{r.ref}</td>
                <td colSpan={2} className="px-3 py-1.5 text-xs text-muted">Opening bill already in the books, not in this file</td>
                <td className="num whitespace-nowrap px-3 py-1.5">{inr(r.amount)}</td>
                <td className="px-3 py-1.5">Bill</td>
                <td className="px-3 py-1.5">{r.blocked ? <Badge tone="ok">Kept</Badge> : <Badge tone="danger">Remove</Badge>}</td>
                <td className="px-3 py-1.5 text-xs text-warn">{r.blocked ? 'Has receipts / payments against it' : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
