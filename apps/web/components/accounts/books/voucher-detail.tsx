'use client';
import { useState } from 'react';
import Link from 'next/link';
import { ArrowDownLeft, ArrowLeft, ArrowLeftRight, ArrowUpRight, NotebookPen, Plus } from 'lucide-react';
import { addDays, amountInWords, formatDateTime, formatINR, istDateString, tallyDate, VOUCHER_TYPE_LABEL } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { TextAreaField } from '@/components/ui/field';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { trpc } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { amt, BooksTabs, LEDGERS, PrintExcel, VOUCHERS } from './common';

/** Where an auto-posted voucher came from, so it can be opened (and changed only there). */
export function sourceHref(sourceType: string | null, sourceId: string | null): string | null {
  if (!sourceType || !sourceId) return null;
  return ({
    Invoice: `/app/invoices/${sourceId}`, CreditNote: `/api/documents/credit-note/${sourceId}`, PurchaseBill: `/app/accounts/purchases/${sourceId}`,
    SupplierPayment: `/app/accounts/supplier-payments/${sourceId}`, Payment: '/app/payments',
  } as Record<string, string>)[sourceType] ?? null;
}
const SOURCE_NAME: Record<string, string> = { Invoice: 'tax invoice', CreditNote: 'credit note', Payment: 'customer receipt', PurchaseBill: 'purchase bill', SupplierReturn: 'return to supplier', SupplierPayment: 'supplier payment' };

