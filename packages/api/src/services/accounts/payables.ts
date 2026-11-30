/**
 * Payables: supplier bills (Tally purchase vouchers) and payments to suppliers (Tally payment vouchers).
 * Validate, number, save, keep amountPaid in step through bill-wise allocations, and post. Goods come
 * into stock through the GRN, not the bill; a bill made from a GRN points at it (one bill per GRN).
 * Opening bills brought over from Tally (isOpening) have no lines and no voucher: they only carry
 * what is still pending, so payments can be applied to them and ageing is right from day one.
 */
import { TRPCError } from '@trpc/server';
import { addDays, canBookOnPurchaseLine, computeGst, formatINR, round2, tallyDate } from '@kush/core';
import type { Db, PaymentMode, Tx } from '@kush/db';
import { logActivity } from '../activity';
import { dayToDate, isoDay, num } from '../num';
import { nextDocNumber } from '../numbering';
import { requireCompanyState } from '../sales/common';
import { loadVariant } from '../stock';
import { defaultMoneyLedgerId, requireCashBankLedger } from './ledgers';
import { assertOpenPeriod } from './lock';
import { deleteVoucherFor, postPurchaseBill, postSupplierPayment } from './posting';

const bad = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });
const inr = (n: number) => `₹${formatINR(n)}`;

export interface PurchaseBillLineInput {
  /** A stock item (posts to Purchase GST r%)… */
  variantId?: string | null;
  /** …or any other ledger: courier, rent, repairs, equipment bought. */
  ledgerId?: string | null;
  description?: string | null;
  hsnCode?: string | null;
  qty?: number | null;
  unit?: string | null;
  rate: number;
  discPct?: number;
  gstRate?: number | null;
}

export interface PurchaseBillInput {
  supplierId: string;
  billNo: string;
  billDate: string;
  dueDate?: string | null;
  grnId?: string | null;
  note?: string | null;
  /** The total printed on the supplier's bill; up to ₹1 difference from items + GST goes to round off. */
  billTotal?: number | null;
  lines: PurchaseBillLineInput[];
}

/**
 * What a bill for a GRN should say: the GRN's items (same item at the same rate merged) with the product's
 * HSN and GST rate, the supplier's invoice no. / date from the GRN, the due date from the supplier's
 * terms, and CGST + SGST or IGST by the supplier's state. `billed` names the bill if it already has one.
 */
export async function grnBillDraft(db: Db, grnId: string) {
  const settings = await requireCompanyState(db);
  const grn = await db.grn.findUnique({
    where: { id: grnId },
    include: {
      supplier: true, po: { select: { id: true, number: true } },
      lines: { orderBy: { id: 'asc' }, include: { variant: { include: { product: true } }, poLine: { select: { rate: true, discPct: true } } } },
      purchaseBills: { where: { status: 'ISSUED' }, select: { id: true, number: true, billNo: true } },
    },
  });
  if (!grn) throw new TRPCError({ code: 'NOT_FOUND', message: 'Goods receipt not found' });
  if (grn.isOpening || !grn.supplier) throw bad(`${grn.number} is opening stock: there is no supplier bill for it`);
  const s = grn.supplier;
  type Draft = { variantId: string; description: string; hsnCode: string; qty: number; unit: string; rate: number; discPct: number; gstRate: number };
  const merged = new Map<string, Draft>();
  for (const l of grn.lines) {
    const rate = num(l.rate);
    // Received at the PO's rate: the PO's discount applies too.
    const discPct = l.poLine && num(l.poLine.rate) === rate ? num(l.poLine.discPct) : 0;
    const key = `${l.variantId}|${rate}|${discPct}`;
    const hit = merged.get(key);
    if (hit) { hit.qty += l.qty; continue; }
    const p = l.variant.product;
    merged.set(key, { variantId: l.variantId, description: l.variant.label ? `${p.name} (${l.variant.label})` : p.name, hsnCode: p.hsnCode, qty: l.qty, unit: p.unit, rate, discPct, gstRate: num(p.gstRate) });
  }
  const lines = [...merged.values()];
  const gst = computeGst(s.stateCode, settings.stateCode, lines.map((l) => ({ ...l, hsn: l.hsnCode })));
  const inter = gst.taxType === 'INTER_STATE';
  const billDate = isoDay(grn.supplierInvoiceDate) ?? isoDay(grn.date)!;
  return {
    grn: { id: grn.id, number: grn.number, date: isoDay(grn.date)!, po: grn.po },
    supplier: { id: s.id, code: s.code, name: s.name, gstin: s.gstin, stateCode: s.stateCode, paymentTermsDays: s.paymentTermsDays, isActive: s.isActive },
    billed: grn.purchaseBills[0] ?? null,
    billNo: grn.supplierInvoiceNo ?? '',
    billDate,
    dueDate: addDays(billDate, s.paymentTermsDays),
    taxType: gst.taxType,
    lines: gst.lines.map(({ hsn: _h, ...l }) => ({
      ...l,
      cgst: inter ? 0 : round2((l.amount * l.gstRate) / 200), sgst: inter ? 0 : round2((l.amount * l.gstRate) / 200), igst: inter ? round2((l.amount * l.gstRate) / 100) : 0,
    })),
    totals: { taxable: gst.taxable, cgst: gst.cgst, sgst: gst.sgst, igst: gst.igst, tax: gst.totalTax, roundOff: gst.roundOff, total: gst.total },
  };
}

