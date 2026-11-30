'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Ban, Wallet } from 'lucide-react';
import { formatDateTime, PAYMENT_MODE_LABEL, tallyDate, type PaymentMode } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardBody, CardHeader, PageHeader } from '@/components/ui/card';
import { LinkButton } from '@/components/ui/link-button';
import { EmptyRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { rupees } from '@/lib/format';
import { trpc } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { BillBadges, BILLS, PAYABLES, PAYMENTS, ReasonDialog, VoucherCard } from './common';

/** One supplier bill: what was bought, the taxes, what has been paid against it, and its Purchase voucher. */
export function PurchaseBillDetail({ id, saved }: { id: string; saved: boolean }) {
  const { can, isOwner } = useMe();
  const router = useRouter();
  const utils = trpc.useUtils();
  const q = trpc.accounts.purchaseBills.get.useQuery({ id });
  const [cancelling, setCancelling] = useState(false);
  const cancel = trpc.accounts.purchaseBills.cancel.useMutation({ onSuccess: async () => { await utils.accounts.invalidate(); setCancelling(false); } });
  if (q.error) return <Alert>{errorMessage(q.error)}</Alert>;
  if (!q.data) return <p className="text-sm text-muted">Loading…</p>;
  const b = q.data;
  const cancelled = b.status === 'CANCELLED';
  const inter = b.taxType === 'INTER_STATE';
  const goods = b.lines.some((l) => l.variantId);
  return (
    <div className="flex flex-col gap-5">
      <Link href={BILLS} className="flex w-fit items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> Purchase bills</Link>
      <PageHeader title={`Bill ${b.billNo}`}
        description={<span className="flex flex-wrap items-center gap-2">{b.supplier.name} · {tallyDate(b.billDate)} · voucher <span className="font-mono">{b.number}</span> {cancelled ? <span className="font-semibold text-danger">Cancelled</span> : <BillBadges payStatus={b.payStatus} isOpening={b.isOpening} />}</span>}
        actions={<div className="flex flex-wrap gap-2">
          {can('VIEW_ACCOUNTS') && <LinkButton variant="secondary" href={`${PAYABLES}/${b.supplier.id}`}>Supplier’s account</LinkButton>}
          {!cancelled && b.due > 0 && can('MANAGE_ACCOUNTS') && <LinkButton href={`${PAYMENTS}/new?supplier=${b.supplier.id}&bill=${b.id}`}><Wallet className="size-4" aria-hidden /> Pay this bill</LinkButton>}
          {!cancelled && !b.isOpening && isOwner && <Button variant="danger" onClick={() => setCancelling(true)}><Ban className="size-4" aria-hidden /> Cancel bill</Button>}
        </div>} />
      {saved && <Alert tone="ok">Bill saved and posted to the books as Purchase voucher {b.number}.{b.due > 0 ? ' Pay it from here when it is due.' : ''}</Alert>}
      {cancelled && <Alert>Cancelled{b.cancelledAt ? ` on ${formatDateTime(b.cancelledAt)}` : ''}: {b.cancelReason}. Its voucher stays for the record and is left out of all balances.</Alert>}
      {b.isOpening && <Alert tone="info">Opening bill brought over from Tally: it is part of the supplier’s opening balance, so it has no items and no voucher here. Payments can be applied to it.</Alert>}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card className="px-4 py-3"><p className="text-xs text-muted">Bill amount</p><p className="text-xl font-semibold">{rupees(b.grandTotal)}</p></Card>
        <Card className="px-4 py-3"><p className="text-xs text-muted">Paid</p><p className="text-xl font-semibold">{rupees(b.amountPaid)}</p></Card>
        <Card className="px-4 py-3"><p className="text-xs text-muted">Pending</p><p className={cn('text-xl font-semibold', b.overdueDays > 0 ? 'text-danger' : 'text-navy')}>{rupees(b.due)}</p></Card>
        <Card className="px-4 py-3"><p className="text-xs text-muted">Due on</p><p className={cn('text-xl font-semibold', b.overdueDays > 0 && 'text-danger')}>{tallyDate(b.dueDate)}</p>{b.overdueDays > 0 && <p className="text-xs text-danger">{b.overdueDays} days overdue</p>}</Card>
      </div>

      <Card>
        <CardBody className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <Info k="Supplier" v={<>{b.supplier.name} <span className="text-muted">({b.supplier.code})</span></>} />
          <Info k="GSTIN" v={b.supplier.gstin ?? '—'} />
          <Info k="State" v={`${b.supplier.stateName} (${b.supplier.stateCode}) · ${inter ? 'IGST' : 'CGST + SGST'}`} />
          <Info k="Supplier’s bill" v={`${b.billNo} dt ${tallyDate(b.billDate)}`} />
          <Info k="Goods received" v={b.grn ? `${b.grn.number} (${tallyDate(b.grn.date)})` : goods ? '—' : 'Not goods (direct bill)'} />
          <Info k="Entered by" v={`${b.createdBy ?? '—'} · ${formatDateTime(b.createdAt)}`} />
          {b.note && <Info k="Note" v={b.note} />}
        </CardBody>
      </Card>

      {!b.isOpening && (
        <Card className="overflow-hidden">
          <CardHeader title="Particulars" />
          <Table minWidth={860}>
            <THead><tr><Th className="w-10">Sl</Th><Th>Description</Th><Th>HSN / SAC</Th><Th className="text-right">Qty</Th><Th className="text-right">Rate</Th><Th className="text-right">Disc %</Th><Th className="text-right">GST %</Th><Th className="text-right">Taxable</Th></tr></THead>
            <tbody>
              {b.lines.map((l) => (
                <Tr key={l.id}>
                  <Td className="text-muted">{l.sl}</Td>
                  <Td>{l.description}{l.ledger && <div className="text-xs text-muted">Ledger: {l.ledger.name}</div>}</Td>
                  <Td className="font-mono text-xs">{l.hsnCode ?? ''}</Td>
                  <Td className="num">{l.qty == null ? '' : `${l.qty} ${l.unit ?? ''}`}</Td>
                  <Td className="num">{rupees(l.rate)}</Td><Td className="num">{l.discPct ? l.discPct : ''}</Td><Td className="num">{l.gstRate}</Td>
                  <Td className="num font-medium">{rupees(l.amount)}</Td>
                </Tr>
              ))}
              <Tr className="bg-canvas"><Td colSpan={7} className="text-right text-muted">Taxable value</Td><Td className="num font-semibold">{rupees(b.taxableTotal)}</Td></Tr>
              {b.taxByRate.filter((t) => t.rate > 0).map((t) => (inter
                ? <Tr key={t.rate}><Td colSpan={7} className="text-right text-muted">IGST @ {t.rate}% on {rupees(t.taxable)}</Td><Td className="num">{rupees(t.igst)}</Td></Tr>
                : <Tr key={t.rate}><Td colSpan={7} className="text-right text-muted">CGST @ {t.rate / 2}% + SGST @ {t.rate / 2}% on {rupees(t.taxable)}</Td><Td className="num">{rupees(t.cgst + t.sgst)}</Td></Tr>))}
              {b.roundOff !== 0 && <Tr><Td colSpan={7} className="text-right text-muted">Round off</Td><Td className="num">{rupees(b.roundOff)}</Td></Tr>}
              <Tr className="bg-canvas"><Td colSpan={7} className="text-right font-semibold">Total</Td><Td className="num text-base font-semibold">{rupees(b.grandTotal)}</Td></Tr>
            </tbody>
          </Table>
        </Card>
      )}

      <Card className="overflow-hidden">
        <CardHeader title="Payments applied" description={b.due > 0 && !cancelled ? `${rupees(b.due)} still to pay` : undefined} />
        <Table minWidth={640}>
          <THead><tr><Th>Payment voucher</Th><Th>Date</Th><Th>Paid by</Th><Th>From</Th><Th className="text-right">Applied</Th></tr></THead>
          <tbody>
            {b.payments.length === 0 && <EmptyRow cols={5}>Nothing paid against this bill yet.</EmptyRow>}
            {b.payments.map((p) => (
              <Tr key={p.id}>
                <Td><Link className="font-mono text-sm text-teal-700 hover:underline" href={`${PAYMENTS}/${p.id}`}>{p.number}</Link></Td>
                <Td>{tallyDate(p.date)}</Td>
                <Td className="text-sm">{PAYMENT_MODE_LABEL[p.mode as PaymentMode]}{p.reference && <div className="text-xs text-muted">{p.reference}</div>}</Td>
                <Td className="text-sm">{p.paidFrom}</Td>
                <Td className="num font-medium">{rupees(p.amount)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </Card>

      {b.voucher?.entries && <VoucherCard voucher={b.voucher} />}

      {cancelling && (
        <ReasonDialog title={`Cancel bill ${b.billNo}`} description="The bill and its Purchase voucher are kept for the record, marked cancelled, and left out of all balances. You can then enter the bill again correctly."
          action="Cancel bill" busy={cancel.isPending} error={cancel.error} onClose={() => { setCancelling(false); cancel.reset(); }}
          onConfirm={(reason) => cancel.mutate({ id: b.id, reason }, { onSuccess: () => router.refresh() })} />
      )}
    </div>
  );
}

const Info = ({ k, v }: { k: string; v: React.ReactNode }) => <div><span className="text-muted">{k}: </span><span className="text-ink">{v}</span></div>;
