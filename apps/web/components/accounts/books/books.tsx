'use client';
import { useState } from 'react';
import Link from 'next/link';
import { financialYear, formatINR, istDateString, tallyDate } from '@kush/core';
import { Alert, Badge, Card, CardHeader, PageHeader } from '@/components/ui/card';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { trpc } from '@/lib/trpc';
import { amt, BooksTabs, drcr, excelUrl, LEDGERS, PrintExcel, qs, RangeBar, sel, type Range } from './common';

const fyRange = (today = istDateString()): Range => ({ from: `${financialYear(today).slice(0, 4)}-04-01`, to: today });

/** Cash Book / Bank Book: each cash and bank ledger with opening, receipts (Dr), payments (Cr) and closing; open one for its entries. */
export function CashBankBook({ kind: startKind, from, to }: { kind?: string; from?: string; to?: string }) {
  const today = istDateString();
  const [kind, setKind] = useState<'CASH' | 'BANK' | ''>(startKind === 'CASH' || startKind === 'BANK' ? startKind : '');
  const [range, setRange] = useState<Range>({ from: from ?? `${today.slice(0, 8)}01`, to: to ?? today });
  const q = trpc.books.cashBank.useQuery({ kind: kind || undefined, ...range });
  const d = q.data;
  return (
    <>
      <PageHeader title={kind === 'CASH' ? 'Cash Book' : kind === 'BANK' ? 'Bank Book' : 'Cash / Bank Book'} description="Receipts are debits (money in), payments are credits (money out). Open an account to see every entry." />
      <BooksTabs />
      <RangeBar value={range} onChange={setRange}>
        <div role="tablist" className="flex rounded-lg bg-white p-0.5 ring-1 ring-line">
          {([['', 'All'], ['CASH', 'Cash'], ['BANK', 'Bank']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)} className={cn('h-8 rounded-md px-3 text-sm', kind === k ? 'bg-aqua-100 font-semibold text-navy' : 'text-muted')}>{l}</button>)}
        </div>
      </RangeBar>
      {q.error && <Alert>{errorMessage(q.error)}</Alert>}
      <Card className="overflow-hidden">
        <CardHeader title={`${tallyDate(range.from)} to ${tallyDate(range.to)}`} />
        <Table minWidth={720}>
          <THead><tr><Th>Account</Th><Th className="text-right">Opening Balance</Th><Th className="text-right">Receipts (Dr)</Th><Th className="text-right">Payments (Cr)</Th><Th className="text-right">Closing Balance</Th></tr></THead>
          <tbody>
            {!d && <LoadingRow cols={5} error={q.error} />}
            {d && d.rows.length === 0 && <EmptyRow cols={5}>No cash or bank ledgers.</EmptyRow>}
            {d?.rows.map((r) => (
              <Tr key={r.id}>
                <Td><Link href={`${LEDGERS}/${r.id}${qs(range)}`} className="font-medium text-ink hover:text-teal-700 hover:underline">{r.name}</Link> <Badge>{r.kind === 'CASH' ? 'Cash' : 'Bank'}</Badge></Td>
                <Td className="num">{drcr(r.opening) || '0.00'}</Td>
                <Td className="num">{amt(r.receipts)}</Td>
                <Td className="num">{amt(r.payments)}</Td>
                <Td className="num font-semibold">{drcr(r.closing) || '0.00'}</Td>
              </Tr>
            ))}
            {d && d.rows.length > 1 && <Tr className="bg-canvas font-bold"><Td>Total</Td><Td className="num">{drcr(d.totals.opening)}</Td><Td className="num">{amt(d.totals.receipts)}</Td><Td className="num">{amt(d.totals.payments)}</Td><Td className="num">{drcr(d.totals.closing)}</Td></Tr>}
          </tbody>
        </Table>
      </Card>
    </>
  );
}