export async function createPurchaseBill(tx: Tx, input: PurchaseBillInput, actor: { id: string }, ip?: string | null) {
  await assertOpenPeriod(tx, input.billDate, 'This bill');
  const settings = await requireCompanyState(tx);
  const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
  if (!supplier || !supplier.isActive) throw bad('Choose an active supplier');
  const billNo = input.billNo.trim();
  if (!billNo) throw bad("Enter the supplier's bill number");
  const dueDate = input.dueDate ?? addDays(input.billDate, supplier.paymentTermsDays);
  if (dueDate < input.billDate) throw bad('The due date can’t be before the bill date');

  const dup = await tx.purchaseBill.findUnique({ where: { supplierId_billNo: { supplierId: supplier.id, billNo } }, select: { id: true, number: true, status: true } });
  let freed: string | null = null;
  if (dup?.status === 'CANCELLED') {
    // Re-entering a bill that was cancelled (to correct it): the cancelled one gives up the bill number.
    await tx.purchaseBill.update({ where: { id: dup.id }, data: { billNo: `${billNo} [cancelled ${dup.number}]` } });
    freed = dup.number;
  } else if (dup) {
    throw new TRPCError({ code: 'CONFLICT', message: `Bill ${billNo} from ${supplier.name} is already entered (${dup.number})` });
  }

  if (input.grnId) {
    // One bill per GRN: hold the GRN while we check, so two people can't bill it at the same moment.
    await tx.$queryRaw`SELECT "id" FROM "Grn" WHERE "id" = ${input.grnId} FOR UPDATE`;
    const grn = await tx.grn.findUnique({ where: { id: input.grnId }, select: { supplierId: true, number: true, isOpening: true, purchaseBills: { where: { status: 'ISSUED' }, select: { number: true } } } });
    if (!grn) throw bad('Goods receipt not found');
    if (grn.isOpening) throw bad(`${grn.number} is opening stock: there is no supplier bill for it`);
    if (grn.supplierId !== supplier.id) throw bad(`${grn.number} is not from ${supplier.name}`);
    if (grn.purchaseBills.length) throw new TRPCError({ code: 'CONFLICT', message: `${grn.number} is already billed on ${grn.purchaseBills[0]!.number}` });
  }
  if (!input.lines.length) throw bad('Add at least one line');

  const built = [];
  for (const [i, l] of input.lines.entries()) {
    const n = `Line ${i + 1}`;
    if (!!l.variantId === !!l.ledgerId) throw bad(`${n}: choose an item or a ledger`);
    const discPct = Math.min(100, Math.max(0, l.discPct ?? 0));
    if (l.rate < 0) throw bad(`${n}: the rate can't be negative`);
    if (l.variantId) {
      const v = await loadVariant(tx, l.variantId);
      if (!l.qty || l.qty <= 0 || !Number.isInteger(l.qty)) throw bad(`${n}: enter a whole quantity`);
      built.push({
        variantId: v.id, ledgerId: null, description: l.description || (v.label ? `${v.product.name} (${v.label})` : v.product.name), hsnCode: l.hsnCode || v.product.hsnCode,
        qty: l.qty, unit: l.unit || v.product.unit, rate: round2(l.rate), discPct, gstRate: l.gstRate ?? num(v.product.gstRate),
      });
    } else {
      const led = await tx.ledger.findUnique({ where: { id: l.ledgerId! } });
      if (!led || !led.isActive) throw bad(`${n}: choose an active ledger`);
      // GST, cash/bank and party ledgers are filled in by the posting itself; sales or capital never go on a supplier's bill.
      if (!canBookOnPurchaseLine(led)) throw bad(`${n}: ${led.name} can't be used on a bill line (use a purchase, expense or fixed asset ledger)`);
      if (l.qty != null && l.qty <= 0) throw bad(`${n}: quantity must be more than 0`);
      built.push({ variantId: null, ledgerId: led.id, description: l.description || led.name, hsnCode: l.hsnCode || null, qty: l.qty ?? null, unit: l.unit || null, rate: round2(l.rate), discPct, gstRate: l.gstRate ?? 0 });
    }
  }

  const gst = computeGst(supplier.stateCode, settings.stateCode, built.map((b) => ({ qty: b.qty ?? 1, rate: b.rate, discPct: b.discPct, hsn: b.hsnCode ?? '', gstRate: b.gstRate })));
  if (gst.taxable <= 0) throw bad('The bill has no value: check the rates');
  const inter = gst.taxType === 'INTER_STATE';
  let total = gst.total;
  let roundOff = gst.roundOff;
  if (input.billTotal != null) {
    roundOff = round2(input.billTotal - gst.taxable - gst.totalTax);
    if (Math.abs(roundOff) > 1) throw bad(`The bill total ${inr(input.billTotal)} differs from items + GST (${inr(round2(gst.taxable + gst.totalTax))}) by ${inr(roundOff)}; check the rates and GST`);
    total = round2(input.billTotal);
  }
  const number = await nextDocNumber(tx, 'PURCHASE_BILL', input.billDate);
  const bill = await tx.purchaseBill.create({
    data: {
      number, supplierId: supplier.id, billNo, billDate: dayToDate(input.billDate)!, dueDate: dayToDate(dueDate)!, grnId: input.grnId ?? null,
      taxType: gst.taxType, taxableTotal: gst.taxable, cgstTotal: gst.cgst, sgstTotal: gst.sgst, igstTotal: gst.igst, roundOff, grandTotal: total,
      note: input.note ?? null, createdById: actor.id,
      lines: { create: built.map((b, i) => {
        const amount = gst.lines[i]!.amount;
        return {
          sl: i + 1, variantId: b.variantId, ledgerId: b.ledgerId, description: b.description, hsnCode: b.hsnCode, qty: b.qty, unit: b.unit,
          rate: b.rate, discPct: b.discPct, amount, gstRate: b.gstRate,
          cgstAmount: inter ? 0 : round2((amount * b.gstRate) / 200), sgstAmount: inter ? 0 : round2((amount * b.gstRate) / 200), igstAmount: inter ? round2((amount * b.gstRate) / 100) : 0,
        };
      }) },
    },
  });
  await postPurchaseBill(tx, bill.id);
  await logActivity(tx, {
    actorId: actor.id, action: 'purchase_bill.create', entityType: 'PurchaseBill', entityId: bill.id, ip,
    summary: `Purchase bill ${number}: ${supplier.name} bill ${billNo} dt ${tallyDate(input.billDate)}, ${inr(total)}${freed ? ` (re-entered; replaces cancelled ${freed})` : ''}`,
  });
  return { id: bill.id, number, total, roundOff };
}

