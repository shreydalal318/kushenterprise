'use client';
import { useState } from 'react';
import Link from 'next/link';
import { drCr, formatINR, tallyDate, type PaymentStatus } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { TextAreaField } from '@/components/ui/field';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { PaymentBadge } from '@/components/sales/status';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { rupees } from '@/lib/format';
import { trpc } from '@/lib/trpc';

export const BILLS = '/app/accounts/purchases';
export const PAYMENTS = '/app/accounts/supplier-payments';
export const PAYABLES = '/app/accounts/payables';

export const sel = 'h-10 rounded-lg border border-line bg-white px-3 text-sm';
export const cellInput = 'h-9 w-full rounded-md border border-line bg-white px-2 text-sm aria-[invalid=true]:border-danger';

/** Amount owed to a supplier the Tally way: "12,500.00 Cr" (a debit balance means we paid in advance). */
export const cr = (owed: number) => drCr(-owed);
export const amt = (n: number) => formatINR(n);

/** Payment state of a bill, plus "Opening" for bills brought over from Tally. */
export function BillBadges({ payStatus, isOpening }: { payStatus: PaymentStatus; isOpening?: boolean }) {
  return <span className="inline-flex flex-wrap gap-1"><PaymentBadge status={payStatus} />{isOpening && <Badge tone="navy">Opening</Badge>}</span>;
}

/** Suppliers to pick from (with what we owe them, when the user may see the books). */
export function useAccountSuppliers() {
  return trpc.accounts.payables.suppliers.useQuery(undefined, { staleTime: 30_000 });
}

export function SupplierFilter({ value, onChange, label = 'All suppliers' }: { value: string; onChange: (id: string) => void; label?: string }) {
  const suppliers = useAccountSuppliers();
  return (
    <select aria-label="Supplier" className={sel} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{label}</option>
      {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  );
}

/** Owner-only actions that need a reason (cancel a bill, delete a payment). */
export function ReasonDialog({ title, description, action, busy, error, onConfirm, onClose }: {
  title: string; description: string; action: string; busy: boolean; error: unknown; onConfirm: (reason: string) => void; onClose: () => void;
}) {
  const [reason, setReason] = useState('');
  const fe = fieldErrors(error);
  return (
    <Dialog open onClose={onClose} title={title} size="sm" description={description}
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="danger" loading={busy} disabled={reason.trim().length < 5} onClick={() => onConfirm(reason.trim())}>{action}</Button></>}>
      <TextAreaField label="Reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} hint="At least 5 characters. It is kept in the activity log." />
      {!!error && !fe.reason && <div className="mt-3"><Alert>{errorMessage(error)}</Alert></div>}
    </Dialog>
  );
}

type VoucherView = { vchType: string; number: string; date: string; narration: string | null; cancelled: boolean; entries: { ledgerId: string; ledger: string; debit: number; credit: number }[] | null };

/** The voucher a document posted, as Tally shows it: Dr lines first ("To"), then Cr ("By"). */
export function VoucherCard({ voucher }: { voucher: VoucherView }) {
  if (!voucher.entries) return null;
  const rows = [...voucher.entries].sort((a, b) => b.debit - a.debit);
  return (
    <Card className="overflow-hidden">
      <CardHeader title={`${voucher.vchType} voucher ${voucher.number}`} description={`${tallyDate(voucher.date)}${voucher.cancelled ? ' · cancelled (left out of all balances)' : ''}`} />
      <Table minWidth={520}>
        <THead><tr><Th>Particulars</Th><Th className="text-right">Debit</Th><Th className="text-right">Credit</Th></tr></THead>
        <tbody>
          {rows.map((e) => (
            <Tr key={e.ledgerId} className={voucher.cancelled ? 'text-muted line-through' : ''}>
              <Td className={e.debit ? '' : 'pl-10'}>{e.debit ? 'Dr' : 'Cr'} {e.ledger}</Td>
              <Td className="num">{e.debit ? amt(e.debit) : ''}</Td><Td className="num">{e.credit ? amt(e.credit) : ''}</Td>
            </Tr>
          ))}
          {voucher.narration && <Tr><Td colSpan={3} className="text-xs italic text-muted">Narration: {voucher.narration}</Td></Tr>}
        </tbody>
      </Table>
    </Card>
  );
}

/** A ledger account the way Tally prints it (accounts.reports.ledger): To / By, voucher, running balance. */
export function TallyLedger({ ledgerId, title = 'Ledger Account' }: { ledgerId: string; title?: string }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const q = trpc.accounts.reports.ledger.useQuery({ ledgerId, from: from || undefined, to: to || undefined });
  const d = q.data;
  const href = (r: NonNullable<typeof d>['rows'][number]) => (r.sourceType === 'PurchaseBill' ? `${BILLS}/${r.sourceId}` : r.sourceType === 'SupplierPayment' ? `${PAYMENTS}/${r.sourceId}` : null);
  return (
    <Card className="overflow-hidden">
      <CardHeader title={title} description={d ? `${tallyDate(d.from)} to ${tallyDate(d.to)}` : undefined}
        actions={<div className="flex gap-2"><input aria-label="From date" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9 rounded-lg border border-line px-2 text-sm" /><input aria-label="To date" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9 rounded-lg border border-line px-2 text-sm" /></div>} />
      <Table minWidth={760}>
        <THead><tr><Th>Date</Th><Th>Particulars</Th><Th>Vch Type</Th><Th>Vch No.</Th><Th className="text-right">Debit</Th><Th className="text-right">Credit</Th><Th className="text-right">Balance</Th></tr></THead>
        <tbody>
          {!d && <LoadingRow cols={7} error={q.error} />}
          {d && (
            <>
              <Tr className="bg-canvas"><Td>{tallyDate(d.from)}</Td><Td className="font-semibold" colSpan={3}>Opening Balance</Td><Td className="num">{d.opening > 0 ? amt(d.opening) : ''}</Td><Td className="num">{d.opening < 0 ? amt(-d.opening) : ''}</Td><Td className="num whitespace-nowrap font-semibold">{drCr(d.opening)}</Td></Tr>
              {d.rows.length === 0 && <EmptyRow cols={7}>No entries in this period.</EmptyRow>}
              {d.rows.map((r, i) => {
                const h = href(r);
                return (
                  <Tr key={`${r.voucherId}-${i}`}>
                    <Td className="whitespace-nowrap">{tallyDate(r.date)}</Td>
                    <Td className="text-sm">{r.particulars}{r.billRef && <div className="text-xs text-muted">Bill {r.billRef}</div>}{r.narration && <div className="text-xs italic text-muted">{r.narration}</div>}</Td>
                    <Td className="text-sm">{r.vchType}</Td>
                    <Td className="text-sm">{h ? <Link className="font-mono text-teal-700 hover:underline" href={h}>{r.vchNo}</Link> : <span className="font-mono">{r.vchNo}</span>}</Td>
                    <Td className="num">{r.debit ? amt(r.debit) : ''}</Td><Td className="num">{r.credit ? amt(r.credit) : ''}</Td>
                    <Td className="num whitespace-nowrap font-semibold">{drCr(r.balance)}</Td>
                  </Tr>
                );
              })}
              <Tr className="bg-canvas"><Td /><Td className="font-semibold" colSpan={3}>Closing Balance</Td><Td className="num font-semibold">{amt(d.totals.debit)}</Td><Td className="num font-semibold">{amt(d.totals.credit)}</Td><Td className="num whitespace-nowrap font-semibold">{drCr(d.closing)}</Td></Tr>
            </>
          )}
        </tbody>
      </Table>
    </Card>
  );
}

export const money = rupees;
