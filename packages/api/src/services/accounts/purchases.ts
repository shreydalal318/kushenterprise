/**
 * Purchases and payables, read side: bill and payment lists and details, GRNs not billed yet,
 * what we owe each supplier (outstanding, overdue, ageing, Tally's Pending Bills) and the purchase
 * register. Opening bills from Tally count in payables and ageing, never in the purchase register.
 */
import { TRPCError } from '@trpc/server';
import {
  ageingBucket, AGEING_BUCKETS, daysUntil, istDateString, paymentStatus, round2, stateByCode, taxTypeFor, VOUCHER_TYPE_LABEL, type AgeingBucket, type PaymentStatus,
} from '@kush/core';
import { Prisma, type Db } from '@kush/db';
import { dayToDate, isoDay, num } from '../num';
import { getSettings } from '../settings';
import { billDue } from './payables';
import { ledgerBalances } from './reports';

export type BillPayFilter = 'DUE' | 'UNPAID' | 'PART' | 'PAID' | 'OVERDUE';

const range = (from?: string | null, to?: string | null) => (from || to ? { gte: dayToDate(from ?? null) ?? undefined, lte: dayToDate(to ?? null) ?? undefined } : undefined);
const emptyAgeing = () => Object.fromEntries(AGEING_BUCKETS.map((b) => [b, 0])) as Record<AgeingBucket, number>;
/** Whole days past the due date (0 when not yet due). */
const lateBy = (dueDate: string, today: string) => Math.max(0, -daysUntil(dueDate, today));

type BillRow = { grandTotal: Prisma.Decimal; amountPaid: Prisma.Decimal; dueDate: Date; status: string };
function payState(b: BillRow, today: string): { due: number; status: PaymentStatus; overdueDays: number } {
  const cancelled = b.status === 'CANCELLED';
  const dueDate = isoDay(b.dueDate)!;
  const due = cancelled ? 0 : billDue(b);
  return {
    due,
    status: paymentStatus({ total: num(b.grandTotal), settled: num(b.amountPaid), dueDate, cancelled }, today),
    overdueDays: due > 0 ? lateBy(dueDate, today) : 0,
  };
}

/** Where-clause for a payment-state filter. Unpaid / part / overdue imply the bill is live. */
function payWhere(db: Db, f: BillPayFilter | undefined, today: string): Prisma.PurchaseBillWhereInput {
  const total = db.purchaseBill.fields.grandTotal;
  switch (f) {
    case 'DUE': return { status: 'ISSUED', amountPaid: { lt: total } };
    case 'UNPAID': return { status: 'ISSUED', amountPaid: 0, grandTotal: { gt: 0 } };
    case 'PART': return { status: 'ISSUED', amountPaid: { gt: 0, lt: total } };
    case 'PAID': return { status: 'ISSUED', amountPaid: { gte: total } };
    case 'OVERDUE': return { status: 'ISSUED', amountPaid: { lt: total }, dueDate: { lt: dayToDate(today)! } };
    default: return {};
  }
}

export interface BillListInput {
  supplierId?: string;
  status?: 'ISSUED' | 'CANCELLED' | 'UNPAID';
  payment?: BillPayFilter;
  from?: string;
  to?: string;
  q?: string;
  /** true: only opening bills from Tally; false: none of them. */
  opening?: boolean;
  limit?: number;
}

export async function listPurchaseBills(db: Db, input: BillListInput = {}) {
  const today = istDateString();
  const rows = await db.purchaseBill.findMany({
    where: {
      ...(input.supplierId ? { supplierId: input.supplierId } : {}), billDate: range(input.from, input.to),
      ...(input.status === 'UNPAID' ? payWhere(db, 'DUE', today) : input.status ? { status: input.status } : {}),
      ...(input.payment ? payWhere(db, input.payment, today) : {}),
      ...(input.opening != null ? { isOpening: input.opening } : {}),
      ...(input.q ? { OR: [{ number: { contains: input.q, mode: 'insensitive' } }, { billNo: { contains: input.q, mode: 'insensitive' } }, { supplier: { name: { contains: input.q, mode: 'insensitive' } } }, { grn: { number: { contains: input.q, mode: 'insensitive' } } }] } : {}),
    },
    orderBy: input.payment && input.payment !== 'PAID' ? [{ dueDate: 'asc' }, { billDate: 'asc' }] : [{ billDate: 'desc' }, { createdAt: 'desc' }],
    take: input.limit ?? 200,
    include: { supplier: { select: { id: true, name: true } }, grn: { select: { id: true, number: true } } },
  });
  return rows.map((b) => {
    const s = payState(b, today);
    return {
      id: b.id, number: b.number, billNo: b.billNo, billDate: isoDay(b.billDate)!, dueDate: isoDay(b.dueDate)!, supplier: b.supplier, grn: b.grn,
      status: b.status, isOpening: b.isOpening, taxable: num(b.taxableTotal), tax: round2(num(b.cgstTotal) + num(b.sgstTotal) + num(b.igstTotal)),
      total: num(b.grandTotal), paid: num(b.amountPaid), due: s.due, payStatus: s.status, overdueDays: s.overdueDays,
    };
  });
}