/** Owner only. Bills are never deleted: cancel with a reason (its Purchase voucher is marked cancelled). */
export async function cancelPurchaseBill(tx: Tx, id: string, reason: string, actor: { id: string }, ip?: string | null) {
  const b = await tx.purchaseBill.findUnique({ where: { id }, include: { allocations: true, supplier: { select: { name: true } } } });
  if (!b) throw new TRPCError({ code: 'NOT_FOUND' });
  if (b.status === 'CANCELLED') throw bad('Already cancelled');
  if (b.isOpening) throw bad('This is an opening bill brought over from Tally; correct it in the opening balances instead');
  await assertOpenPeriod(tx, b.billDate, 'This bill');
  if (b.allocations.length) throw bad('Payments are applied to this bill; delete those payments first');
  await tx.purchaseBill.update({ where: { id }, data: { status: 'CANCELLED', cancelReason: reason, cancelledAt: new Date() } });
  await postPurchaseBill(tx, id);
  await logActivity(tx, { actorId: actor.id, action: 'purchase_bill.cancel', entityType: 'PurchaseBill', entityId: id, ip, summary: `Cancelled ${b.number} (${b.supplier.name} bill ${b.billNo}, ${inr(num(b.grandTotal))}): ${reason}` });
  return { ok: true };
}

