'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Plus, Trash2 } from 'lucide-react';
import { formatINR, istDateString, round2, tallyDate, VOUCHER_TYPE_LABEL, type ManualVoucherType } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardBody, CardHeader, PageHeader } from '@/components/ui/card';
import { TextAreaField } from '@/components/ui/field';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/errors';
import { trpc, type RouterOutputs } from '@/lib/trpc';
import { useMe } from '@/lib/use-me';
import { LedgerDialog } from './chart';
import { BooksTabs, cellInput, drcr, VOUCHERS } from './common';

type Pickers = RouterOutputs['books']['pickers'];
type Pick = Pickers['all'][number];
const num = (s: string) => (/^\d+(\.\d{1,2})?$/.test(s.trim()) ? Number(s.trim()) : NaN);
const amountInput = (s: string) => s.replace(/[^\d.]/g, '').slice(0, 14);
const TITLES: Record<ManualVoucherType, { title: string; hint: string }> = {
  PAYMENT: { title: 'Payment voucher', hint: 'Money paid out of cash or a bank: an expense (rent, salary, courier, repairs…), an asset bought, an advance. Pay suppliers against their bills under Supplier payments.' },
  RECEIPT: { title: 'Receipt voucher', hint: 'Money that came in other than from customers’ invoices: interest, commission, capital brought in, a loan taken. Customer money goes under Payments.' },
  CONTRA: { title: 'Contra voucher', hint: 'Money moved between cash and bank: cash deposited, cash withdrawn, bank to bank.' },
  JOURNAL: { title: 'Journal voucher', hint: 'Adjustments with no cash or bank: provisions, depreciation, corrections. Debits must equal credits.' },
};

function LedgerSelect({ value, onChange, groups, label, invalid }: { value: string; onChange: (id: string) => void; groups: [string, Pick[]][]; label: string; invalid?: boolean }) {
  return (
    <select aria-label={label} aria-invalid={invalid} className={cn(cellInput, 'min-w-56')} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose ledger…</option>
      {groups.filter(([, ls]) => ls.length).map(([g, ls]) => (
        <optgroup key={g} label={g}>{ls.map((l) => <option key={l.id} value={l.id}>{l.name}{l.closing != null ? ` (${drcr(l.closing) || '0.00'})` : ''}</option>)}</optgroup>
      ))}
    </select>
  );
}

