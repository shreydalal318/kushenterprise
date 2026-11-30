'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, PackageCheck, Plus, Receipt, Search, Trash2 } from 'lucide-react';
import { addDays, canBookOnPurchaseLine, computeGst, istDateString, PURCHASE_LINE_GROUPS, accountGroup, round2, tallyDate, type TaxType } from '@kush/core';
import { Button } from '@/components/ui/button';
import { Alert, Card, CardBody, CardHeader, PageHeader } from '@/components/ui/card';
import { Dialog } from '@/components/ui/dialog';
import { SelectField, TextAreaField, TextField } from '@/components/ui/field';
import { EmptyRow, LoadingRow, Table, Td, Th, THead, Tr } from '@/components/ui/table';
import { cn } from '@/lib/cn';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { rupees } from '@/lib/format';
import { trpc } from '@/lib/trpc';
import { BILLS, cellInput, sel, useAccountSuppliers } from './common';

const GST_RATES = ['0', '5', '12', '18', '28', '40'];
interface Line { key: string; variantId?: string; ledgerId?: string; description: string; hsnCode: string; qty: string; unit: string; rate: string; discPct: string; gstRate: string }
let seq = 0;
const blankLine = (): Line => ({ key: `l${++seq}`, ledgerId: '', description: '', hsnCode: '', qty: '', unit: '', rate: '', discPct: '0', gstRate: '18' });
const n = (v: string) => (v.trim() === '' ? NaN : Number(v));

/**
 * Enter a supplier's bill (Tally purchase voucher): from a GRN (items, rates, HSN and GST filled in from
 * the goods received) or a direct bill for expenses booked to their own ledger. The total printed on the
 * supplier's bill can be entered: up to ₹1 difference goes to Round Off.
 */