/** One bill: lines, tax by rate, totals, payments applied, its Purchase voucher (entries when the user may see the books). */
export async function purchaseBillDetail(db: Db, id: string, opts: { withVoucher: boolean }) {
  const today = istDateString();
  const b = await db.purchaseBill.findUnique({
    where: { id },
    include: {
      supplier: { select: { id: true, code: true, name: true, gstin: true, stateCode: true, paymentTermsDays: true } }, grn: { select: { id: true, number: true, date: true } },
      lines: { orderBy: { sl: 'asc' }, include: { ledger: { select: { id: true, name: true } } } },
      allocations: { include: { payment: { select: { id: true, number: true, date: true, mode: true, reference: true, ledger: { select: { name: true } } } } }, orderBy: { payment: { date: 'asc' } } },
    },
  });
  if (!b) throw new TRPCError({ code: 'NOT_FOUND', message: 'Bill not found' });
  const s = payState(b, today);
  const v = await db.voucher.findUnique({
    where: { sourceType_sourceId: { sourceType: 'PurchaseBill', sourceId: b.id } },
    include: opts.withVoucher ? { entries: { orderBy: { sl: 'asc' }, include: { ledger: { select: { id: true, name: true } } } } } : undefined,
  });
  const byRate = new Map<number, { rate: number; taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of b.lines) {
    const r = num(l.gstRate);
    const g = byRate.get(r) ?? { rate: r, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    g.taxable = round2(g.taxable + num(l.amount)); g.cgst = round2(g.cgst + num(l.cgstAmount)); g.sgst = round2(g.sgst + num(l.sgstAmount)); g.igst = round2(g.igst + num(l.igstAmount));
    byRate.set(r, g);
  }
  const by = await db.user.findUnique({ where: { id: b.createdById }, select: { name: true } });
  const entries = (v as { entries?: { ledger: { id: string; name: string }; amount: Prisma.Decimal; billRef: string | null }[] } | null)?.entries;
  return {
    id: b.id, number: b.number, billNo: b.billNo, billDate: isoDay(b.billDate)!, dueDate: isoDay(b.dueDate)!, isOpening: b.isOpening,
    supplier: { ...b.supplier, stateName: stateByCode(b.supplier.stateCode)?.name ?? b.supplier.stateCode },
    grn: b.grn ? { id: b.grn.id, number: b.grn.number, date: isoDay(b.grn.date)! } : null, taxType: b.taxType, status: b.status,
    taxableTotal: num(b.taxableTotal), cgstTotal: num(b.cgstTotal), sgstTotal: num(b.sgstTotal), igstTotal: num(b.igstTotal), roundOff: num(b.roundOff), grandTotal: num(b.grandTotal),
    amountPaid: num(b.amountPaid), due: s.due, payStatus: s.status, overdueDays: s.overdueDays,
    note: b.note, cancelReason: b.cancelReason, cancelledAt: b.cancelledAt, createdBy: by?.name ?? null, createdAt: b.createdAt,
    voucherId: v?.id ?? null,
    voucher: v ? {
      id: v.id, type: v.type, vchType: VOUCHER_TYPE_LABEL[v.type], number: v.number, date: isoDay(v.date)!, narration: v.narration, cancelled: v.cancelled,
      entries: entries?.map((e) => ({ ledgerId: e.ledger.id, ledger: e.ledger.name, debit: Math.max(0, num(e.amount)), credit: Math.max(0, -num(e.amount)), billRef: e.billRef })) ?? null,
    } : null,
    taxByRate: [...byRate.values()].sort((x, y) => x.rate - y.rate),
    lines: b.lines.map((l) => ({
      id: l.id, sl: l.sl, variantId: l.variantId, ledger: l.ledger, description: l.description, hsnCode: l.hsnCode, qty: l.qty == null ? null : num(l.qty), unit: l.unit,
      rate: num(l.rate), discPct: num(l.discPct), amount: num(l.amount), gstRate: num(l.gstRate), cgstAmount: num(l.cgstAmount), sgstAmount: num(l.sgstAmount), igstAmount: num(l.igstAmount),
    })),
    payments: b.allocations.map((a) => ({ id: a.payment.id, number: a.payment.number, date: isoDay(a.payment.date)!, mode: a.payment.mode, reference: a.payment.reference, paidFrom: a.payment.ledger.name, amount: num(a.amount) })),
  };
}

/** The first day of the books: GRNs before it were billed in Tally, so they never show as "not billed". */
async function booksFromDay(db: Db) {
  return isoDay((await getSettings(db)).booksFrom);
}

/** GRNs (goods received from a supplier) with no live bill yet, oldest first. */
export async function unbilledGrns(db: Db, input: { supplierId?: string; q?: string; limit?: number } = {}) {
  const from = await booksFromDay(db);
  const today = istDateString();
  const rows = await db.grn.findMany({
    where: {
      isOpening: false, supplierId: input.supplierId ? input.supplierId : { not: null }, purchaseBills: { none: { status: 'ISSUED' } },
      ...(from ? { date: { gte: dayToDate(from)! } } : {}),
      ...(input.q ? { OR: [{ number: { contains: input.q, mode: 'insensitive' } }, { supplierInvoiceNo: { contains: input.q, mode: 'insensitive' } }, { supplier: { name: { contains: input.q, mode: 'insensitive' } } }] } : {}),
    },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    take: input.limit ?? 200,
    include: { supplier: { select: { id: true, name: true } }, po: { select: { id: true, number: true } }, lines: { select: { qty: true, rate: true } } },
  });
  return rows.map((g) => ({
    id: g.id, number: g.number, date: isoDay(g.date)!, supplier: g.supplier!, po: g.po, supplierInvoiceNo: g.supplierInvoiceNo, supplierInvoiceDate: isoDay(g.supplierInvoiceDate),
    lines: g.lines.length, units: g.lines.reduce((t, l) => t + l.qty, 0), value: round2(g.lines.reduce((t, l) => t + l.qty * num(l.rate), 0)),
    daysWaiting: Math.max(0, -daysUntil(isoDay(g.date)!, today)),
  }));
}

export interface PaymentListInput { supplierId?: string; from?: string; to?: string; q?: string; onAccount?: boolean; limit?: number }

export async function listSupplierPayments(db: Db, input: PaymentListInput = {}) {
  const rows = await db.supplierPayment.findMany({
    where: {
      ...(input.supplierId ? { supplierId: input.supplierId } : {}), date: range(input.from, input.to),
      ...(input.q ? { OR: [{ number: { contains: input.q, mode: 'insensitive' } }, { reference: { contains: input.q, mode: 'insensitive' } }, { supplier: { name: { contains: input.q, mode: 'insensitive' } } }, { allocations: { some: { bill: { billNo: { contains: input.q, mode: 'insensitive' } } } } }] } : {}),
    },
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: input.limit ?? 200,
    include: { supplier: { select: { id: true, name: true } }, ledger: { select: { id: true, name: true } }, allocations: { include: { bill: { select: { id: true, number: true, billNo: true } } } } },
  });
  const out = rows.map((p) => {
    const allocated = round2(p.allocations.reduce((t, a) => t + num(a.amount), 0));
    return {
      id: p.id, number: p.number, date: isoDay(p.date)!, supplier: p.supplier, amount: num(p.amount), mode: p.mode, paidFrom: p.ledger, reference: p.reference, note: p.note,
      allocated, onAccount: round2(num(p.amount) - allocated), bills: p.allocations.map((a) => ({ ...a.bill, amount: num(a.amount) })),
    };
  });
  return input.onAccount ? out.filter((p) => p.onAccount > 0) : out;
}

export async function supplierPaymentDetail(db: Db, id: string) {
  const today = istDateString();
  const p = await db.supplierPayment.findUnique({
    where: { id },
    include: {
      supplier: { select: { id: true, code: true, name: true } }, ledger: { select: { id: true, name: true, group: true } },
      allocations: { include: { bill: true }, orderBy: { bill: { billDate: 'asc' } } },
    },
  });
  if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: 'Payment not found' });
  const [v, by] = await Promise.all([
    db.voucher.findUnique({ where: { sourceType_sourceId: { sourceType: 'SupplierPayment', sourceId: p.id } }, select: { id: true, number: true, narration: true } }),
    db.user.findUnique({ where: { id: p.createdById }, select: { name: true } }),
  ]);
  const allocated = round2(p.allocations.reduce((t, a) => t + num(a.amount), 0));
  return {
    id: p.id, number: p.number, date: isoDay(p.date)!, supplier: p.supplier, amount: num(p.amount), mode: p.mode, paidFrom: p.ledger, reference: p.reference, note: p.note,
    allocated, onAccount: round2(num(p.amount) - allocated), createdBy: by?.name ?? null, createdAt: p.createdAt, voucher: v,
    bills: p.allocations.map((a) => {
      const s = payState(a.bill, today);
      return { billId: a.billId, number: a.bill.number, billNo: a.bill.billNo, billDate: isoDay(a.bill.billDate)!, isOpening: a.bill.isOpening, total: num(a.bill.grandTotal), applied: num(a.amount), dueNow: s.due, payStatus: s.status };
    }),
  };
}

