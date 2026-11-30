'use client';
import { Fragment, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Pencil } from 'lucide-react';
import { tallyDate } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, CardHeader, PageHeader } from '@/components/ui/card';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { trpc } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { LedgerDialog } from './chart';
import { amt, BooksTabs, drcr, LEDGERS, PrintExcel, qs, RangeBar, VOUCHERS, type Range } from './common';

/** Any ledger the way Tally shows Ledger Vouchers: opening balance, To (Dr) / By (Cr) lines with a running balance, closing balance. */
export function LedgerAccount({ id, from: startFrom, to: startTo }: { id: string; from?: string; to?: string }) {
  const { can } = useMe();
  const [range, setRange] = useState<Partial<Range>>({ from: startFrom, to: startTo });
  const [detailed, setDetailed] = useState(false);
  const [edit, setEdit] = useState(false);
  const q = trpc.books.ledger.useQuery({ ledgerId: id, from: range.from, to: range.to });
  const meta = trpc.accounts.ledgers.get.useQuery({ id });
  const d = q.data;
  const pdf = `/api/books/ledger/${id}${qs({ from: d?.from, to: d?.to, detailed: detailed ? '1' : undefined })}`;
  return (
    <>
      <Link href={LEDGERS} className="mb-3 flex w-fit items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> Chart of accounts</Link>
      <PageHeader title={d?.ledger.name ?? 'Ledger'} description={d ? <>Ledger Account · under <b>{d.ledger.groupName}</b>{d.info.bankAccountNo ? ` · A/c ${d.info.bankAccountNo}` : ''}{d.info.bankIfsc ? ` · ${d.info.bankIfsc}` : ''}{!d.info.isActive && <> · <Badge tone="warn">inactive</Badge></>}</> : undefined}
        actions={<div className="flex flex-wrap gap-2">
          {d?.ledger.customerId && <Link href={`/app/ledger/${d.ledger.customerId}`} className="inline-flex h-9 items-center rounded-lg border border-line bg-white px-3 text-sm font-semibold hover:bg-aqua-50">Bill-wise (customer)</Link>}
          {d?.ledger.supplierId && <Link href={`/app/accounts/payables/${d.ledger.supplierId}`} className="inline-flex h-9 items-center rounded-lg border border-line bg-white px-3 text-sm font-semibold hover:bg-aqua-50">Bill-wise (supplier)</Link>}
          {can('MANAGE_ACCOUNTS') && meta.data && <Button variant="secondary" size="sm" className="h-9" onClick={() => setEdit(true)}><Pencil className="size-4" aria-hidden /> Edit ledger</Button>}
          {d && <PrintExcel pdf={pdf} />}
        </div>} />
      <BooksTabs />
      {d && <RangeBar value={{ from: d.from, to: d.to }} onChange={setRange}>
        <label className="flex items-center gap-2 text-sm text-muted"><input type="checkbox" className="accent-teal-700" checked={detailed} onChange={(e) => setDetailed(e.target.checked)} /> Show all ledgers of each voucher</label>
      </RangeBar>}
      {q.error && <Alert>{errorMessage(q.error)}</Alert>}
      <Card className="overflow-hidden">
        <CardHeader title={d ? `${tallyDate(d.from)} to ${tallyDate(d.to)}` : 'Ledger Vouchers'} description={d ? <>Closing balance <b className="text-ink">{drcr(d.closing) || '0.00'}</b></> : undefined} />
        <Table minWidth={860}>
          <THead><tr><Th>Date</Th><Th>Particulars</Th><Th>Vch Type</Th><Th>Vch No.</Th><Th className="text-right">Debit</Th><Th className="text-right">Credit</Th><Th className="text-right">Balance</Th></tr></THead>
          <tbody>
            {!d && <LoadingRow cols={7} error={q.error} />}
            {d && (
              <>
                <Tr className="bg-canvas"><Td className="whitespace-nowrap">{tallyDate(d.from)}</Td><Td className="font-semibold" colSpan={3}>Opening Balance</Td><Td className="num">{d.opening > 0 ? amt(d.opening) : ''}</Td><Td className="num">{d.opening < 0 ? amt(-d.opening) : ''}</Td><Td className="num font-semibold whitespace-nowrap">{drcr(d.opening)}</Td></Tr>
                {d.rows.length === 0 && <EmptyRow cols={7}>No entries in this period.</EmptyRow>}
                {d.rows.map((r, i) => (
                  <Fragment key={`${r.voucherId}-${i}`}>
                    <Tr>
                      <Td className="whitespace-nowrap">{tallyDate(r.date)}</Td>
                      <Td className="text-sm">
                        {r.particulars}
                        {detailed && r.details.length > 0 && <div className="mt-0.5 text-xs text-muted">{r.details.map((x) => <div key={x.ledgerId}>{x.ledger} <span className="num">{drcr(x.amount)}</span></div>)}</div>}
                        {r.narration && <div className="text-xs italic text-muted">{r.narration}</div>}
                      </Td>
                      <Td className="text-sm">{r.vchType}</Td>
                      <Td><Link href={`${VOUCHERS}/${r.voucherId}`} className="font-mono text-sm text-teal-700 hover:underline">{r.vchNo}</Link></Td>
                      <Td className="num">{amt(r.debit)}</Td>
                      <Td className="num">{amt(r.credit)}</Td>
                      <Td className={cn('num whitespace-nowrap font-semibold')}>{drcr(r.balance)}</Td>
                    </Tr>
                  </Fragment>
                ))}
                <Tr className="bg-canvas"><Td /><Td className="font-semibold" colSpan={3}>Current Total</Td><Td className="num font-semibold">{amt(d.totals.debit)}</Td><Td className="num font-semibold">{amt(d.totals.credit)}</Td><Td /></Tr>
                <Tr className="bg-canvas"><Td /><Td className="font-semibold" colSpan={5}>Closing Balance</Td><Td className="num font-semibold whitespace-nowrap">{drcr(d.closing) || '0.00'}</Td></Tr>
              </>
            )}
          </tbody>
        </Table>
      </Card>
      {edit && meta.data && <LedgerDialog ledger={meta.data} onClose={() => setEdit(false)} onSaved={() => { void q.refetch(); void meta.refetch(); }} />}
    </>
  );
}