export function NewPurchaseBill() {
  const params = useSearchParams();
  const router = useRouter();
  const [mode, setMode] = useState<'grn' | 'direct'>(params.get('mode') === 'direct' ? 'direct' : 'grn');
  const [grnId, setGrnId] = useState(params.get('grn') ?? '');
  const draft = trpc.accounts.purchaseBills.fromGrn.useQuery({ grnId }, { enabled: mode === 'grn' && !!grnId, retry: false });
  const suppliers = useAccountSuppliers();
  const [supplierId, setSupplierId] = useState(params.get('supplier') ?? '');
  const [billNo, setBillNo] = useState('');
  const [billDate, setBillDate] = useState(istDateString());
  const [dueDate, setDueDate] = useState('');
  const [dueTouched, setDueTouched] = useState(false);
  const [billTotal, setBillTotal] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const loadedFor = useRef('');

  // A GRN's draft fills the form once (the user may then correct rates to match the supplier's bill).
  useEffect(() => {
    const d = draft.data;
    if (mode !== 'grn' || !d || loadedFor.current === d.grn.id) return;
    loadedFor.current = d.grn.id;
    setSupplierId(d.supplier.id); setBillNo(d.billNo); setBillDate(d.billDate); setDueDate(d.dueDate); setDueTouched(false); setBillTotal('');
    setLines(d.lines.map((l) => ({ key: `l${++seq}`, variantId: l.variantId, description: l.description, hsnCode: l.hsnCode, qty: String(l.qty), unit: l.unit, rate: String(l.rate), discPct: String(l.discPct), gstRate: String(l.gstRate) })));
  }, [draft.data, mode]);

  const supplier = suppliers.data?.find((s) => s.id === supplierId);
  const terms = mode === 'grn' ? draft.data?.supplier.paymentTermsDays : supplier?.paymentTermsDays;
  const taxType: TaxType | undefined = mode === 'grn' ? draft.data?.taxType : supplier?.taxType;
  // Due date follows the bill date and the supplier's terms until it is changed by hand.
  useEffect(() => {
    if (!dueTouched && terms != null && /^\d{4}-\d{2}-\d{2}$/.test(billDate)) setDueDate(addDays(billDate, terms));
  }, [billDate, terms, dueTouched]);

  const valid = lines.filter((l) => (l.variantId || l.ledgerId) && n(l.rate) >= 0);
  // Same arithmetic as the server (GST per HSN + rate, total to the rupee); 'A'/'B' stand for same / other state.
  const gst = taxType ? computeGst('A', taxType === 'INTER_STATE' ? 'B' : 'A', valid.map((l) => ({
    qty: l.variantId ? (n(l.qty) || 0) : (n(l.qty) || 1), rate: n(l.rate) || 0, discPct: n(l.discPct) || 0, hsn: l.hsnCode, gstRate: n(l.gstRate) || 0,
  }))) : null;
  const typed = n(billTotal);
  const exact = gst ? round2(gst.taxable + gst.totalTax) : 0;
  const roundOff = gst ? (Number.isNaN(typed) ? gst.roundOff : round2(typed - exact)) : 0;
  const total = gst ? (Number.isNaN(typed) ? gst.total : round2(typed)) : 0;
  const tooFar = !Number.isNaN(typed) && Math.abs(roundOff) > 1;

  const create = trpc.accounts.purchaseBills.create.useMutation({ onSuccess: (r) => router.push(`${BILLS}/${r.id}?saved=1`) });
  const fe = fieldErrors(create.error);
  const switchMode = (m: 'grn' | 'direct') => {
    setMode(m); create.reset(); loadedFor.current = '';
    if (m === 'direct') { setGrnId(''); setLines([blankLine()]); setBillNo(''); setBillTotal(''); setDueTouched(false); }
    else { setLines([]); }
  };
  const update = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const save = () => create.mutate({
    supplierId, billNo, billDate, dueDate: dueDate || null, grnId: mode === 'grn' ? grnId : null, note: note || null,
    billTotal: Number.isNaN(typed) ? null : typed,
    lines: valid.map((l) => (l.variantId
      ? { variantId: l.variantId, description: l.description, hsnCode: l.hsnCode, qty: n(l.qty), unit: l.unit, rate: n(l.rate), discPct: n(l.discPct) || 0, gstRate: n(l.gstRate) || 0 }
      : { ledgerId: l.ledgerId, description: l.description || null, hsnCode: l.hsnCode || null, qty: l.qty ? n(l.qty) : null, unit: l.unit || null, rate: n(l.rate), discPct: n(l.discPct) || 0, gstRate: n(l.gstRate) || 0 })),
  });
  const missing = [
    !supplierId && 'the supplier', !billNo.trim() && 'the supplier’s bill number', !valid.length && 'at least one line',
    mode === 'grn' && !grnId && 'the goods receipt (GRN)', tooFar && 'a bill total within ₹1 of items + GST',
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-5">
      <Link href={BILLS} className="flex w-fit items-center gap-1 text-sm text-teal-700 hover:underline"><ArrowLeft className="size-4" aria-hidden /> Purchase bills</Link>
      <PageHeader title="New purchase bill" description="Enter the supplier’s bill as it reads. Goods: pick the GRN they came on. Expenses (courier, rent, repairs): a direct bill." />
      <div role="tablist" className="flex w-fit rounded-lg bg-white p-0.5 ring-1 ring-line">
        {([['grn', 'From goods received (GRN)', PackageCheck], ['direct', 'Direct bill (expenses)', Receipt]] as const).map(([k, l, Icon]) => (
          <button key={k} role="tab" aria-selected={mode === k} onClick={() => switchMode(k)} className={cn('flex h-9 items-center gap-2 rounded-md px-3 text-sm', mode === k ? 'bg-aqua-100 font-semibold text-navy' : 'text-muted')}><Icon className="size-4" aria-hidden />{l}</button>
        ))}
      </div>

      {mode === 'grn' && !grnId && <GrnPicker onPick={(id) => { setGrnId(id); loadedFor.current = ''; }} />}
      {mode === 'grn' && grnId && draft.error && <Alert>{errorMessage(draft.error)} <button className="ml-2 underline" onClick={() => setGrnId('')}>Choose another GRN</button></Alert>}
      {mode === 'grn' && grnId && !draft.data && !draft.error && <p className="text-sm text-muted">Loading the goods receipt…</p>}
      {mode === 'grn' && draft.data?.billed && (
        <Alert tone="warn">{draft.data.grn.number} is already billed on <Link className="font-semibold underline" href={`${BILLS}/${draft.data.billed.id}`}>{draft.data.billed.number}</Link> (bill {draft.data.billed.billNo}). <button className="ml-2 underline" onClick={() => setGrnId('')}>Choose another GRN</button></Alert>
      )}

      {(mode === 'direct' || (draft.data && !draft.data.billed)) && (
        <>
          <Card>
            <CardHeader title="Bill details"
              description={mode === 'grn' && draft.data ? <>Goods received on <span className="font-mono">{draft.data.grn.number}</span> ({tallyDate(draft.data.grn.date)}){draft.data.grn.po ? ` against ${draft.data.grn.po.number}` : ''} · <button className="text-teal-700 underline" onClick={() => setGrnId('')}>change</button></> : 'Courier, rent, repairs, equipment: each line goes to its own ledger with input GST.'} />
            <CardBody className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {mode === 'grn' && draft.data
                ? <TextField label="Supplier" value={`${draft.data.supplier.name} (${draft.data.supplier.code})`} readOnly disabled />
                : (
                  <SelectField label="Supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} error={fe.supplierId}>
                    <option value="">Choose…</option>
                    {suppliers.data?.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
                  </SelectField>
                )}
              <TextField label="Supplier’s bill no." value={billNo} onChange={(e) => setBillNo(e.target.value)} error={fe.billNo} maxLength={60} />
              <TextField label="Bill date" type="date" value={billDate} onChange={(e) => setBillDate(e.target.value)} error={fe.billDate} />
              <TextField label="Due on" type="date" value={dueDate} onChange={(e) => { setDueDate(e.target.value); setDueTouched(true); }} error={fe.dueDate} hint={terms != null ? `Supplier’s terms: ${terms} days` : undefined} />
            </CardBody>
            {taxType && <p className="px-5 pb-4 text-sm text-muted">{taxType === 'INTER_STATE' ? 'Supplier is in another state: IGST.' : 'Supplier is in our state: CGST + SGST.'}</p>}
          </Card>

          <Card className="overflow-hidden">
            <CardHeader title={mode === 'grn' ? 'Items received' : 'Lines'} description={mode === 'grn' ? 'Filled in from the GRN. Correct a rate or discount if the supplier’s bill differs.' : undefined}
              actions={mode === 'direct' ? <Button variant="secondary" size="sm" onClick={() => setLines((ls) => [...ls, blankLine()])}><Plus className="size-4" aria-hidden /> Add line</Button> : undefined} />
            {mode === 'grn' ? <GrnLines lines={lines} amounts={gst?.lines.map((l) => l.amount) ?? []} update={update} /> : <DirectLines lines={lines} amounts={gst?.lines.map((l) => l.amount) ?? []} valid={valid} update={update} remove={(k) => setLines((ls) => ls.filter((l) => l.key !== k))} />}
          </Card>

          <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
            <Card><CardBody><TextAreaField label="Note (optional)" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></CardBody></Card>
            <Card>
              <CardBody className="flex flex-col gap-2 text-sm">
                <Row k="Taxable value" v={rupees(gst?.taxable ?? 0)} />
                {taxType === 'INTER_STATE' ? <Row k="IGST" v={rupees(gst?.igst ?? 0)} /> : <><Row k="CGST" v={rupees(gst?.cgst ?? 0)} /><Row k="SGST" v={rupees(gst?.sgst ?? 0)} /></>}
                <Row k="Round off" v={rupees(roundOff)} tone={tooFar ? 'danger' : undefined} />
                <div className="border-t border-line pt-2"><Row k="Bill total" v={rupees(total)} strong /></div>
                <TextField label="Total on the supplier’s bill (optional)" type="number" step="0.01" min={0} value={billTotal} onChange={(e) => setBillTotal(e.target.value)} error={fe.billTotal}
                  hint={Number.isNaN(typed) ? `We make it ${rupees(gst?.total ?? 0)}. Enter the printed total to check it.` : tooFar ? undefined : roundOff === 0 ? 'Matches items + GST exactly.' : `Matches: the ${rupees(Math.abs(roundOff))} difference goes to Round Off.`} />
                {tooFar && <Alert>The supplier’s total is {rupees(Math.abs(roundOff))} away from items + GST ({rupees(exact)}). Check the rates, discounts and GST before saving.</Alert>}
              </CardBody>
            </Card>
          </div>

          {create.error && !Object.keys(fe).length && <Alert>{errorMessage(create.error)}</Alert>}
          <div className="flex flex-wrap items-center justify-end gap-3">
            {missing.length > 0 && <span className="text-sm text-muted">To save: {missing.join(', ')}.</span>}
            <Button size="lg" loading={create.isPending} disabled={missing.length > 0} onClick={save}>Save bill{total > 0 ? ` · ${rupees(total)}` : ''}</Button>
          </div>
        </>
      )}
    </div>
  );
}

function Row({ k, v, strong, tone }: { k: string; v: string; strong?: boolean; tone?: 'danger' }) {
  return <div className={cn('flex justify-between gap-3', strong && 'text-base font-semibold', tone === 'danger' && 'text-danger')}><span className={strong ? '' : 'text-muted'}>{k}</span><span className="tabular-nums">{v}</span></div>;
}

/** GRNs with no bill yet, oldest first; pick the one this bill is for. */
function GrnPicker({ onPick }: { onPick: (id: string) => void }) {
  const [q, setQ] = useState('');
  const grns = trpc.accounts.purchaseBills.unbilledGrns.useQuery({ q: q.trim() || undefined });
  return (
    <Card className="overflow-hidden">
      <CardHeader title="Which goods receipt is this bill for?" description="Goods received that have no bill yet, oldest first."
        actions={<label className="relative"><span className="sr-only">Search</span><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="GRN, invoice no. or supplier" className={`${sel} w-64 pl-9`} /></label>} />
      <Table minWidth={720}>
        <THead><tr><Th>GRN</Th><Th>Supplier</Th><Th>Supplier invoice</Th><Th className="text-right">Units</Th><Th className="text-right">Value</Th><Th /></tr></THead>
        <tbody>
          {!grns.data && <LoadingRow cols={6} error={grns.error} />}
          {grns.data?.length === 0 && <EmptyRow cols={6}>{q ? 'No GRN matches.' : 'Every GRN has its bill. For courier, rent or repairs use a direct bill.'}</EmptyRow>}
          {grns.data?.map((g) => (
            <Tr key={g.id} className="hover:bg-aqua-50/60">
              <Td><span className="font-mono text-sm font-medium">{g.number}</span><div className="text-xs text-muted">{tallyDate(g.date)}</div></Td>
              <Td>{g.supplier.name}</Td>
              <Td className="text-sm">{g.supplierInvoiceNo ?? '—'}{g.supplierInvoiceDate && <div className="text-xs text-muted">{tallyDate(g.supplierInvoiceDate)}</div>}</Td>
              <Td className="num">{g.units}</Td><Td className="num">{rupees(g.value)}</Td>
              <Td className="text-right"><Button size="sm" onClick={() => onPick(g.id)}>Choose</Button></Td>
            </Tr>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function GrnLines({ lines, amounts, update }: { lines: Line[]; amounts: number[]; update: (key: string, p: Partial<Line>) => void }) {
  return (
    <Table minWidth={900}>
      <THead><tr><Th>Item</Th><Th>HSN</Th><Th className="w-24 text-right">Qty</Th><Th className="w-32 text-right">Rate</Th><Th className="w-24 text-right">Disc %</Th><Th className="w-24">GST %</Th><Th className="text-right">Taxable</Th></tr></THead>
      <tbody>
        {lines.map((l, i) => (
          <Tr key={l.key}>
            <Td className="text-sm font-medium">{l.description}</Td>
            <Td className="font-mono text-xs">{l.hsnCode}</Td>
            <Td><input aria-label={`Quantity, line ${i + 1}`} type="number" min={1} step={1} className={cn(cellInput, 'text-right')} value={l.qty} onChange={(e) => update(l.key, { qty: e.target.value })} /></Td>
            <Td><input aria-label={`Rate, line ${i + 1}`} type="number" min={0} step="0.01" className={cn(cellInput, 'text-right')} value={l.rate} onChange={(e) => update(l.key, { rate: e.target.value })} /></Td>
            <Td><input aria-label={`Discount, line ${i + 1}`} type="number" min={0} max={100} step="0.01" className={cn(cellInput, 'text-right')} value={l.discPct} onChange={(e) => update(l.key, { discPct: e.target.value })} /></Td>
            <Td><select aria-label={`GST rate, line ${i + 1}`} className={cellInput} value={l.gstRate} onChange={(e) => update(l.key, { gstRate: e.target.value })}>{[...new Set([...GST_RATES, l.gstRate])].map((r) => <option key={r} value={r}>{r}%</option>)}</select></Td>
            <Td className="num">{rupees(amounts[i] ?? 0)}</Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

function DirectLines({ lines, valid, amounts, update, remove }: { lines: Line[]; valid: Line[]; amounts: number[]; update: (key: string, p: Partial<Line>) => void; remove: (key: string) => void }) {
  const ledgers = trpc.accounts.ledgers.list.useQuery();
  const [adding, setAdding] = useState<string | null>(null);
  const options = (ledgers.data ?? []).filter((l) => canBookOnPurchaseLine(l));
  const groups = PURCHASE_LINE_GROUPS.map((g) => ({ g, name: accountGroup(g)?.name ?? g, items: options.filter((l) => l.group === g) })).filter((x) => x.items.length);
  return (
    <>
      <Table minWidth={980}>
        <THead><tr><Th className="w-64">Ledger</Th><Th>Description</Th><Th className="w-28">HSN / SAC</Th><Th className="w-32 text-right">Amount</Th><Th className="w-20 text-right">Disc %</Th><Th className="w-24">GST %</Th><Th className="text-right">Taxable</Th><Th className="w-10" /></tr></THead>
        <tbody>
          {lines.map((l, i) => {
            const at = valid.indexOf(l);
            return (
              <Tr key={l.key}>
                <Td>
                  <select aria-label={`Ledger, line ${i + 1}`} className={cellInput} value={l.ledgerId ?? ''} onChange={(e) => (e.target.value === '+' ? setAdding(l.key) : update(l.key, { ledgerId: e.target.value }))}>
                    <option value="">Choose a ledger…</option>
                    {groups.map((g) => <optgroup key={g.g} label={g.name}>{g.items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>)}
                    <option value="+">+ New ledger…</option>
                  </select>
                </Td>
                <Td><input aria-label={`Description, line ${i + 1}`} className={cellInput} value={l.description} onChange={(e) => update(l.key, { description: e.target.value })} placeholder="e.g. Courier for November" maxLength={200} /></Td>
                <Td><input aria-label={`HSN or SAC, line ${i + 1}`} className={cellInput} value={l.hsnCode} onChange={(e) => update(l.key, { hsnCode: e.target.value })} maxLength={10} /></Td>
                <Td><input aria-label={`Amount, line ${i + 1}`} type="number" min={0} step="0.01" className={cn(cellInput, 'text-right')} value={l.rate} onChange={(e) => update(l.key, { rate: e.target.value })} /></Td>
                <Td><input aria-label={`Discount, line ${i + 1}`} type="number" min={0} max={100} step="0.01" className={cn(cellInput, 'text-right')} value={l.discPct} onChange={(e) => update(l.key, { discPct: e.target.value })} /></Td>
                <Td><select aria-label={`GST rate, line ${i + 1}`} className={cellInput} value={l.gstRate} onChange={(e) => update(l.key, { gstRate: e.target.value })}>{GST_RATES.map((r) => <option key={r} value={r}>{r}%</option>)}</select></Td>
                <Td className="num">{at >= 0 ? rupees(amounts[at] ?? 0) : '—'}</Td>
                <Td>{lines.length > 1 && <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => remove(l.key)} className="rounded p-1 text-muted hover:bg-danger-50 hover:text-danger"><Trash2 className="size-4" /></button>}</Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>
      {adding && <NewLedgerDialog onClose={() => setAdding(null)} onCreated={(id) => { update(adding, { ledgerId: id }); setAdding(null); }} />}
    </>
  );
}

/** A purchase, expense or fixed-asset ledger made on the spot (Courier Charges, Rent, Repairs & Maintenance…). */
function NewLedgerDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [group, setGroup] = useState('INDIRECT_EXPENSES');
  const create = trpc.accounts.ledgers.create.useMutation({ onSuccess: async (l) => { await utils.accounts.ledgers.list.invalidate(); onCreated(l.id); } });
  const fe = fieldErrors(create.error);
  return (
    <Dialog open onClose={onClose} title="New ledger" size="sm" description="For what this bill is for, e.g. Courier Charges, Office Rent, Repairs & Maintenance."
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button loading={create.isPending} onClick={() => create.mutate({ name, group, openingBalance: 0 })}>Create ledger</Button></>}>
      <div className="flex flex-col gap-4">
        <TextField label="Ledger name" value={name} onChange={(e) => setName(e.target.value)} error={fe.name} maxLength={100} autoFocus />
        <SelectField label="Under (group)" value={group} onChange={(e) => setGroup(e.target.value)}>
          {PURCHASE_LINE_GROUPS.map((g) => <option key={g} value={g}>{accountGroup(g)?.name ?? g}</option>)}
        </SelectField>
        {create.error && !Object.keys(fe).length && <Alert>{errorMessage(create.error)}</Alert>}
      </div>
    </Dialog>
  );
}