/** Unapplied money (advances / on account) per supplier, or per payment of one supplier. */
async function unappliedPayments(db: Db, supplierId?: string) {
  const rows = await db.$queryRaw<{ id: string; supplierId: string; number: string; date: Date; amount: Prisma.Decimal; applied: Prisma.Decimal | null }[]>`
    SELECT p."id", p."supplierId", p."number", p."date", p."amount", a."applied"
    FROM "SupplierPayment" p
    LEFT JOIN (SELECT "paymentId", SUM("amount") AS "applied" FROM "SupplierPaymentAllocation" GROUP BY "paymentId") a ON a."paymentId" = p."id"
    WHERE p."amount" > COALESCE(a."applied", 0) ${supplierId ? Prisma.sql`AND p."supplierId" = ${supplierId}` : Prisma.empty}
    ORDER BY p."date", p."createdAt"`;
  return rows.map((r) => ({ id: r.id, supplierId: r.supplierId, number: r.number, date: isoDay(r.date)!, amount: num(r.amount), left: round2(num(r.amount) - num(r.applied)) }));
}

type OpenBill = { id: string; number: string; billNo: string; supplierId: string; billDate: Date; dueDate: Date; grandTotal: Prisma.Decimal; amountPaid: Prisma.Decimal; status: string; isOpening: boolean; grn: { id: string; number: string } | null };

