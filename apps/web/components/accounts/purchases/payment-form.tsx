'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { istDateString, PAYMENT_MODE_LABEL, PAYMENT_MODES, round2, tallyDate, type PaymentMode } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardBody, CardHeader, PageHeader } from '@/components/ui/card';
import { SelectField, TextField } from '@/components/ui/field';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { rupees } from '@/lib/format';
import { trpc } from '@/lib/trpc';
import { BillBadges, cellInput, cr, PAYMENTS, useAccountSuppliers } from './common';

/**
 * Pay a supplier (Tally payment voucher) with bill-wise allocation: oldest bills first, or the bills and
 * amounts picked ("Agst Ref"); whatever is not applied stays on account as an advance. Paid from Cash
 * for cash, otherwise the bank, unless another cash / bank ledger is chosen.
 */
export function NewSupplierPayment() {
  const params = useSearchParams();
  const router = useRouter();
  const startBill = params.get('bill');
  const suppliers = useAccountSuppliers();
  const moneyLedgers = trpc.accounts.ledgers.list.useQuery({ cashBank: true });
  const [supplierId, setSupplierId] = useState(params.get('supplier') ?? '');
  const bills = trpc.accounts.purchaseBills.list.useQuery({ supplierId, payment: 'DUE', limit: 500 }, { enabled: !!supplierId });
  const [v, setV] = useState({ date: istDateString(), amount: '', mode: 'NEFT_RTGS' as PaymentMode, reference: '', note: '' });
  const [ledgerId, setLedgerId] = useState('');
  const [how, setHow] = useState<'auto' | 'pick'>(startBill ? 'pick' : 'auto');
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const prefilled = useRef(false);

  // Opened from a bill's "Pay this bill": that bill ticked for what is still due on it.
  useEffect(() => {
    if (prefilled.current || !startBill || !bills.data) return;
    prefilled.current = true;
    const b = bills.data.find((x) => x.id === startBill);
    if (b) { setAlloc({ [b.id]: String(b.due) }); setV((x) => ({ ...x, amount: x.amount || String(b.due) })); }
  }, [bills.data, startBill]);

  const supplier = suppliers.data?.find((s) => s.id === supplierId);
  const open = bills.data ?? [];
  const amount = Number(v.amount) || 0;
  const defaultLedger = moneyLedgers.data?.find((l) => l.systemKey === (v.mode === 'CASH' ? 'CASH' : 'BANK'));
  const paidFrom = ledgerId || defaultLedger?.id || '';
  const picked = Object.entries(alloc).filter(([id, a]) => open.some((b) => b.id === id) && Number(a) > 0);
  const allocated = round2(picked.reduce((t, [, a]) => t + Number(a), 0));
  // What "oldest first" will do (the server applies it the same way: earliest due date first).
  const preview: { id: string; billNo: string; take: number; full: boolean }[] = [];
  if (how === 'auto' && amount > 0) {
    let left = amount;
    for (const b of open) {
      if (left <= 0) break;
      const take = round2(Math.min(b.due, left));
      preview.push({ id: b.id, billNo: b.billNo, take, full: take >= b.due });
      left = round2(left - take);
    }
  }
  const applied = how === 'auto' ? round2(preview.reduce((t, p) => t + p.take, 0)) : allocated;
  const onAccount = round2(Math.max(0, amount - applied));
  const over = picked.some(([id, a]) => Number(a) > (open.find((b) => b.id === id)?.due ?? 0) + 0.001);

  const create = trpc.accounts.supplierPayments.create.useMutation({ onSuccess: (r) => router.push(`${PAYMENTS}/${r.id}?saved=1`) });
  const fe = fieldErrors(create.error);
  const missing = [
    !supplierId && 'the supplier', !(amount > 0) && 'the amount paid', how === 'pick' && over && 'no more than what is due on each bill',
    how === 'pick' && allocated > amount + 0.001 && 'apply no more than the amount paid',
  ].filter(Boolean);
  const save = () => create.mutate({
    supplierId, date: v.date, amount, mode: v.mode, ledgerId: paidFrom || null, reference: v.reference || null, note: v.note || null,
    autoAllocate: how === 'auto', allocations: how === 'auto' ? [] : picked.map(([billId, a]) => ({ billId, amount: Number(a) })),
  });
  const toggle = (id: string, due: number) => {
    if (alloc[id] !== undefined) { const { [id]: _gone, ...rest } = alloc; setAlloc(rest); return; }
    const room = amount > 0 ? round2(amount - allocated) : due;
    setAlloc({ ...alloc, [id]: String(round2(Math.max(0, Math.min(due, room > 0 ? room : due)))) });
  };

  return (
    <div className="flex flex-col gap-5">
      <Link href={PAYMENTS} className="flex w-fit items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> Supplier payments</Link>
      <PageHeader title="Pay a supplier" description="A Payment voucher: Dr the supplier, Cr the cash or bank account it was paid from. Applied to bills oldest first unless you pick them." />
      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <SelectField label="Supplier" value={supplierId} onChange={(e) => { setSupplierId(e.target.value); setAlloc({}); }} error={fe.supplierId}>
            <option value="">Choose…</option>
            {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code}){s.outstanding ? ` · ${cr(s.outstanding)}` : ''}</option>)}
          </SelectField>
          <TextField label="Amount paid (₹)" type="number" step="0.01" min={0} value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} error={fe.amount} />
          <TextField label="Date" type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} error={fe.date} />
          <SelectField label="Paid by" value={v.mode} onChange={(e) => { setV({ ...v, mode: e.target.value as PaymentMode }); setLedgerId(''); }}>
            {PAYMENT_MODES.map((m) => <option key={m} value={m}>{PAYMENT_MODE_LABEL[m]}</option>)}
          </SelectField>
          <SelectField label="Paid from (cash / bank ledger)" value={paidFrom} onChange={(e) => setLedgerId(e.target.value)} error={fe.ledgerId}>
            {!moneyLedgers.data && <option value="">Loading…</option>}
            {moneyLedgers.data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </SelectField>
          <TextField label={v.mode === 'CHEQUE' ? 'Cheque no.' : 'UTR / reference no.'} value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} maxLength={80} />
          <TextField label="Note (optional)" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} maxLength={300} wrapperClassName="sm:col-span-2 lg:col-span-3" />
        </CardBody>
        {supplier && supplier.outstanding != null && (
          <p className="px-5 pb-4 text-sm text-muted">
            Balance with {supplier.name}: <strong className="text-ink">{cr(supplier.outstanding)}</strong>
            {(supplier.overdue ?? 0) > 0 && <> · overdue <strong className="text-danger">{rupees(supplier.overdue)}</strong></>}
          </p>
        )}
      </Card>

      {supplierId && (
        <Card className="overflow-hidden">
          <CardHeader title="Bill-wise details" description="Which bills this payment settles."
            actions={<div role="tablist" className="flex rounded-lg bg-white p-0.5 ring-1 ring-line">
              {([['auto', 'Oldest first'], ['pick', 'Pick bills']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={how === k} onClick={() => setHow(k)} className={cn('h-8 rounded-md px-3 text-sm', how === k ? 'bg-aqua-100 font-semibold text-navy' : 'text-muted')}>{l}</button>)}
            </div>} />
          <Table minWidth={760}>
            <THead><tr>{how === 'pick' && <Th className="w-10" />}<Th>Date</Th><Th>Ref. No.</Th><Th>Due on</Th><Th className="text-right">Bill amount</Th><Th className="text-right">Pending</Th><Th className="w-40 text-right">{how === 'auto' ? 'Will pay' : 'Pay (₹)'}</Th></tr></THead>
            <tbody>
              {!bills.data && <LoadingRow cols={7} error={bills.error} />}
              {bills.data?.length === 0 && <EmptyRow cols={7}>No unpaid bills. The whole payment stays on account as an advance.</EmptyRow>}
              {open.map((b) => {
                const on = alloc[b.id] !== undefined;
                const p = preview.find((x) => x.id === b.id);
                const bad = on && Number(alloc[b.id]) > b.due + 0.001;
                return (
                  <Tr key={b.id} className={cn(on && 'bg-aqua-50/60')}>
                    {how === 'pick' && <Td><input type="checkbox" aria-label={`Pay bill ${b.billNo}`} className="size-4 accent-teal-700" checked={on} onChange={() => toggle(b.id, b.due)} /></Td>}
                    <Td className="whitespace-nowrap">{tallyDate(b.billDate)}</Td>
                    <Td><span className="text-sm font-medium">{b.billNo}</span><div className="text-xs text-muted"><span className="font-mono">{b.number}</span> <BillBadges payStatus={b.payStatus} isOpening={b.isOpening} /></div></Td>
                    <Td className={cn('whitespace-nowrap text-sm', b.overdueDays > 0 && 'text-danger')}>{tallyDate(b.dueDate)}{b.overdueDays > 0 && <div className="text-xs">{b.overdueDays} d overdue</div>}</Td>
                    <Td className="num">{rupees(b.total)}</Td>
                    <Td className="num font-semibold">{rupees(b.due)}</Td>
                    <Td className="text-right">
                      {how === 'auto'
                        ? (p ? <span className="font-medium">{rupees(p.take)}<div className="text-xs text-muted">{p.full ? 'in full' : 'part'}</div></span> : <span className="text-muted">—</span>)
                        : on && <input aria-label={`Amount for bill ${b.billNo}`} aria-invalid={bad} type="number" step="0.01" min={0} max={b.due} value={alloc[b.id]} onChange={(e) => setAlloc({ ...alloc, [b.id]: e.target.value })} className={cn(cellInput, 'w-32 text-right')} />}
                    </Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
          <div className={cn('flex flex-wrap justify-end gap-x-6 gap-y-1 border-t border-line px-5 py-3 text-sm', allocated > amount + 0.001 && how === 'pick' ? 'text-danger' : 'text-muted')}>
            <span>Applied to bills <strong className="text-ink">{rupees(applied)}</strong></span>
            <span>On account (advance) <strong className={onAccount > 0 ? 'text-warn' : 'text-ink'}>{rupees(onAccount)}</strong></span>
            <span>Payment <strong className="text-ink">{rupees(amount)}</strong></span>
          </div>
        </Card>
      )}

      {create.error && !Object.keys(fe).length && <Alert>{errorMessage(create.error)}</Alert>}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {missing.length > 0 && <span className="text-sm text-muted">To save: {missing.join(', ')}.</span>}
        <Button size="lg" loading={create.isPending} disabled={missing.length > 0} onClick={save}>Save payment{amount > 0 ? ` · ${rupees(amount)}` : ''}</Button>
      </div>
    </div>
  );
}
