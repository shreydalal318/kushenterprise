'use client';
import { useState } from 'react';
import Link from 'next/link';
import { istDateString, tallyDate, VOUCHER_TYPE_LABEL, VOUCHER_TYPES, type VoucherType } from '@kush/core';
import { Alert, Badge, Card, CardHeader, PageHeader } from '@/components/ui/card';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { errorMessage } from '@/lib/errors';
import { trpc } from '@/lib/trpc';
import { amt, BooksTabs, excelUrl, PrintExcel, RangeBar, sel, VOUCHERS, type Range } from './common';

/** Tally's Day Book: every voucher in a period, filtered by voucher type or ledger; cancelled ones shown with no amount. */
export function DayBook({ from, to, type: startType, ledgerId: startLedger }: { from?: string; to?: string; type?: string; ledgerId?: string }) {
  const today = istDateString();
  const [range, setRange] = useState<Range>({ from: from ?? today, to: to ?? today });
  const [type, setType] = useState<VoucherType | ''>((VOUCHER_TYPES as readonly string[]).includes(startType ?? '') ? (startType as VoucherType) : '');
  const [ledgerId, setLedgerId] = useState(startLedger ?? '');
  const ledgers = trpc.accounts.ledgers.list.useQuery({ includeInactive: true }, { staleTime: 60_000 });
  const q = trpc.books.dayBook.useQuery({ ...range, type: type || undefined, ledgerId: ledgerId || undefined });
  const d = q.data;
  return (
    <>
      <PageHeader title="Day Book" description="Every voucher, oldest first. Particulars is the party (or main) ledger with its own debit or credit." actions={<PrintExcel excel={excelUrl('books-day-book', range)} />} />
      <BooksTabs />
      <RangeBar value={range} onChange={setRange}>
        <select aria-label="Voucher type" className={sel} value={type} onChange={(e) => setType(e.target.value as VoucherType | '')}>
          <option value="">All voucher types</option>
          {VOUCHER_TYPES.map((t) => <option key={t} value={t}>{VOUCHER_TYPE_LABEL[t]}</option>)}
        </select>
        <select aria-label="Ledger" className={`${sel} max-w-64`} value={ledgerId} onChange={(e) => setLedgerId(e.target.value)}>
          <option value="">All ledgers</option>
          {(ledgers.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </RangeBar>
      {q.error && <Alert>{errorMessage(q.error)}</Alert>}
      <Card className="overflow-hidden">
        <CardHeader title={`${tallyDate(range.from)} to ${tallyDate(range.to)}`} description={d ? `${d.totals.count} voucher(s)${d.totals.cancelled ? `, ${d.totals.cancelled} cancelled` : ''}${d.truncated ? ' · showing the first 1,000: narrow the period' : ''}` : undefined} />
        <Table minWidth={860}>
          <THead><tr><Th>Date</Th><Th>Particulars</Th><Th>Vch Type</Th><Th>Vch No.</Th><Th className="text-right">Debit Amount</Th><Th className="text-right">Credit Amount</Th></tr></THead>
          <tbody>
            {!d && <LoadingRow cols={6} error={q.error} />}
            {d && d.rows.length === 0 && <EmptyRow cols={6}>No vouchers in this period.</EmptyRow>}
            {d?.rows.map((r) => (
              <Tr key={r.id} className={r.cancelled ? 'text-muted' : ''}>
                <Td className="whitespace-nowrap">{tallyDate(r.date)}</Td>
                <Td>{r.cancelled ? <i>(cancelled)</i> : r.particulars}{r.narration && <div className="text-xs italic text-muted">{r.narration}</div>}</Td>
                <Td className="text-sm">{r.vchType}{r.cancelled && <> <Badge tone="warn">cancelled</Badge></>}</Td>
                <Td><Link href={`${VOUCHERS}/${r.id}`} className="font-mono text-sm text-teal-700 hover:underline">{r.number}</Link></Td>
                <Td className="num">{amt(r.debit)}</Td>
                <Td className="num">{amt(r.credit)}</Td>
              </Tr>
            ))}
            {d && d.rows.length > 0 && <Tr className="bg-canvas font-semibold"><Td colSpan={4}>Total</Td><Td className="num">{amt(d.totals.debit)}</Td><Td className="num">{amt(d.totals.credit)}</Td></Tr>}
          </tbody>
        </Table>
      </Card>
    </>
  );
}
