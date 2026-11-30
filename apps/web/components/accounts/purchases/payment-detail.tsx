'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Link2, Trash2 } from 'lucide-react';
import { formatDateTime, PAYMENT_MODE_LABEL, round2, tallyDate, type PaymentMode } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardBody, CardHeader, PageHeader } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { rupees } from '@/lib/format';
import { trpc } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { BillBadges, BILLS, cellInput, PAYABLES, PAYMENTS, ReasonDialog } from './common';

/** One payment to a supplier: the bills it settled, what is left on account (apply it to bills), delete (owner). */
export function SupplierPaymentDetail({ id, saved }: { id: string; saved: boolean }) {
  const { can, isOwner } = useMe();
  const router = useRouter();
  const utils = trpc.useUtils();
  const q = trpc.accounts.supplierPayments.get.useQuery({ id }, { retry: false });
  const [deleting, setDeleting] = useState(false);
  const [applying, setApplying] = useState(false);
  const remove = trpc.accounts.supplierPayments.remove.useMutation({ onSuccess: async () => { await utils.accounts.invalidate(); router.push(`${PAYMENTS}?deleted=1`); } });
  if (q.error) return <div className="flex flex-col gap-3"><Link href={PAYMENTS} className="flex w-fit items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> Supplier payments</Link><Alert>{errorMessage(q.error)}</Alert></div>;
  if (!q.data) return <p className="text-sm text-muted">Loading…</p>;
  const p = q.data;
  return (
    <div className="flex flex-col gap-5">
      <Link href={PAYMENTS} className="flex w-fit items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> Supplier payments</Link>
      <PageHeader title={`Payment ${p.number}`} description={`${p.supplier.name} · ${tallyDate(p.date)} · ${PAYMENT_MODE_LABEL[p.mode as PaymentMode]}${p.reference ? ` ${p.reference}` : ''}`}
        actions={<div className="flex flex-wrap gap-2">
          {can('VIEW_ACCOUNTS') && <Link href={`${PAYABLES}/${p.supplier.id}`} className="inline-flex h-10 items-center rounded-lg border border-line bg-white px-4 text-sm font-semibold hover:bg-aqua-50">Supplier’s account</Link>}
          {p.onAccount > 0 && can('MANAGE_ACCOUNTS') && <Button onClick={() => setApplying(true)}><Link2 className="size-4" aria-hidden /> Apply to bills</Button>}
          {isOwner && <Button variant="danger" onClick={() => setDeleting(true)}><Trash2 className="size-4" aria-hidden /> Delete payment</Button>}
        </div>} />
      {saved && <Alert tone="ok">Payment saved and posted as Payment voucher {p.number}.{p.onAccount > 0 ? ` ${rupees(p.onAccount)} is kept on account as an advance.` : ''}</Alert>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card className="px-4 py-3"><p className="text-xs text-muted">Paid</p><p className="text-xl font-semibold">{rupees(p.amount)}</p></Card>
        <Card className="px-4 py-3"><p className="text-xs text-muted">Applied to bills</p><p className="text-xl font-semibold">{rupees(p.allocated)}</p></Card>
        <Card className="px-4 py-3"><p className="text-xs text-muted">On account (advance)</p><p className={cn('text-xl font-semibold', p.onAccount > 0 && 'text-warn')}>{rupees(p.onAccount)}</p></Card>
        <Card className="px-4 py-3"><p className="text-xs text-muted">Paid from</p><p className="text-xl font-semibold">{p.paidFrom.name}</p></Card>
      </div>

      <Card className="overflow-hidden">
        <CardHeader title="Bills settled" description="Bill-wise details (Agst Ref)." />
        <Table minWidth={700}>
          <THead><tr><Th>Date</Th><Th>Ref. No.</Th><Th className="text-right">Bill amount</Th><Th className="text-right">Paid by this</Th><Th className="text-right">Still pending</Th><Th>Status</Th></tr></THead>
          <tbody>
            {p.bills.length === 0 && <EmptyRow cols={6}>Not applied to any bill: the whole amount is on account.</EmptyRow>}
            {p.bills.map((b) => (
              <Tr key={b.billId}>
                <Td className="whitespace-nowrap">{tallyDate(b.billDate)}</Td>
                <Td><Link className="text-sm font-medium text-teal-700 hover:underline" href={`${BILLS}/${b.billId}`}>{b.billNo}</Link><div className="font-mono text-xs text-muted">{b.number}</div></Td>
                <Td className="num">{rupees(b.total)}</Td><Td className="num font-semibold">{rupees(b.applied)}</Td><Td className="num">{b.dueNow ? rupees(b.dueNow) : '—'}</Td>
                <Td><BillBadges payStatus={b.payStatus} isOpening={b.isOpening} /></Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>

      <Card>
        <CardBody className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div><span className="text-muted">Voucher: </span>Payment {p.voucher?.number ?? p.number} · Dr {p.supplier.name}, Cr {p.paidFrom.name}</div>
          <div><span className="text-muted">Entered by: </span>{p.createdBy ?? '—'} · {formatDateTime(p.createdAt)}</div>
          {p.voucher?.narration && <div className="sm:col-span-2"><span className="text-muted">Narration: </span><span className="italic">{p.voucher.narration}</span></div>}
          {p.note && <div className="sm:col-span-2"><span className="text-muted">Note: </span>{p.note}</div>}
        </CardBody>
      </Card>

      {applying && <ApplyDialog paymentId={p.id} supplierId={p.supplier.id} left={p.onAccount} onClose={() => setApplying(false)} />}
      {deleting && (
        <ReasonDialog title={`Delete payment ${p.number}`} description={`The ${rupees(p.amount)} comes off ${p.supplier.name}’s account: the bills it paid are due again and its Payment voucher is removed. This is kept in the activity log.`}
          action="Delete payment" busy={remove.isPending} error={remove.error} onClose={() => { setDeleting(false); remove.reset(); }}
          onConfirm={(reason) => remove.mutate({ id: p.id, reason })} />
      )}
    </div>
  );
}

/** Apply money on account to the supplier's unpaid bills: oldest first, or as picked. */
function ApplyDialog({ paymentId, supplierId, left, onClose }: { paymentId: string; supplierId: string; left: number; onClose: () => void }) {
  const utils = trpc.useUtils();
  const bills = trpc.accounts.purchaseBills.list.useQuery({ supplierId, payment: 'DUE', limit: 500 });
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const allocate = trpc.accounts.supplierPayments.allocate.useMutation({ onSuccess: async () => { await utils.accounts.invalidate(); onClose(); } });
  const picked = Object.entries(alloc).filter(([, a]) => Number(a) > 0);
  const total = round2(picked.reduce((t, [, a]) => t + Number(a), 0));
  return (
    <Dialog open onClose={onClose} title="Apply the advance to bills" size="lg" description={`${rupees(left)} of this payment is on account.`}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Back</Button>
        <Button variant="secondary" loading={allocate.isPending} onClick={() => allocate.mutate({ paymentId, autoAllocate: true })}>Oldest bills first</Button>
        <Button loading={allocate.isPending} disabled={!picked.length || total > left + 0.001} onClick={() => allocate.mutate({ paymentId, allocations: picked.map(([billId, a]) => ({ billId, amount: Number(a) })) })}>Apply {rupees(total)}</Button>
      </>}>
      <Table minWidth={560}>
        <THead><tr><Th>Date</Th><Th>Ref. No.</Th><Th>Due on</Th><Th className="text-right">Pending</Th><Th className="w-36 text-right">Apply (₹)</Th></tr></THead>
        <tbody>
          {!bills.data && <LoadingRow cols={5} error={bills.error} />}
          {bills.data?.length === 0 && <EmptyRow cols={5}>No unpaid bills from this supplier yet. The money stays on account.</EmptyRow>}
          {bills.data?.map((b) => (
            <Tr key={b.id}>
              <Td>{tallyDate(b.billDate)}</Td><Td className="text-sm">{b.billNo}</Td><Td className={cn('text-sm', b.overdueDays > 0 && 'text-danger')}>{tallyDate(b.dueDate)}</Td><Td className="num">{rupees(b.due)}</Td>
              <Td><input aria-label={`Apply to bill ${b.billNo}`} type="number" step="0.01" min={0} max={b.due} value={alloc[b.id] ?? ''} onChange={(e) => setAlloc({ ...alloc, [b.id]: e.target.value })} className={cn(cellInput, 'text-right')} /></Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      {total > left + 0.001 && <p className="mt-2 text-sm text-danger">Only {rupees(left)} is on account.</p>}
      {allocate.error && <div className="mt-3"><Alert>{errorMessage(allocate.error)}</Alert></div>}
    </Dialog>
  );
}
