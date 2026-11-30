'use client';
import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Search, Wallet } from 'lucide-react';
import { AGEING_BUCKETS, tallyDate } from '@kush/core';
import { Alert, Card, CardHeader, PageHeader } from '@/components/ui/card';
import { LinkButton } from '@/components/ui/link-button';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { rupees } from '@/lib/format';
import { trpc } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { amt, BillBadges, BILLS, cr, PAYABLES, PAYMENTS, sel, TallyLedger } from './common';

/** Who we owe (Tally's Outstandings → Payables): per supplier, overdue first, with ageing by bill date. */
export function PayablesScreen() {
  const q = trpc.accounts.payables.summary.useQuery();
  const [term, setTerm] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const t = term.trim().toLowerCase();
  const rows = (q.data?.rows ?? []).filter((r) => (!t || `${r.name} ${r.code}`.toLowerCase().includes(t)) && (!overdueOnly || r.overdue > 0));
  const tot = q.data?.totals;
  return (
    <>
      <PageHeader title="Payables" description="What we owe each supplier: the balance in the books, bills pending (opening bills from Tally included), what is overdue and how old it is." />
      {tot && (
        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          <Card className="col-span-2 px-4 py-3"><p className="text-xs text-muted">We owe</p><p className="text-2xl font-semibold text-navy">{rupees(tot.outstanding)}</p>{tot.advances > 0 && <p className="text-xs text-muted">{rupees(tot.advances)} paid in advance</p>}</Card>
          <Card className="px-4 py-3"><p className="text-xs text-muted">Overdue</p><p className={cn('text-lg font-semibold', tot.overdue > 0 && 'text-danger')}>{rupees(tot.overdue)}</p></Card>
          {AGEING_BUCKETS.map((b) => <Card key={b} className="px-4 py-3"><p className="text-xs text-muted">{b} days</p><p className="text-lg font-semibold">{rupees(tot.ageing[b])}</p></Card>)}
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="relative"><span className="sr-only">Search</span><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Supplier name or code" className={`${sel} w-60 pl-9`} /></label>
        <label className="flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-line bg-white px-3 text-sm"><input type="checkbox" className="size-4 accent-teal-700" checked={overdueOnly} onChange={(e) => setOverdueOnly(e.target.checked)} /> Overdue only</label>
      </div>
      <Card className="overflow-hidden">
        <Table minWidth={1040}>
          <THead><tr><Th>Supplier</Th><Th className="text-right">Balance (books)</Th><Th className="text-right">Bills pending</Th><Th className="text-right">Overdue</Th>{AGEING_BUCKETS.map((b) => <Th key={b} className="text-right">{b} days</Th>)}<Th className="text-right">On account</Th></tr></THead>
          <tbody>
            {!q.data && <LoadingRow cols={9} error={q.error} />}
            {q.data && rows.length === 0 && <EmptyRow cols={9}>{t || overdueOnly ? 'No supplier matches.' : 'We owe nothing. Every supplier bill is paid.'}</EmptyRow>}
            {rows.map((r) => (
              <Tr key={r.supplierId} className="hover:bg-aqua-50/60">
                <Td><Link className="font-medium text-navy hover:underline" href={`${PAYABLES}/${r.supplierId}`}>{r.name}</Link><div className="text-xs text-muted">{r.code} · {r.bills} bill(s) · terms {r.paymentTermsDays} d</div></Td>
                <Td className={cn('num whitespace-nowrap font-semibold', r.outstanding < 0 && 'text-ok')}>{cr(r.outstanding)}</Td>
                <Td className="num">{r.pending ? rupees(r.pending) : '—'}</Td>
                <Td className={cn('num', r.overdue > 0 && 'font-semibold text-danger')}>{r.overdue ? <>{rupees(r.overdue)}<div className="text-xs font-normal">up to {r.maxOverdueDays} d</div></> : '—'}</Td>
                {AGEING_BUCKETS.map((b) => <Td key={b} className="num text-muted">{r.ageing[b] ? rupees(r.ageing[b]) : '—'}</Td>)}
                <Td className={cn('num', r.onAccount > 0 && 'text-warn')}>{r.onAccount ? rupees(r.onAccount) : '—'}</Td>
              </Tr>
            ))}
            {tot && rows.length > 1 && !t && !overdueOnly && (
              <Tr className="bg-canvas font-semibold"><Td>Total</Td><Td className="num">{rupees(tot.outstanding)}</Td><Td className="num">{rupees(tot.pending)}</Td><Td className="num text-danger">{rupees(tot.overdue)}</Td>{AGEING_BUCKETS.map((b) => <Td key={b} className="num">{rupees(tot.ageing[b])}</Td>)}<Td className="num">{rupees(tot.onAccount)}</Td></Tr>
            )}
          </tbody>
        </Table>
      </Card>
    </>
  );
}

/** One supplier: balance, ageing, Tally's Pending Bills, advances on account, and the ledger account. */
export function SupplierPayablesScreen({ supplierId }: { supplierId: string }) {
  const { can } = useMe();
  const q = trpc.accounts.payables.supplier.useQuery({ supplierId });
  if (q.error) return <Alert>{errorMessage(q.error)}</Alert>;
  if (!q.data) return <p className="text-sm text-muted">Loading…</p>;
  const d = q.data;
  return (
    <div className="flex flex-col gap-5">
      <Link href={PAYABLES} className="flex w-fit items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> Payables</Link>
      <PageHeader title={d.supplier.name} description={`${d.supplier.code} · ${d.supplier.stateName}${d.supplier.gstin ? ` · GSTIN ${d.supplier.gstin}` : ''} · terms ${d.supplier.paymentTermsDays} days${d.supplier.mobile ? ` · ${d.supplier.mobile}` : ''}`}
        actions={<div className="flex flex-wrap gap-2">
          <LinkButton variant="secondary" href={`${BILLS}?supplier=${d.supplier.id}&tab=ALL`}>All bills</LinkButton>
          {can('MANAGE_ACCOUNTS') && <LinkButton href={`${PAYMENTS}/new?supplier=${d.supplier.id}`}><Wallet className="size-4" aria-hidden /> Pay supplier</LinkButton>}
        </div>} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
        <Card className="col-span-2 px-4 py-3"><p className="text-xs text-muted">Balance (books)</p><p className={cn('text-2xl font-semibold', d.outstanding > 0 ? 'text-navy' : 'text-ok')}>{cr(d.outstanding)}</p>{d.overdue > 0 && <p className="text-xs text-danger">{rupees(d.overdue)} overdue</p>}{d.onAccount > 0 && <p className="text-xs text-muted">{rupees(d.onAccount)} on account</p>}</Card>
        {AGEING_BUCKETS.map((b) => <Card key={b} className="px-4 py-3"><p className="text-xs text-muted">{b} days</p><p className="text-lg font-semibold">{rupees(d.ageing[b])}</p></Card>)}
      </div>
      {d.pending !== round(d.outstanding + d.onAccount) && d.outstanding > 0 && (
        <p className="text-sm text-muted">Bills pending {rupees(d.pending)}{d.onAccount > 0 ? `, less ${rupees(d.onAccount)} on account` : ''}; the rest of the balance is from entries not set against a bill (debit notes, journals or the opening balance).</p>
      )}

      <Card className="overflow-hidden">
        {/* Tally's bill-wise Pending Bills. */}
        <CardHeader title="Pending Bills" description={d.pendingBills.length ? `${d.pendingBills.length} bill(s), ${rupees(d.pending)} pending` : undefined} />
        <Table minWidth={780}>
          <THead><tr><Th>Date</Th><Th>Ref. No.</Th><Th className="text-right">Opening Amount</Th><Th className="text-right">Pending Amount</Th><Th>Due on</Th><Th className="text-right">Overdue by days</Th><Th>Status</Th></tr></THead>
          <tbody>
            {d.pendingBills.length === 0 && <EmptyRow cols={7}>No pending bills.</EmptyRow>}
            {d.pendingBills.map((b) => (
              <Tr key={b.id}>
                <Td className="whitespace-nowrap">{tallyDate(b.billDate)}</Td>
                <Td><Link className="text-sm font-medium text-teal-700 hover:underline" href={`${BILLS}/${b.id}`}>{b.billNo}</Link><div className="font-mono text-xs text-muted">{b.number}{b.grn ? ` · ${b.grn.number}` : ''}</div></Td>
                <Td className="num whitespace-nowrap">{amt(b.opening)} Cr</Td>
                <Td className="num whitespace-nowrap font-semibold">{amt(b.pending)} Cr</Td>
                <Td className="whitespace-nowrap">{tallyDate(b.dueDate)}</Td>
                <Td className={cn('num', b.overdueDays > 0 && 'font-semibold text-danger')}>{b.overdueDays || ''}</Td>
                <Td><BillBadges payStatus={b.payStatus} isOpening={b.isOpening} /></Td>
              </Tr>
            ))}
            {d.unapplied.map((p) => (
              <Tr key={p.id} className="bg-warn-50/40">
                <Td className="whitespace-nowrap">{tallyDate(p.date)}</Td>
                <Td><Link className="text-sm text-teal-700 hover:underline" href={`${PAYMENTS}/${p.id}`}>On account ({p.number})</Link></Td>
                <Td className="num whitespace-nowrap">{amt(p.amount)} Dr</Td>
                <Td className="num whitespace-nowrap font-semibold text-warn">{amt(p.left)} Dr</Td>
                <Td colSpan={3} className="text-xs text-muted">Advance not yet applied to a bill</Td>
              </Tr>
            ))}
            {(d.pendingBills.length > 0 || d.unapplied.length > 0) && (
              <Tr className="bg-canvas font-semibold"><Td colSpan={3}>Total pending</Td><Td className="num whitespace-nowrap">{cr(round(d.pending - d.onAccount))}</Td><Td colSpan={3} /></Tr>
            )}
          </tbody>
        </Table>
      </Card>

      {d.ledger ? <TallyLedger ledgerId={d.ledger.id} title={`Ledger: ${d.ledger.name}`} /> : <Card className="px-5 py-4 text-sm text-muted">No entries in the books for this supplier yet.</Card>}
    </div>
  );
}

const round = (n: number) => Math.round(n * 100) / 100;