/** What is still to pay on a bill. */
export const billDue = (b: { grandTotal: unknown; amountPaid: unknown }) => round2(num(b.grandTotal as never) - num(b.amountPaid as never));

export interface SupplierPaymentInput {
  supplierId: string;
  date: string;
  amount: number;
  mode: PaymentMode;
  /** Cash / bank ledger paid from; default Cash for cash, else the default bank. */
  ledgerId?: string | null;
  reference?: string | null;
  note?: string | null;
  allocations?: { billId: string; amount: number }[];
  autoAllocate?: boolean;
}

/** Hold the supplier's open bills until the transaction ends, so two payments can't both settle the same rupee. */
const lockOpenBills = (tx: Tx, supplierId: string) =>
  tx.$queryRaw`SELECT "id" FROM "PurchaseBill" WHERE "supplierId" = ${supplierId} AND "status" = 'ISSUED' FOR UPDATE`;

/** Tally's bill-wise "oldest first": the bill falling due first gets paid first (opening bills included). */
async function oldestFirst(tx: Tx, supplierId: string, amount: number) {
  const open = await tx.purchaseBill.findMany({
    where: { supplierId, status: 'ISSUED', amountPaid: { lt: tx.purchaseBill.fields.grandTotal } },
    orderBy: [{ dueDate: 'asc' }, { billDate: 'asc' }, { createdAt: 'asc' }],
  });
  const out: { billId: string; amount: number }[] = [];
  let left = round2(amount);
  for (const b of open) {
    if (left <= 0) break;
    const due = billDue(b);
    if (due <= 0) continue;
    const take = round2(Math.min(due, left));
    out.push({ billId: b.id, amount: take });
    left = round2(left - take);
  }
  return out;
}

/** The same bill twice in one go counts once (amounts added); nothing zero or negative. */
function mergeAllocations(list: { billId: string; amount: number }[]) {
  const m = new Map<string, number>();
  for (const a of list) if (a.amount > 0) m.set(a.billId, round2((m.get(a.billId) ?? 0) + a.amount));
  return [...m.entries()].map(([billId, amount]) => ({ billId, amount }));
}

/** Apply part of a payment to bills (the bills are already locked); an existing allocation to the same bill grows. */
async function applyToBills(tx: Tx, paymentId: string, supplierId: string, allocations: { billId: string; amount: number }[]) {
  for (const a of allocations) {
    const b = await tx.purchaseBill.findUnique({ where: { id: a.billId } });
    if (!b || b.supplierId !== supplierId) throw bad('That bill belongs to another supplier');
    if (b.status === 'CANCELLED') throw bad(`${b.number} is cancelled`);
    const due = billDue(b);
    if (a.amount > due + 0.001) throw bad(due <= 0 ? `Bill ${b.billNo} is already paid` : `Only ${inr(due)} is due on bill ${b.billNo}`);
    await tx.supplierPaymentAllocation.upsert({
      where: { paymentId_billId: { paymentId, billId: b.id } },
      create: { paymentId, billId: b.id, amount: a.amount },
      update: { amount: { increment: a.amount } },
    });
    await tx.purchaseBill.update({ where: { id: b.id }, data: { amountPaid: { increment: a.amount } } });
  }
}

/** Money paid to a supplier: applied to bills (chosen, or oldest due first); the rest stays on account (advance). */
export async function createSupplierPayment(tx: Tx, input: SupplierPaymentInput, actor: { id: string }, ip?: string | null) {
  await assertOpenPeriod(tx, input.date, 'This payment');
  const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
  if (!supplier) throw new TRPCError({ code: 'NOT_FOUND', message: 'Supplier not found' });
  if (!(input.amount > 0)) throw bad('Enter the amount paid');
  const ledgerId = input.ledgerId ? (await requireCashBankLedger(tx, input.ledgerId)).id : await defaultMoneyLedgerId(tx, input.mode);
  await lockOpenBills(tx, supplier.id);
  const allocations = input.autoAllocate ? await oldestFirst(tx, supplier.id, input.amount) : mergeAllocations(input.allocations ?? []);
  const allocated = round2(allocations.reduce((t, a) => t + a.amount, 0));
  if (allocated > input.amount + 0.001) throw bad(`Applied ${inr(allocated)} is more than the ${inr(input.amount)} paid`);
  const number = await nextDocNumber(tx, 'PAYMENT_VOUCHER', input.date);
  const p = await tx.supplierPayment.create({
    data: { number, supplierId: supplier.id, date: dayToDate(input.date)!, amount: input.amount, mode: input.mode, ledgerId, reference: input.reference ?? null, note: input.note ?? null, createdById: actor.id },
  });
  await applyToBills(tx, p.id, supplier.id, allocations);
  await postSupplierPayment(tx, p.id);
  const onAccount = round2(input.amount - allocated);
  await logActivity(tx, { actorId: actor.id, action: 'supplier_payment.create', entityType: 'SupplierPayment', entityId: p.id, ip, summary: `${number}: ${inr(input.amount)} to ${supplier.name} by ${input.mode}${onAccount > 0 ? ` (${inr(onAccount)} on account)` : ''}` });
  return { id: p.id, number, allocated, onAccount, bills: allocations.length };
}

