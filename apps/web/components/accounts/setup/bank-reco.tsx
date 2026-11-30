'use client';
import { useState } from 'react';
import { Landmark, X } from 'lucide-react';
import { addDays, formatINR, istDateString, tallyDate } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardHeader, PageHeader } from '@/components/ui/card';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { trpc } from '@/lib/trpc';
import { dateInput, money, plural, Segmented } from './common';

type Show = 'UNRECONCILED' | 'ALL' | 'RECONCILED';
/** Bank dates typed but not saved yet: entry → what it was and what it is now. */
type Edits = Record<string, { from: string | null; to: string | null; vchDate: string }>;

const amount = (n: number) => (Math.round(n * 100) === 0 ? '' : formatINR(n));

/** Bank reconciliation, Tally's way: give each entry the date it appeared on the bank statement; the BRS shows what the bank hasn't seen yet. */
export function BankReconciliation() {
  const today = istDateString();
  const lastMonthEnd = addDays(`${today.slice(0, 8)}01`, -1);
  const ledgers = trpc.accountsSetup.bank.ledgers.useQuery();
  const [picked, setPicked] = useState('');
  const [asOf, setAsOf] = useState(today);
  const [show, setShow] = useState<Show>('UNRECONCILED');
  const [edits, setEdits] = useState<Edits>({});
  const [saved, setSaved] = useState<string | null>(null);
  const utils = trpc.useUtils();
  const list = ledgers.data ?? [];
  const ledgerId = picked || list.find((l) => l.isActive)?.id || list[0]?.id || '';
  const st = trpc.accountsSetup.bank.statement.useQuery({ ledgerId, asOf, show }, { enabled: !!ledgerId });
  const save = trpc.accountsSetup.bank.reconcile.useMutation({
    onSuccess: (r) => {
      setEdits({});
      setSaved(r.set || r.cleared ? `Saved: ${r.set ? `${plural(r.set, 'bank date')} set` : ''}${r.set && r.cleared ? ', ' : ''}${r.cleared ? `${r.cleared} cleared` : ''}.` : 'Nothing to change.');
      void utils.accountsSetup.bank.invalidate();
    },
  });

  const changed = Object.entries(edits).filter(([, e]) => e.from !== e.to);
  const bad = changed.filter(([, e]) => e.to && (e.to < e.vchDate || e.to > today));
  const setBankDate = (entryId: string, from: string | null, vchDate: string, to: string | null) => {
    setSaved(null);
    save.reset();
    setEdits((x) => ({ ...x, [entryId]: { from: x[entryId]?.from ?? from, to, vchDate } }));
  };
  const pickLedger = (id: string) => {
    if (id === ledgerId) return;
    if (changed.length && !window.confirm(`Leave ${plural(changed.length, 'unsaved bank date')}?`)) return;
    setEdits({}); setSaved(null); save.reset(); setPicked(id);
  };

  const d = st.data;
  const s = d?.summary;
  return (
    <>
      <PageHeader title="Bank reconciliation" description="Enter the date each deposit and payment appeared on the bank statement. What the bank hasn’t shown yet explains the gap between your books and the bank." />
      {ledgers.error && <div className="mb-4"><Alert>{errorMessage(ledgers.error)}</Alert></div>}
      {ledgers.data && list.length === 0 && (
        <Card className="px-5 py-8 text-center text-sm text-muted">No bank account ledgers yet. Create one under Bank Accounts in the chart of accounts.</Card>
      )}
      {list.length > 0 && (
        <div role="radiogroup" aria-label="Bank account" className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((l) => (
            <button key={l.id} type="button" role="radio" aria-checked={l.id === ledgerId} onClick={() => pickLedger(l.id)}
              className={cn('rounded-[var(--radius-card)] border px-4 py-3 text-left', l.id === ledgerId ? 'border-teal bg-aqua-50 ring-1 ring-teal' : 'border-line bg-white hover:bg-aqua-50', !l.isActive && 'opacity-70')}>
              <span className="flex items-center gap-2 font-semibold text-ink"><Landmark className="size-4 text-teal-700" aria-hidden />{l.name}{!l.isActive && <span className="text-xs font-normal text-muted">(inactive)</span>}</span>
              <span className="block text-xs text-muted">{l.bankAccountNo ? `A/c ${l.bankAccountNo}` : 'No account number'}{l.bankIfsc ? ` · ${l.bankIfsc}` : ''}</span>
              <span className="mt-1 block text-sm"><span className="text-muted">Books today </span><span className="num font-semibold">{money(l.booksBalance)}</span></span>
              <span className={cn('block text-xs', l.unreconciled ? 'text-warn' : 'text-ok')}>
                {l.unreconciled ? `${plural(l.unreconciled, 'entry', 'entries')} waiting for a bank date` : 'Every entry has a bank date'}
                {l.lastReconciled ? ` · last bank date ${tallyDate(l.lastReconciled)}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}

      {ledgerId && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setAsOf(today)} className={cn('h-9 rounded-lg border px-3 text-sm', asOf === today ? 'border-teal bg-aqua-100 font-semibold text-navy' : 'border-line bg-white text-muted hover:text-ink')}>Today</button>
            <button type="button" onClick={() => setAsOf(lastMonthEnd)} className={cn('h-9 rounded-lg border px-3 text-sm', asOf === lastMonthEnd ? 'border-teal bg-aqua-100 font-semibold text-navy' : 'border-line bg-white text-muted hover:text-ink')}>End of last month</button>
            <label className="flex items-center gap-2 text-sm text-muted">As on <input type="date" className={dateInput} value={asOf} max={today} onChange={(e) => e.target.value && setAsOf(e.target.value)} aria-label="As on date" /></label>
            <Segmented label="Show" value={show} onChange={setShow} options={[['UNRECONCILED', 'Waiting for a bank date'], ['ALL', 'All entries'], ['RECONCILED', 'With a bank date']]} />
          </div>

          <div className="grid gap-5 xl:grid-cols-[1fr_22rem]">
            <Card className="overflow-hidden">
              <CardHeader
                title={d ? `${d.ledger.name}${d.ledger.bankAccountNo ? ` (A/c ${d.ledger.bankAccountNo})` : ''}` : 'Entries'}
                description={`Entries up to ${tallyDate(asOf)}. Type the date shown on the bank statement; clear it if you entered it by mistake.`}
              />
              <Table minWidth={980}>
                <THead><tr><Th>Date</Th><Th>Particulars</Th><Th>Vch type</Th><Th>Vch no.</Th><Th>Reference</Th><Th className="text-right">Deposit</Th><Th className="text-right">Withdrawal</Th><Th>Bank date</Th></tr></THead>
                <tbody>
                  {!d && <LoadingRow cols={8} error={st.error} />}
                  {d && d.rows.length === 0 && <EmptyRow cols={8}>{show === 'UNRECONCILED' ? 'Nothing waiting: every entry up to this date has a bank date.' : 'No entries.'}</EmptyRow>}
                  {d?.rows.map((r) => {
                    const e = edits[r.entryId];
                    const value = e ? e.to : r.bankDate;
                    const dirty = !!e && e.from !== e.to;
                    const invalid = !!value && (value < r.date || value > today);
                    return (
                      <Tr key={r.entryId} className={cn(dirty && 'bg-aqua-50')}>
                        <Td className="whitespace-nowrap">{tallyDate(r.date)}</Td>
                        <Td><span className="font-medium">{r.particulars || '—'}</span>{r.narration && <span className="block max-w-xs truncate text-xs text-muted" title={r.narration}>{r.narration}</span>}</Td>
                        <Td className="whitespace-nowrap text-sm">{r.vchType}</Td>
                        <Td className="whitespace-nowrap font-mono text-xs">{r.number}</Td>
                        <Td className="text-sm">{r.reference ?? ''}</Td>
                        <Td className="num whitespace-nowrap">{amount(r.deposit)}</Td>
                        <Td className="num whitespace-nowrap">{amount(r.withdrawal)}</Td>
                        <Td className="whitespace-nowrap">
                          <span className="flex items-center gap-1">
                            <input type="date" className={cn(dateInput, 'w-36 aria-[invalid=true]:border-danger')} value={value ?? ''} min={r.date} max={today} aria-invalid={invalid}
                              aria-label={`Bank date for ${r.number}`} onChange={(ev) => setBankDate(r.entryId, r.bankDate, r.date, ev.target.value || null)} />
                            {value && <button type="button" aria-label={`Clear the bank date of ${r.number}`} onClick={() => setBankDate(r.entryId, r.bankDate, r.date, null)} className="rounded p-1 text-muted hover:bg-aqua-50 hover:text-ink"><X className="size-4" /></button>}
                          </span>
                          {invalid && <span className="block text-xs text-danger">{value! < r.date ? 'Before the entry date' : 'In the future'}</span>}
                        </Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
              <div className="flex flex-wrap items-center gap-3 border-t border-line px-5 py-3">
                <Button loading={save.isPending} disabled={!changed.length || bad.length > 0}
                  onClick={() => save.mutate({ items: changed.map(([entryId, e]) => ({ entryId, bankDate: e.to })) })}>
                  Save bank dates{changed.length ? ` (${changed.length})` : ''}
                </Button>
                {changed.length > 0 && <Button variant="ghost" size="sm" onClick={() => { setEdits({}); save.reset(); }}>Undo changes</Button>}
                {bad.length > 0 && <span className="text-sm text-danger">Fix the bank dates marked in red first.</span>}
                {saved && <span className="text-sm font-medium text-ok" role="status">{saved}</span>}
              </div>
              {save.error && <div className="px-5 pb-4"><Alert>{errorMessage(save.error)}</Alert></div>}
            </Card>

            <Card className="h-fit">
              <CardHeader title="Bank reconciliation statement" description={`As on ${tallyDate(asOf)}`} />
              {!s && <p className="px-5 py-4 text-sm text-muted">{st.error ? errorMessage(st.error) : 'Loading…'}</p>}
              {s && (
                <dl className="divide-y divide-line text-sm">
                  <div className="flex items-baseline justify-between gap-3 px-5 py-3">
                    <dt className="font-semibold">Balance as per books</dt><dd className="num font-semibold whitespace-nowrap">{money(s.booksBalance)}</dd>
                  </div>
                  <div className="px-5 py-3">
                    <dt className="font-semibold">Amounts not reflected in bank</dt>
                    <dd className="mt-1 flex flex-col gap-1">
                      <span className="flex items-baseline justify-between gap-3"><span className="text-muted">Deposits not yet credited by the bank (less)</span><span className="num whitespace-nowrap">{formatINR(s.notReflected.deposits)}</span></span>
                      <span className="flex items-baseline justify-between gap-3"><span className="text-muted">Payments not yet debited by the bank (add)</span><span className="num whitespace-nowrap">{formatINR(s.notReflected.withdrawals)}</span></span>
                      <span className="text-xs text-muted">{plural(s.notReflected.count, 'entry', 'entries')} without a bank date on or before {tallyDate(asOf)}</span>
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 bg-canvas px-5 py-3">
                    <dt className="font-semibold">Balance as per bank</dt><dd className="num font-semibold whitespace-nowrap text-navy">{money(s.bankBalance)}</dd>
                  </div>
                </dl>
              )}
              <p className="border-t border-line px-5 py-3 text-xs text-muted">Dr = money in the bank, Cr = overdraft, as in your books. Unsaved bank dates are not counted until you save.</p>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