/** Enter a Payment, Receipt, Contra or Journal the way Tally does, checked before it is saved. */
export function VoucherEntry({ type }: { type: ManualVoucherType }) {
  const router = useRouter();
  const { can } = useMe();
  const [savedNo, setSavedNo] = useState<string | null>(null);
  const utils = trpc.useUtils();
  const p = trpc.books.pickers.useQuery();
  const settings = trpc.settings.get.useQuery(undefined, { staleTime: 300_000 });
  const [date, setDate] = useState(istDateString());
  const [narration, setNarration] = useState('');
  const [money, setMoney] = useState(''); // cash / bank ledger (payment: paid from; receipt: received into)
  const [rows, setRows] = useState<{ ledgerId: string; amount: string; side: 'Dr' | 'Cr' }[]>([{ ledgerId: '', amount: '', side: 'Dr' }, ...(type === 'JOURNAL' ? [{ ledgerId: '', amount: '', side: 'Cr' as const }] : [])]);
  const [gst, setGst] = useState<{ on: boolean; rate: number; inter: boolean }>({ on: false, rate: 18, inter: false });
  const [contra, setContra] = useState({ from: '', to: '', amount: '' });
  const [newLedger, setNewLedger] = useState<number | null>(null);
  const onSaved = (r: { id: string; number: string }) => {
    void utils.books.invalidate(); void utils.accounts.invalidate();
    // Without VIEW_ACCOUNTS the voucher page is closed to the user: stay here, say it is saved, and start a fresh one.
    if (can('VIEW_ACCOUNTS')) router.push(`${VOUCHERS}/${r.id}?saved=1`);
    else { setSavedNo(r.number); setRows([{ ledgerId: '', amount: '', side: 'Dr' }]); setNarration(''); setContra({ from: '', to: '', amount: '' }); }
  };
  const create = trpc.accounts.vouchers.create.useMutation({ onSuccess: onSaved });
  const expense = trpc.books.recordExpense.useMutation({ onSuccess: onSaved });
  const m = type === 'PAYMENT' ? expense : create;

  const data = p.data;
  const cashBank = data?.cashBank ?? [];
  const firstCash = cashBank.find((l) => l.id === data?.cashId)?.id ?? cashBank[0]?.id ?? '';
  const moneyId = money || (type === 'PAYMENT' || type === 'RECEIPT' ? firstCash : '');
  const groups = useMemo((): [string, Pick[]][] => {
    if (!data) return [];
    const byId = new Map(data.all.map((l) => [l.id, l]));
    const g = (xs: { id: string }[]) => xs.map((x) => byId.get(x.id)!).filter(Boolean);
    const used = new Set([...data.expense, ...data.income, ...data.capital, ...data.assets, ...data.cashBank].map((l) => l.id));
    const rest = data.all.filter((l) => !used.has(l.id) && !l.party);
    const parties = data.all.filter((l) => l.party);
    if (type === 'PAYMENT') return [['Expenses', g(data.expense)], ['Assets, deposits & advances', g(data.assets)], ['Capital & loans (drawings, repayments)', g(data.capital)], ['Other ledgers', rest], ['Customers (refunds)', parties.filter((l) => l.group === 'SUNDRY_DEBTORS')]];
    if (type === 'RECEIPT') return [['Incomes', g(data.income)], ['Capital & loans', g(data.capital)], ['Assets, deposits & advances (refunds)', g(data.assets)], ['Other ledgers', rest], ['Suppliers (refunds)', parties.filter((l) => l.group === 'SUNDRY_CREDITORS')]];
    return [['Expenses', g(data.expense)], ['Incomes', g(data.income)], ['Capital & loans', g(data.capital)], ['Assets, deposits & advances', g(data.assets)], ['Other ledgers', rest], ['Customers & suppliers', parties]];
  }, [data, type]);

  const amounts = rows.map((r) => num(r.amount));
  const sumSide = (side: 'Dr' | 'Cr') => round2(rows.reduce((t, r, i) => t + (r.side === side && amounts[i]! > 0 ? amounts[i]! : 0), 0));
  const linesTotal = round2(rows.reduce((t, _r, i) => t + (amounts[i]! > 0 ? amounts[i]! : 0), 0));
  const tax = type === 'PAYMENT' && gst.on ? round2((linesTotal * gst.rate) / 100) : 0;
  const total = round2(linesTotal + tax);
  const locked = data?.lockedUntil && date <= data.lockedUntil ? data.lockedUntil : null;
  const filled = rows.filter((r) => r.ledgerId || r.amount);
  const badRow = filled.some((r) => !r.ledgerId || !(num(r.amount) > 0));

  let missing: string[] = [];
  if (type === 'CONTRA') {
    const a = num(contra.amount);
    missing = [!contra.from && 'choose where the money came from', !contra.to && 'choose where it went', contra.from && contra.from === contra.to && 'pick two different accounts', !(a > 0) && 'enter the amount'].filter(Boolean) as string[];
  } else if (type === 'JOURNAL') {
    const dr = sumSide('Dr');
    const cr = sumSide('Cr');
    missing = [!filled.length && 'add the lines', badRow && 'every line needs a ledger and an amount', !filled.some((r) => r.side === 'Dr') && 'add a debit line', !filled.some((r) => r.side === 'Cr') && 'add a credit line', dr !== cr && `debits ₹${formatINR(dr)} and credits ₹${formatINR(cr)} must be equal`].filter(Boolean) as string[];
  } else {
    missing = [!moneyId && `choose the ${type === 'PAYMENT' ? 'cash / bank it was paid from' : 'cash / bank it came into'}`, !filled.length && 'add what it was for', badRow && 'every line needs a ledger and an amount'].filter(Boolean) as string[];
  }
  if (locked) missing.push(`pick a date after ${tallyDate(locked)} (the books are locked up to then)`);

  function save() {
    if (missing.length) return;
    const lines = filled.map((r) => ({ ledgerId: r.ledgerId, amount: num(r.amount) }));
    const narr = narration.trim() || null;
    if (type === 'PAYMENT') expense.mutate({ date, paidFromId: moneyId, narration: narr, lines, gstRate: gst.on ? gst.rate : null, interState: gst.inter });
    else if (type === 'RECEIPT') create.mutate({ type, date, narration: narr, entries: [{ ledgerId: moneyId, amount: total }, ...lines.map((l) => ({ ledgerId: l.ledgerId, amount: -l.amount }))] });
    else if (type === 'CONTRA') create.mutate({ type, date, narration: narr, entries: [{ ledgerId: contra.to, amount: num(contra.amount) }, { ledgerId: contra.from, amount: -num(contra.amount) }] });
    else create.mutate({ type, date, narration: narr, entries: filled.map((r) => ({ ledgerId: r.ledgerId, amount: (r.side === 'Dr' ? 1 : -1) * num(r.amount) })) });
  }
  const setRow = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const t = TITLES[type];
  const cashName = (id: string) => cashBank.find((l) => l.id === id)?.name ?? '';
  const cashId = data?.cashId ?? '';
  const firstBank = cashBank.find((l) => l.group === 'BANK_ACCOUNTS')?.id ?? '';

  return (
    <>
      <Link href={VOUCHERS} className="mb-3 flex w-fit items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> Vouchers</Link>
      <PageHeader title={t.title} description={t.hint} />
      <BooksTabs />
      <div role="tablist" className="mb-4 flex w-fit flex-wrap rounded-lg bg-white p-0.5 ring-1 ring-line">
        {(['PAYMENT', 'RECEIPT', 'CONTRA', 'JOURNAL'] as const).map((k) => <Link key={k} role="tab" aria-selected={k === type} href={`${VOUCHERS}/new?type=${k}`} className={cn('h-9 rounded-md px-3 text-sm leading-9', k === type ? 'bg-aqua-100 font-semibold text-navy' : 'text-muted hover:text-ink')}>{VOUCHER_TYPE_LABEL[k]}</Link>)}
      </div>
      {p.error && <Alert>{errorMessage(p.error)}</Alert>}
      {!data && !p.error && <p className="text-sm text-muted">Loading…</p>}
      {data && (
        <Card>
          <CardHeader title={`${VOUCHER_TYPE_LABEL[type]} · number given on saving`} actions={<label className="flex items-center gap-2 text-sm text-muted">Date <input type="date" aria-label="Voucher date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="h-9 rounded-lg border border-line bg-white px-2 text-sm" /></label>} />
          <CardBody className="flex flex-col gap-4">
            {(type === 'PAYMENT' || type === 'RECEIPT') && (
              <label className="flex max-w-md flex-col gap-1.5 text-sm font-medium">{type === 'PAYMENT' ? 'Paid from (Account)' : 'Received into (Account)'}
                <select className="h-10 rounded-lg border border-line bg-white px-3 text-sm font-normal" value={moneyId} onChange={(e) => setMoney(e.target.value)}>
                  {cashBank.map((l) => <option key={l.id} value={l.id}>{l.name}{l.closing != null ? ` (${drcr(l.closing) || '0.00'})` : ''}</option>)}
                </select>
              </label>
            )}

            {type === 'CONTRA' && (
              <>
                <div className="flex flex-wrap gap-2">
                  {[['Cash deposited in bank', cashId, firstBank], ['Cash withdrawn from bank', firstBank, cashId], ['Bank to bank', firstBank, '']].map(([label, from, to]) => (
                    <button key={label} type="button" onClick={() => setContra({ ...contra, from: from!, to: to! })} className="h-9 rounded-lg border border-line bg-white px-3 text-sm hover:bg-aqua-50">{label}</button>
                  ))}
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="flex flex-col gap-1.5 text-sm font-medium">From (Cr: money goes out of)
                    <select className="h-10 rounded-lg border border-line bg-white px-3 text-sm font-normal" value={contra.from} onChange={(e) => setContra({ ...contra, from: e.target.value })}><option value="">Choose…</option>{cashBank.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium">To (Dr: money goes into)
                    <select className="h-10 rounded-lg border border-line bg-white px-3 text-sm font-normal" value={contra.to} onChange={(e) => setContra({ ...contra, to: e.target.value })}><option value="">Choose…</option>{cashBank.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
                  </label>
                  <label className="flex flex-col gap-1.5 text-sm font-medium">Amount (₹)
                    <input inputMode="decimal" className="h-10 rounded-lg border border-line bg-white px-3 text-right text-sm font-normal" value={contra.amount} onChange={(e) => setContra({ ...contra, amount: amountInput(e.target.value) })} placeholder="0.00" />
                  </label>
                </div>
                {contra.from && contra.to && num(contra.amount) > 0 && <p className="text-sm text-muted">By <b className="text-ink">{cashName(contra.to)}</b> (Dr) · To <b className="text-ink">{cashName(contra.from)}</b> (Cr) · ₹{formatINR(num(contra.amount))}</p>}
              </>
            )}

            {type !== 'CONTRA' && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="text-left text-xs uppercase tracking-wide text-muted">
                    <tr>{type === 'JOURNAL' && <th className="w-24 py-2">Dr / Cr</th>}<th className="py-2">Particulars ({type === 'PAYMENT' ? 'what it was for' : type === 'RECEIPT' ? 'where it came from' : 'ledger'})</th>{type === 'JOURNAL' ? <><th className="w-36 py-2 text-right">Debit</th><th className="w-36 py-2 text-right">Credit</th></> : <th className="w-40 py-2 text-right">{type === 'PAYMENT' && gst.on ? 'Amount before GST' : 'Amount'}</th>}<th className="w-10" /></tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => (
                      <tr key={i} className="border-t border-line">
                        {type === 'JOURNAL' && <td className="py-1.5 pr-2"><select aria-label="Debit or credit" className={cellInput} value={r.side} onChange={(e) => setRow(i, { side: e.target.value as 'Dr' | 'Cr' })}><option value="Dr">Dr (By)</option><option value="Cr">Cr (To)</option></select></td>}
                        <td className="py-1.5 pr-2"><div className="flex items-center gap-2"><LedgerSelect label={`Ledger, line ${i + 1}`} value={r.ledgerId} groups={groups} onChange={(id) => setRow(i, { ledgerId: id })} invalid={!!r.amount && !r.ledgerId} /><button type="button" onClick={() => setNewLedger(i)} className="shrink-0 text-xs font-semibold text-teal-700 hover:underline">New</button></div></td>
                        {type === 'JOURNAL' ? (
                          <>
                            <td className="py-1.5 pr-2">{r.side === 'Dr' && <input aria-label={`Debit, line ${i + 1}`} inputMode="decimal" className={cn(cellInput, 'text-right')} value={r.amount} onChange={(e) => setRow(i, { amount: amountInput(e.target.value) })} placeholder="0.00" />}</td>
                            <td className="py-1.5 pr-2">{r.side === 'Cr' && <input aria-label={`Credit, line ${i + 1}`} inputMode="decimal" className={cn(cellInput, 'text-right')} value={r.amount} onChange={(e) => setRow(i, { amount: amountInput(e.target.value) })} placeholder="0.00" />}</td>
                          </>
                        ) : (
                          <td className="py-1.5 pr-2"><input aria-label={`Amount, line ${i + 1}`} inputMode="decimal" className={cn(cellInput, 'text-right')} value={r.amount} onChange={(e) => setRow(i, { amount: amountInput(e.target.value) })} placeholder="0.00" /></td>
                        )}
                        <td className="py-1.5 text-right">{rows.length > 1 && <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => setRows(rows.filter((_x, k) => k !== i))} className="rounded p-1 text-muted hover:text-danger"><Trash2 className="size-4" /></button>}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line">
                      <td colSpan={type === 'JOURNAL' ? 2 : 1} className="py-2"><button type="button" onClick={() => setRows([...rows, { ledgerId: '', amount: '', side: type === 'JOURNAL' && sumSide('Dr') > sumSide('Cr') ? 'Cr' : 'Dr' }])} className="inline-flex items-center gap-1 text-sm font-semibold text-teal-700 hover:underline"><Plus className="size-4" aria-hidden /> Add line</button></td>
                      {type === 'JOURNAL' ? <><td className="num py-2 font-semibold">{formatINR(sumSide('Dr'))}</td><td className="num py-2 font-semibold">{formatINR(sumSide('Cr'))}</td></> : <td className="num py-2 font-semibold">{formatINR(linesTotal)}</td>}
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}

            {type === 'PAYMENT' && (
              <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas p-3">
                <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="accent-teal-700" checked={gst.on} onChange={(e) => setGst({ ...gst, on: e.target.checked })} /> The bill has GST (claim it as input tax)</label>
                {gst.on && (
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <label className="flex items-center gap-2">Rate <select className="h-9 rounded-lg border border-line bg-white px-2" value={gst.rate} onChange={(e) => setGst({ ...gst, rate: Number(e.target.value) })}>{(settings.data?.gstRates.filter((r) => r > 0) ?? [5, 12, 18, 28]).map((r) => <option key={r} value={r}>{r}%</option>)}</select></label>
                    <label className="flex items-center gap-2"><input type="radio" name="gst-where" checked={!gst.inter} onChange={() => setGst({ ...gst, inter: false })} /> Within the state (CGST + SGST)</label>
                    <label className="flex items-center gap-2"><input type="radio" name="gst-where" checked={gst.inter} onChange={() => setGst({ ...gst, inter: true })} /> Another state (IGST)</label>
                    <span className="text-muted">GST ₹{formatINR(tax)}{!gst.inter && tax > 0 ? ` (₹${formatINR(round2(tax / 2))} + ₹${formatINR(round2(tax - round2(tax / 2)))})` : ''}</span>
                  </div>
                )}
              </div>
            )}

            <TextAreaField label="Narration" value={narration} onChange={(e) => setNarration(e.target.value)} placeholder={type === 'PAYMENT' ? 'e.g. Office rent for November paid by cheque 001234' : type === 'CONTRA' ? 'e.g. Cash deposited in HDFC' : 'What this entry is for'} className="min-h-16" />
            {type !== 'CONTRA' && type !== 'JOURNAL' && <p className="text-sm">Total {type === 'PAYMENT' ? 'paid' : 'received'}: <b className="text-lg text-navy">₹{formatINR(total)}</b>{moneyId && <span className="text-muted"> · {type === 'PAYMENT' ? 'from' : 'into'} {cashName(moneyId)}</span>}</p>}
            {savedNo && !m.error && <Alert tone="ok">Saved {VOUCHER_TYPE_LABEL[type]} {savedNo}.</Alert>}
            {m.error && <Alert>{errorMessage(m.error)}</Alert>}
            {missing.length > 0 && filled.length + (contra.amount ? 1 : 0) > 0 && <p className="text-sm text-muted">To save: {missing.join(', ')}.</p>}
            <div><Button size="lg" loading={m.isPending} disabled={missing.length > 0} onClick={save}>Save {VOUCHER_TYPE_LABEL[type].toLowerCase()}</Button></div>
          </CardBody>
        </Card>
      )}
      {newLedger != null && <LedgerDialog ledger={null} defaultGroup={type === 'RECEIPT' ? 'INDIRECT_INCOMES' : 'INDIRECT_EXPENSES'} onClose={() => setNewLedger(null)} onSaved={(l) => { void p.refetch().then(() => setRow(newLedger, { ledgerId: l.id })); }} />}
    </>
  );
}