/** Pending bills of one supplier (or all): Tally's Date, Ref. No., Opening Amount, Pending Amount, Due on, Overdue by days. */
function pendingRows(bills: OpenBill[], today: string) {
  return bills
    .map((b) => {
      const s = payState(b, today);
      return {
        id: b.id, number: b.number, billNo: b.billNo, supplierId: b.supplierId, billDate: isoDay(b.billDate)!, dueDate: isoDay(b.dueDate)!, isOpening: b.isOpening, grn: b.grn,
        opening: num(b.grandTotal), paid: num(b.amountPaid), pending: s.due, overdueDays: s.overdueDays, payStatus: s.status, bucket: ageingBucket(isoDay(b.billDate)!, today),
      };
    })
    .filter((b) => b.pending > 0);
}
const openBillsWhere = (db: Db, supplierId?: string): Prisma.PurchaseBillWhereInput => ({ ...(supplierId ? { supplierId } : {}), status: 'ISSUED', amountPaid: { lt: db.purchaseBill.fields.grandTotal } });
const openBillSelect = { id: true, number: true, billNo: true, supplierId: true, billDate: true, dueDate: true, grandTotal: true, amountPaid: true, status: true, isOpening: true, grn: { select: { id: true, number: true } } } as const;

/** Supplier ledgers' closing balances, + = we owe them (Cr), − = they owe us (Dr, an advance). */
async function supplierBalances(db: Db) {
  const [ledgers, sums] = await Promise.all([
    db.ledger.findMany({ where: { supplierId: { not: null } }, select: { id: true, supplierId: true, openingBalance: true } }),
    ledgerBalances(db),
  ]);
  return new Map(ledgers.map((l) => [l.supplierId!, { ledgerId: l.id, owed: round2(-(num(l.openingBalance) + (sums.get(l.id) ?? 0))) }]));
}

/**
 * What we owe, supplier by supplier: the balance in the books (supplier ledger, Cr), pending bills
 * with overdue and ageing by bill date (opening bills from Tally included), and money on account.
 */