/** One voucher as Tally shows it: By (Dr) / To (Cr) lines, narration, amount in words; print, and (owner) cancel. */
export function VoucherDetail({ id, saved }: { id: string; saved?: boolean }) {
  const { isOwner } = useMe();
  const q = trpc.books.voucher.useQuery({ id });
  const [cancel, setCancel] = useState(false);
  const v = q.data;
  const src = v ? sourceHref(v.sourceType, v.sourceId) : null;
  return (
    <>
      <Link href={VOUCHERS} className="mb-3 flex w-fit items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> Vouchers</Link>
      <PageHeader title={v ? `${v.vchType} ${v.number}` : 'Voucher'} description={v ? <>Dated {tallyDate(v.date)}{v.createdBy ? ` · entered by ${v.createdBy}` : ''}{v.createdAt ? ` on ${formatDateTime(v.createdAt)}` : ''}</> : undefined}
        actions={v && <div className="flex flex-wrap gap-2">
          <PrintExcel pdf={`/api/books/voucher/${v.id}`} />
          {v.manual && <Link href={`${VOUCHERS}/new?type=${v.type}`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line bg-white px-3 text-sm font-semibold hover:bg-aqua-50"><Plus className="size-4" aria-hidden /> Another {v.vchType.toLowerCase()}</Link>}
          {v.canCancel && <Button variant="danger" size="sm" className="h-9" onClick={() => setCancel(true)}>Cancel voucher</Button>}
        </div>} />
      <BooksTabs />
      <div className="flex flex-col gap-4">
        {saved && v && !v.cancelled && <Alert tone="ok">Saved {v.vchType} {v.number} for ₹{formatINR(v.amount)}.</Alert>}
        {q.error && <Alert>{errorMessage(q.error)}</Alert>}
        {v?.cancelled && <Alert tone="warn">Cancelled{v.cancelReason ? `: ${v.cancelReason}` : ''}. It stays for the record but counts nowhere.</Alert>}
        {v && !v.manual && <Alert tone="info">Posted from a {SOURCE_NAME[v.sourceType ?? ''] ?? 'document'}; it changes only through that document.{src && <> <a href={src} className="font-semibold underline">Open it</a>.</>}</Alert>}
        {v?.locked && v.manual && !v.cancelled && isOwner && <Alert tone="info">The books are locked up to {tallyDate(v.lockedUntil)}, so this voucher can't be cancelled.</Alert>}
        <Card className="overflow-hidden">
          <CardHeader title="Particulars" description={v ? <>Amount <b className="text-ink">₹{formatINR(v.amount)}</b></> : undefined} />
          <Table minWidth={640}>
            <THead><tr><Th>Particulars</Th><Th>Group</Th><Th className="text-right">Debit</Th><Th className="text-right">Credit</Th></tr></THead>
            <tbody>
              {!v && <LoadingRow cols={4} error={q.error} />}
              {v?.entries.map((e) => (
                <Tr key={e.sl}>
                  <Td><span className="text-muted">{e.debit ? 'By' : 'To'}</span> <Link href={`${LEDGERS}/${e.ledgerId}`} className="font-medium text-ink hover:text-teal-700 hover:underline">{e.ledger}</Link>{e.billRef && <div className="text-xs text-muted">Bill ref: {e.billRef}</div>}</Td>
                  <Td className="text-sm text-muted">{e.groupName}</Td>
                  <Td className="num">{amt(e.debit)}</Td>
                  <Td className="num">{amt(e.credit)}</Td>
                </Tr>
              ))}
              {v && <Tr className="bg-canvas font-semibold"><Td colSpan={2}>Total</Td><Td className="num">{formatINR(v.entries.reduce((t, e) => t + e.debit, 0))}</Td><Td className="num">{formatINR(v.entries.reduce((t, e) => t + e.credit, 0))}</Td></Tr>}
            </tbody>
          </Table>
          {v && (
            <CardBody className="border-t border-line text-sm">
              {v.narration && <p><span className="text-muted">On account of:</span> <i>{v.narration}</i></p>}
              <p className="mt-1"><span className="text-muted">Amount (in words):</span> <b>{amountInWords(v.amount)}</b></p>
            </CardBody>
          )}
        </Card>
      </div>
      {cancel && v && <CancelVoucher id={v.id} label={`${v.vchType} ${v.number}`} onClose={() => setCancel(false)} onDone={() => { setCancel(false); void q.refetch(); }} />}
    </>
  );
}

function CancelVoucher({ id, label, onClose, onDone }: { id: string; label: string; onClose: () => void; onDone: () => void }) {
  const utils = trpc.useUtils();
  const [reason, setReason] = useState('');
  const m = trpc.accounts.vouchers.cancel.useMutation({ onSuccess: () => { void utils.books.invalidate(); onDone(); } });
  const fe = fieldErrors(m.error);
  return (
    <Dialog open onClose={onClose} title={`Cancel ${label}?`} description="It stays in the Day Book marked cancelled, and drops out of every balance."
      footer={<><Button variant="secondary" onClick={onClose}>Keep it</Button><Button variant="danger" loading={m.isPending} disabled={reason.trim().length < 5} onClick={() => m.mutate({ id, reason: reason.trim() })}>Cancel voucher</Button></>}>
      {m.error && !fe.reason && <div className="mb-3"><Alert>{errorMessage(m.error)}</Alert></div>}
      <TextAreaField label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} error={fe.reason} hint="At least 5 characters, e.g. Entered twice" autoFocus />
    </Dialog>
  );
}

/** Vouchers: the four kinds entered by hand, and the latest ones. */
export function VouchersHome() {
  const { can } = useMe();
  const today = istDateString();
  const book = trpc.books.dayBook.useQuery({ from: addDays(today, -60), to: today }, { enabled: can('VIEW_ACCOUNTS') });
  const manual = (book.data?.rows ?? []).filter((r) => r.manual).reverse().slice(0, 50);
  const kinds = [
    ['PAYMENT', ArrowUpRight, 'Expenses and other money paid out'], ['RECEIPT', ArrowDownLeft, 'Other income, capital, loans received'],
    ['CONTRA', ArrowLeftRight, 'Cash ⇄ bank, bank to bank'], ['JOURNAL', NotebookPen, 'Adjustments without cash or bank'],
  ] as const;
  return (
    <>
      <PageHeader title="Vouchers" description="Payment, Receipt, Contra and Journal entered by hand. Sales, purchases, customer receipts and supplier payments post their own vouchers." />
      <BooksTabs />
      {can('MANAGE_ACCOUNTS') && (
        <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {kinds.map(([k, Icon, hint]) => (
            <Link key={k} href={`${VOUCHERS}/new?type=${k}`} className="flex items-start gap-3 rounded-[var(--radius-card)] border border-line bg-white px-4 py-3 hover:border-teal hover:bg-aqua-50">
              <Icon className="mt-0.5 size-5 text-teal-700" aria-hidden /><span><span className="block font-semibold">New {VOUCHER_TYPE_LABEL[k].toLowerCase()}</span><span className="block text-xs text-muted">{hint}</span></span>
            </Link>
          ))}
        </div>
      )}
      {can('VIEW_ACCOUNTS') && (
        <Card className="overflow-hidden">
          <CardHeader title="Entered by hand (last 60 days)" actions={<Link href="/app/accounts/daybook" className="text-sm font-semibold text-teal-700 hover:underline">Day Book →</Link>} />
          <Table minWidth={720}>
            <THead><tr><Th>Date</Th><Th>Particulars</Th><Th>Vch Type</Th><Th>Vch No.</Th><Th className="text-right">Amount</Th></tr></THead>
            <tbody>
              {!book.data && <LoadingRow cols={5} error={book.error} />}
              {book.data && manual.length === 0 && <EmptyRow cols={5}>No vouchers entered by hand yet.</EmptyRow>}
              {manual.map((r) => (
                <Tr key={r.id} className={r.cancelled ? 'text-muted' : ''}>
                  <Td className="whitespace-nowrap">{tallyDate(r.date)}</Td>
                  <Td>{r.particulars}{r.narration && <div className="text-xs italic text-muted">{r.narration}</div>}</Td>
                  <Td className="text-sm">{r.vchType}{r.cancelled && <> <Badge tone="warn">cancelled</Badge></>}</Td>
                  <Td><Link href={`${VOUCHERS}/${r.id}`} className="font-mono text-sm text-teal-700 hover:underline">{r.number}</Link></Td>
                  <Td className="num">{r.cancelled ? '' : formatINR(r.amount)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
    </>
  );
}