/**
 * Apply money left on account (an advance) to bills, oldest first or as chosen. The payment voucher
 * keeps its amount and ledgers; only its bill references change, so this works in a locked period too.
 */
export async function allocateSupplierPayment(tx: Tx, input: { paymentId: string; autoAllocate?: boolean; allocations?: { billId: string; amount: number }[] }, actor: { id: string }, ip?: string | null) {
  const p = await tx.supplierPayment.findUnique({ where: { id: input.paymentId }, include: { allocations: true, supplier: { select: { name: true } } } });
  if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: 'Payment not found' });
  await lockOpenBills(tx, p.supplierId);
  const left = round2(num(p.amount) - p.allocations.reduce((t, a) => t + num(a.amount), 0));
  if (left <= 0) throw bad(`Nothing of ${p.number} is left on account`);
  const allocations = input.autoAllocate ? await oldestFirst(tx, p.supplierId, left) : mergeAllocations(input.allocations ?? []);
  const applying = round2(allocations.reduce((t, a) => t + a.amount, 0));
  if (!allocations.length) throw bad(input.autoAllocate ? `${p.supplier.name} has no unpaid bills` : 'Choose a bill and the amount to apply');
  if (applying > left + 0.001) throw bad(`Only ${inr(left)} of ${p.number} is left on account`);
  await applyToBills(tx, p.id, p.supplierId, allocations);
  await postSupplierPayment(tx, p.id);
  await logActivity(tx, { actorId: actor.id, action: 'supplier_payment.allocate', entityType: 'SupplierPayment', entityId: p.id, ip, summary: `${p.number}: ${inr(applying)} on account applied to ${allocations.length} bill(s) of ${p.supplier.name}` });
  return { applied: applying, onAccount: round2(left - applying) };
}

/** Owner only: take back a payment entered by mistake. Its bills are due again and its voucher goes. */
export async function deleteSupplierPayment(tx: Tx, id: string, reason: string, actor: { id: string }, ip?: string | null) {
  const p = await tx.supplierPayment.findUnique({
    where: { id },
    include: { supplier: { select: { name: true } }, ledger: { select: { name: true } }, allocations: { include: { bill: { select: { number: true, billNo: true } } } } },
  });
  if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: 'Payment not found' });
  await assertOpenPeriod(tx, p.date, 'This payment');
  await lockOpenBills(tx, p.supplierId);
  for (const a of p.allocations) await tx.purchaseBill.update({ where: { id: a.billId }, data: { amountPaid: { decrement: a.amount } } });
  await deleteVoucherFor(tx, 'SupplierPayment', p.id);
  await tx.supplierPayment.delete({ where: { id } }); // allocations go with it
  await logActivity(tx, {
    actorId: actor.id, action: 'supplier_payment.delete', entityType: 'SupplierPayment', entityId: id, ip,
    summary: `Deleted payment ${p.number} dt ${tallyDate(isoDay(p.date))}: ${inr(num(p.amount))} to ${p.supplier.name} from ${p.ledger.name}. Reason: ${reason}`,
    before: {
      number: p.number, date: isoDay(p.date), supplierId: p.supplierId, amount: num(p.amount), mode: p.mode, ledgerId: p.ledgerId, reference: p.reference, note: p.note,
      bills: p.allocations.map((a) => ({ billId: a.billId, number: a.bill.number, billNo: a.bill.billNo, amount: num(a.amount) })),
    },
  });
  return { ok: true, billsReopened: p.allocations.length };
}