export async function payablesSummary(db: Db) {
  const today = istDateString();
  const [suppliers, balances, bills, unapplied] = await Promise.all([
    db.supplier.findMany({ select: { id: true, code: true, name: true, mobile: true, paymentTermsDays: true, isActive: true }, orderBy: { name: 'asc' } }),
    supplierBalances(db),
    db.purchaseBill.findMany({ where: openBillsWhere(db), select: openBillSelect }),
    unappliedPayments(db),
  ]);
  const pending = pendingRows(bills, today);
  const rows = suppliers.map((s) => {
    const mine = pending.filter((b) => b.supplierId === s.id);
    const ageing = emptyAgeing();
    for (const b of mine) ageing[b.bucket] = round2(ageing[b.bucket] + b.pending);
    const onAccount = round2(unapplied.filter((p) => p.supplierId === s.id).reduce((t, p) => t + p.left, 0));
    const overdueBills = mine.filter((b) => b.overdueDays > 0);
    return {
      supplierId: s.id, code: s.code, name: s.name, mobile: s.mobile, paymentTermsDays: s.paymentTermsDays, isActive: s.isActive, ledgerId: balances.get(s.id)?.ledgerId ?? null,
      outstanding: balances.get(s.id)?.owed ?? 0, pending: round2(mine.reduce((t, b) => t + b.pending, 0)), bills: mine.length,
      overdue: round2(overdueBills.reduce((t, b) => t + b.pending, 0)), overdueBills: overdueBills.length, oldestDue: mine.map((b) => b.dueDate).sort()[0] ?? null,
      maxOverdueDays: Math.max(0, ...overdueBills.map((b) => b.overdueDays)), ageing, onAccount,
    };
  }).filter((r) => r.outstanding !== 0 || r.pending > 0 || r.onAccount > 0)
    .sort((a, b) => b.overdue - a.overdue || b.outstanding - a.outstanding);
  const sum = (f: (r: (typeof rows)[number]) => number) => round2(rows.reduce((t, r) => t + f(r), 0));
  const ageing = emptyAgeing();
  for (const b of AGEING_BUCKETS) ageing[b] = sum((r) => r.ageing[b]);
  return { today, rows, totals: { outstanding: sum((r) => Math.max(0, r.outstanding)), advances: sum((r) => Math.max(0, -r.outstanding)), pending: sum((r) => r.pending), overdue: sum((r) => r.overdue), onAccount: sum((r) => r.onAccount), ageing } };
}

/** One supplier: balance in the books, Pending Bills (Tally layout), ageing, money on account, and the ledger id for the full ledger. */
export async function supplierPayables(db: Db, supplierId: string) {
  const today = istDateString();
  const s = await db.supplier.findUnique({ where: { id: supplierId }, select: { id: true, code: true, name: true, gstin: true, stateCode: true, mobile: true, email: true, paymentTermsDays: true, isActive: true } });
  if (!s) throw new TRPCError({ code: 'NOT_FOUND', message: 'Supplier not found' });
  const [ledger, bills, unapplied] = await Promise.all([
    db.ledger.findUnique({ where: { supplierId }, select: { id: true, name: true, openingBalance: true } }),
    db.purchaseBill.findMany({ where: openBillsWhere(db, supplierId), select: openBillSelect, orderBy: [{ billDate: 'asc' }, { createdAt: 'asc' }] }),
    unappliedPayments(db, supplierId),
  ]);
  const sum = ledger ? await db.voucherEntry.aggregate({ where: { ledgerId: ledger.id, voucher: { cancelled: false } }, _sum: { amount: true } }) : null;
  const pendingBills = pendingRows(bills, today);
  const ageing = emptyAgeing();
  for (const b of pendingBills) ageing[b.bucket] = round2(ageing[b.bucket] + b.pending);
  return {
    today, supplier: { ...s, stateName: stateByCode(s.stateCode)?.name ?? s.stateCode },
    ledger: ledger ? { id: ledger.id, name: ledger.name } : null,
    outstanding: ledger ? round2(-(num(ledger.openingBalance) + num(sum?._sum.amount))) : 0,
    pending: round2(pendingBills.reduce((t, b) => t + b.pending, 0)),
    overdue: round2(pendingBills.filter((b) => b.overdueDays > 0).reduce((t, b) => t + b.pending, 0)),
    ageing, pendingBills,
    onAccount: round2(unapplied.reduce((t, p) => t + p.left, 0)), unapplied,
  };
}