/** Sales Register / Purchase Register: month-wise totals, then the vouchers of the chosen month (or the whole period). Tally opening bills are left out. */
export function Register({ kind, from, to }: { kind: 'sales' | 'purchase'; from?: string; to?: string }) {
  const [range, setRange] = useState<Range>({ ...fyRange(), ...(from ? { from } : {}), ...(to ? { to } : {}) });
  const [month, setMonth] = useState<string | null>(null);
  const sales = trpc.books.salesRegister.useQuery({ ...range, month: month ?? undefined }, { enabled: kind === 'sales' });
  const purchase = trpc.books.purchaseRegister.useQuery({ ...range, month: month ?? undefined }, { enabled: kind === 'purchase' });
  const q = kind === 'sales' ? sales : purchase;
  const d = q.data;
  const title = kind === 'sales' ? 'Sales Register' : 'Purchase Register';
  const href = (id: string) => (kind === 'sales' ? `/app/invoices/${id}` : `/app/accounts/purchases/${id}`);
  return (
    <>
      <PageHeader title={title} description={kind === 'sales' ? 'Tax invoices, before and after GST. Cancelled invoices are listed with no amount.' : 'Suppliers’ bills entered in the books, by bill date.'}
        actions={<div className="flex flex-wrap gap-2"><Link href={`/app/accounts/reports/${kind === 'sales' ? 'purchase' : 'sales'}-register`} className="inline-flex h-9 items-center rounded-lg border border-line bg-white px-3 text-sm font-semibold hover:bg-aqua-50">{kind === 'sales' ? 'Purchase' : 'Sales'} Register</Link><PrintExcel excel={excelUrl(`books-${kind}-register`, range)} /></div>} />
      <BooksTabs />
      <RangeBar value={range} onChange={(r) => { setRange(r); setMonth(null); }} />
      {q.error && <Alert>{errorMessage(q.error)}</Alert>}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,26rem)_1fr]">
        <Card className="h-fit overflow-hidden">
          <CardHeader title="Month-wise" description="Click a month to see its vouchers." />
          <Table minWidth={360}>
            <THead><tr><Th>Month</Th><Th className="text-right">Vouchers</Th><Th className="text-right">Taxable</Th><Th className="text-right">Total</Th></tr></THead>
            <tbody>
              {!d && <LoadingRow cols={4} error={q.error} />}
              {d?.months.map((m) => (
                <Tr key={m.month} className={cn('cursor-pointer hover:bg-aqua-50', month === m.month && 'bg-aqua-100')} onClick={() => setMonth(month === m.month ? null : m.month)}>
                  <Td className="font-medium">{m.label}</Td><Td className="num">{m.count || ''}</Td><Td className="num">{amt(m.taxable)}</Td><Td className="num font-semibold">{amt(m.total)}</Td>
                </Tr>
              ))}
              {d && <Tr className="bg-canvas font-bold"><Td>Grand Total</Td><Td className="num">{d.totals.count}</Td><Td className="num">{formatINR(d.totals.taxable)}</Td><Td className="num">{formatINR(d.totals.total)}</Td></Tr>}
            </tbody>
          </Table>
        </Card>
        <Card className="overflow-hidden">
          <CardHeader title={month ? d?.months.find((m) => m.month === month)?.label ?? 'Vouchers' : 'All vouchers in the period'} actions={month && <button type="button" onClick={() => setMonth(null)} className="text-sm text-teal-700 hover:underline">Show all</button>} />
          <Table minWidth={900}>
            <THead><tr><Th>Date</Th><Th>Particulars</Th><Th>Vch No.</Th><Th className="text-right">Taxable</Th><Th className="text-right">CGST</Th><Th className="text-right">SGST</Th><Th className="text-right">IGST</Th><Th className="text-right">Total</Th></tr></THead>
            <tbody>
              {!d && <LoadingRow cols={8} error={q.error} />}
              {d && d.rows.length === 0 && <EmptyRow cols={8}>No vouchers.</EmptyRow>}
              {d?.rows.map((r) => (
                <Tr key={r.id} className={r.cancelled ? 'text-muted' : ''}>
                  <Td className="whitespace-nowrap">{tallyDate(r.date)}</Td>
                  <Td>{r.party}{r.gstin && <div className="text-xs text-muted">{r.gstin}</div>}{r.ref && <div className="text-xs text-muted">Bill {r.ref}</div>}</Td>
                  <Td><Link href={href(r.id)} className="font-mono text-sm text-teal-700 hover:underline">{r.number}</Link>{r.cancelled && <> <Badge tone="warn">cancelled</Badge></>}</Td>
                  <Td className="num">{r.cancelled ? '' : amt(r.taxable)}</Td><Td className="num">{r.cancelled ? '' : amt(r.cgst)}</Td><Td className="num">{r.cancelled ? '' : amt(r.sgst)}</Td><Td className="num">{r.cancelled ? '' : amt(r.igst)}</Td>
                  <Td className="num font-semibold">{r.cancelled ? '' : amt(r.total)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      </div>
    </>
  );
}

/** GSTR-3B for a month: 3.1(a) outward taxable supplies, 3.1(c) nil / exempt, 4(A)(5) ITC, and the net tax per head. */
export function Gstr3b({ month: startMonth }: { month?: string }) {
  const [month, setMonth] = useState(startMonth && /^\d{4}-\d{2}$/.test(startMonth) ? startMonth : istDateString().slice(0, 7));
  const q = trpc.books.gstr3b.useQuery({ month });
  const g = q.data;
  const row = (label: string, t: { taxable?: number | null; igst?: number; cgst?: number; sgst?: number }, cls = '') => (
    <Tr className={cls}><Td>{label}</Td><Td className="num">{t.taxable == null ? '' : formatINR(t.taxable)}</Td><Td className="num">{t.igst == null ? '' : formatINR(t.igst)}</Td><Td className="num">{t.cgst == null ? '' : formatINR(t.cgst)}</Td><Td className="num">{t.sgst == null ? '' : formatINR(t.sgst)}</Td></Tr>
  );
  return (
    <>
      <PageHeader title="GSTR-3B" description="Summary for the month from the books. Opening bills brought over from Tally and cancelled documents are left out."
        actions={g && <PrintExcel excel={excelUrl('books-gstr3b', { from: g.from, to: g.to })} />} />
      <BooksTabs />
      <div className="mb-4 flex items-center gap-2"><label className="flex items-center gap-2 text-sm text-muted">Month <input type="month" aria-label="Month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className={sel} /></label></div>
      {q.error && <Alert>{errorMessage(q.error)}</Alert>}
      {!g && !q.error && <p className="text-sm text-muted">Loading…</p>}
      {g && (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {([['IGST', 'igst'], ['CGST', 'cgst'], ['SGST', 'sgst']] as const).map(([l, k]) => (
              <Card key={k} className="px-4 py-3"><p className="text-xs text-muted">{l} {g.net[k] >= 0 ? 'payable' : 'credit carried forward'}</p><p className={cn('text-xl font-semibold tabular-nums', g.net[k] > 0 ? 'text-navy' : 'text-ok')}>₹{formatINR(Math.abs(g.net[k]))}</p></Card>
            ))}
            <Card className="px-4 py-3"><p className="text-xs text-muted">Total tax payable</p><p className="text-xl font-semibold tabular-nums text-navy">₹{formatINR(g.payable.total)}</p>{g.creditCarried.total > 0 && <p className="text-xs text-muted">₹{formatINR(g.creditCarried.total)} credit carried forward</p>}</Card>
          </div>
          <Card className="overflow-hidden">
            <CardHeader title={`${tallyDate(g.from)} to ${tallyDate(g.to)}`} description={`${g.counts.invoices} invoice(s), ${g.counts.creditNotes} credit note(s), ${g.counts.bills} bill(s), ${g.counts.debitNotes} debit note(s)`} />
            <Table minWidth={760}>
              <THead><tr><Th>Nature of supplies</Th><Th className="text-right">Taxable value</Th><Th className="text-right">Integrated tax</Th><Th className="text-right">Central tax</Th><Th className="text-right">State / UT tax</Th></tr></THead>
              <tbody>
                {row('3.1(a) Outward taxable supplies (other than zero rated, nil rated and exempted)', g.outward, 'font-semibold')}
                {row('Tax invoices', g.outward.sales, 'text-sm text-muted')}
                {row('Less: credit notes', g.outward.creditNotes, 'text-sm text-muted')}
                {row('3.1(c) Other outward supplies (nil rated, exempted)', { taxable: g.nilExempt.taxable }, 'font-semibold')}
                {row('4(A)(5) All other ITC', { igst: g.itc.igst, cgst: g.itc.cgst, sgst: g.itc.sgst }, 'font-semibold')}
                {row('Supplier bills', g.itc.purchases, 'text-sm text-muted')}
                {row('Less: debit notes (goods returned to suppliers)', g.itc.debitNotes, 'text-sm text-muted')}
                {row('GST on expenses (payment vouchers, journals)', g.itc.other, 'text-sm text-muted')}
                {row('Net tax (output tax − ITC)', g.net, 'border-t-2 border-ink/60 font-bold')}
              </tbody>
            </Table>
          </Card>
          <p className="text-sm text-muted">Net tax is shown head by head. When filing, the portal sets off IGST credit against CGST and SGST first; check the challan there.</p>
        </div>
      )}
    </>
  );
}
