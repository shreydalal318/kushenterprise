'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Plus, Search } from 'lucide-react';
import { PAYMENT_MODE_LABEL, tallyDate, type PaymentMode } from '@kush/core';
import { Card, PageHeader } from '@/components/ui/card';
import { LinkButton } from '@/components/ui/link-button';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { rupees } from '@/lib/format';
import { trpc } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { BILLS, PAYMENTS, sel, SupplierFilter } from './common';

/** Money paid to suppliers (Tally payment vouchers) and the bills each one settled. */
export function SupplierPaymentsScreen() {
  const { can } = useMe();
  const params = useSearchParams();
  const [q, setQ] = useState('');
  const [supplierId, setSupplierId] = useState(params.get('supplier') ?? '');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [onAccount, setOnAccount] = useState(false);
  const list = trpc.accounts.supplierPayments.list.useQuery({ supplierId: supplierId || undefined, q: q.trim() || undefined, from: from || undefined, to: to || undefined, onAccount: onAccount || undefined });
  const rows = list.data ?? [];
  const total = rows.reduce((t, p) => t + p.amount, 0);
  return (
    <>
      <PageHeader title="Supplier payments" description="Payment vouchers to suppliers, applied bill by bill. Anything not applied stays on account as an advance until a bill comes."
        actions={can('MANAGE_ACCOUNTS') && <LinkButton href={`${PAYMENTS}/new`}><Plus className="size-4" aria-hidden /> Pay a supplier</LinkButton>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="relative"><span className="sr-only">Search</span><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Voucher, UTR, bill no. or supplier" className={`${sel} w-64 pl-9`} /></label>
        <SupplierFilter value={supplierId} onChange={setSupplierId} />
        <input aria-label="From date" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={sel} />
        <span className="text-sm text-muted">to</span>
        <input aria-label="To date" type="date" value={to} onChange={(e) => setTo(e.target.value)} className={sel} />
        <label className="flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-line bg-white px-3 text-sm"><input type="checkbox" className="size-4 accent-teal-700" checked={onAccount} onChange={(e) => setOnAccount(e.target.checked)} /> With money on account</label>
      </div>
      <Card className="overflow-hidden">
        <Table minWidth={900}>
          <THead><tr><Th>Voucher</Th><Th>Supplier</Th><Th>Paid by</Th><Th>From</Th><Th className="text-right">Amount</Th><Th>Bills settled</Th><Th className="text-right">On account</Th></tr></THead>
          <tbody>
            {!list.data && <LoadingRow cols={7} error={list.error} />}
            {list.data?.length === 0 && <EmptyRow cols={7}>No payments here.</EmptyRow>}
            {rows.map((p) => (
              <Tr key={p.id} className="hover:bg-aqua-50/60">
                <Td><Link className="font-mono text-sm font-medium text-navy hover:underline" href={`${PAYMENTS}/${p.id}`}>{p.number}</Link><div className="text-xs text-muted">{tallyDate(p.date)}</div></Td>
                <Td>{p.supplier.name}</Td>
                <Td className="text-sm">{PAYMENT_MODE_LABEL[p.mode as PaymentMode]}{p.reference && <div className="text-xs text-muted">{p.reference}</div>}</Td>
                <Td className="text-sm">{p.paidFrom.name}</Td>
                <Td className="num font-semibold">{rupees(p.amount)}</Td>
                <Td className="text-xs">{p.bills.map((b) => <Link key={b.id} className="mr-2 text-teal-700 hover:underline" href={`${BILLS}/${b.id}`}>{b.billNo}</Link>)}</Td>
                <Td className={cn('num', p.onAccount > 0 && 'font-medium text-warn')}>{p.onAccount ? rupees(p.onAccount) : '—'}</Td>
              </Tr>
            ))}
            {rows.length > 1 && <Tr className="bg-canvas font-semibold"><Td colSpan={4}>Total ({rows.length} payments)</Td><Td className="num">{rupees(total)}</Td><Td colSpan={2} /></Tr>}
          </tbody>
        </Table>
      </Card>
    </>
  );
}