/** Suppliers to pick from on the bill and payment screens; balances only for those who may see the books. */
export async function payableSuppliers(db: Db, withBalance: boolean) {
  const [rows, settings] = await Promise.all([
    db.supplier.findMany({ where: { isActive: true }, select: { id: true, code: true, name: true, city: true, stateCode: true, gstin: true, paymentTermsDays: true }, orderBy: { name: 'asc' } }),
    getSettings(db),
  ]);
  // How GST applies to this supplier's bills: CGST + SGST from our own state, IGST from elsewhere.
  const suppliers = rows.map((s) => ({ ...s, taxType: taxTypeFor(s.stateCode, settings.stateCode) }));
  if (!withBalance) return suppliers.map((s) => ({ ...s, outstanding: null as number | null, pending: null as number | null, overdue: null as number | null }));
  const p = await payablesSummary(db);
  const m = new Map(p.rows.map((r) => [r.supplierId, r]));
  return suppliers.map((s) => ({ ...s, outstanding: m.get(s.id)?.outstanding ?? 0, pending: m.get(s.id)?.pending ?? 0, overdue: m.get(s.id)?.overdue ?? 0 }));
}

/**
 * Purchase register (Tally's Purchase Register / GSTR-2 input side): every bill entered in the period by
 * bill date, cancelled ones at nil, plus input tax by GST rate. Opening bills from Tally are left out.
 */
export async function purchaseRegister(db: Db, r: { from: string; to: string; supplierId?: string | null }) {
  const where: Prisma.PurchaseBillWhereInput = { isOpening: false, billDate: range(r.from, r.to), ...(r.supplierId ? { supplierId: r.supplierId } : {}) };
  const [bills, lines] = await Promise.all([
    db.purchaseBill.findMany({ where, orderBy: [{ billDate: 'asc' }, { number: 'asc' }], include: { supplier: { select: { name: true, gstin: true, stateCode: true } }, grn: { select: { number: true } } } }),
    db.purchaseBillLine.findMany({ where: { bill: { ...where, status: 'ISSUED' } }, select: { gstRate: true, amount: true, cgstAmount: true, sgstAmount: true, igstAmount: true, ledger: { select: { name: true } } } }),
  ]);
  const rows = bills.map((b) => {
    const cancelled = b.status === 'CANCELLED';
    const z = (d: Prisma.Decimal) => (cancelled ? 0 : num(d));
    return {
      date: isoDay(b.billDate)!, number: b.number, supplier: b.supplier.name, gstin: b.supplier.gstin ?? '', state: `${b.supplier.stateCode}-${stateByCode(b.supplier.stateCode)?.name ?? ''}`,
      billNo: b.billNo, grn: b.grn?.number ?? '', taxable: z(b.taxableTotal), cgst: z(b.cgstTotal), sgst: z(b.sgstTotal), igst: z(b.igstTotal), roundOff: z(b.roundOff), total: z(b.grandTotal),
      status: cancelled ? `Cancelled: ${b.cancelReason ?? ''}` : 'Entered',
    };
  });
  const sum = (k: 'taxable' | 'cgst' | 'sgst' | 'igst' | 'roundOff' | 'total') => round2(rows.reduce((t, x) => t + x[k], 0));
  const rates = new Map<string, { rate: number; kind: string; taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of lines) {
    const rate = num(l.gstRate);
    const kind = l.ledger ? l.ledger.name : 'Goods (stock items)';
    const key = `${kind}|${rate}`;
    const g = rates.get(key) ?? { rate, kind, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    g.taxable = round2(g.taxable + num(l.amount)); g.cgst = round2(g.cgst + num(l.cgstAmount)); g.sgst = round2(g.sgst + num(l.sgstAmount)); g.igst = round2(g.igst + num(l.igstAmount));
    rates.set(key, g);
  }
  const rateRows = [...rates.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.rate - b.rate);
  const rs = (k: 'taxable' | 'cgst' | 'sgst' | 'igst') => round2(rateRows.reduce((t, x) => t + x[k], 0));
  return {
    range: { from: r.from, to: r.to }, rows,
    totals: { taxable: sum('taxable'), cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'), roundOff: sum('roundOff'), total: sum('total') },
    byRate: rateRows, byRateTotals: { taxable: rs('taxable'), cgst: rs('cgst'), sgst: rs('sgst'), igst: rs('igst') },
  };
}
