import { addDays, isBalanced, istDateString, round2 } from '@kush/core';
import { prisma } from '@kush/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ledgerForSupplier, systemLedgerIds } from '../src/services/accounts/ledgers';
import { syncAccounts } from '../src/services/accounts/sync';
import { callerFor, makeUser, tag } from './helpers';

const today = istDateString();
let owner: Awaited<ReturnType<typeof makeUser>>;
let accountant: Awaited<ReturnType<typeof makeUser>>; // VIEW + MANAGE accounts
let clerk: Awaited<ReturnType<typeof makeUser>>; // MANAGE only
let viewer: Awaited<ReturnType<typeof makeUser>>; // VIEW only
let local: string; // supplier in the company's state (Gujarat) → CGST + SGST
let mumbai: string; // supplier in Maharashtra → IGST, 45 days' terms
let gel5: string;
let drape12: string;
let courier: { id: string; name: string };

const api = async (u = owner) => (await callerFor(u.id)).api;

/** Voucher of a document as { systemKey | 'PARTY' | ledger name: signed amount }. */
async function posted(sourceType: string, sourceId: string) {
  const v = await prisma.voucher.findUniqueOrThrow({ where: { sourceType_sourceId: { sourceType, sourceId } }, include: { entries: { include: { ledger: true } } } });
  const m: Record<string, number> = {};
  for (const e of v.entries) {
    const k = e.ledger.systemKey ?? (e.ledger.customerId || e.ledger.supplierId ? 'PARTY' : e.ledger.name);
    m[k] = round2((m[k] ?? 0) + Number(e.amount));
  }
  expect(isBalanced(v.entries.map((e) => ({ amount: Number(e.amount) })))).toBe(true);
  return { v, m };
}
const newSupplier = async (name: string, stateCode = '24', paymentTermsDays = 30) =>
  (await (await api()).suppliers.create({ name: `${name} ${tag()}`, addressLine1: 'Plot 1', city: stateCode === '24' ? 'Ahmedabad' : 'Mumbai', stateCode, paymentTermsDays })).id;
/** A no-GST expense bill of a round amount, dated as asked (for allocation tests). */
const expenseBill = async (supplierId: string, amount: number, billDate: string) =>
  (await api(accountant)).accounts.purchaseBills.create({ supplierId, billNo: `EX/${tag()}`, billDate, lines: [{ ledgerId: courier.id, rate: amount, gstRate: 0, discPct: 0 }] });
const billDue = async (id: string) => (await (await api(accountant)).accounts.purchaseBills.get({ id })).due;
const unlock = () => prisma.companySettings.update({ where: { id: 'company' }, data: { booksLockedUntil: null } });

beforeAll(async () => {
  for (const s of [{ code: '24', name: 'Gujarat', shortCode: 'GJ' }, { code: '27', name: 'Maharashtra', shortCode: 'MH' }]) await prisma.state.upsert({ where: { code: s.code }, create: s, update: {} });
  await unlock();
  owner = await makeUser('OWNER');
  accountant = await makeUser('EMPLOYEE', { permissions: ['VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS'] });
  clerk = await makeUser('EMPLOYEE', { permissions: ['MANAGE_ACCOUNTS'] });
  viewer = await makeUser('EMPLOYEE', { permissions: ['VIEW_ACCOUNTS'] });
  const a = await api();
  const s = await a.settings.get();
  await a.settings.updateCompany({ legalName: s.legalName, addressLine1: '1 Test Rd', addressLine2: '', city: 'Ahmedabad', pincode: '380001', stateCode: '24', phone: '', email: '', gstin: '[GSTIN]', pan: '[PAN]', drugLicenceNo: 'DL-1', jurisdictionCity: 'Ahmedabad' });
  const categoryId = (await a.settings.createCategory({ name: `Pur ${tag()}` })).id;
  const g = await a.products.create({ code: `PG${tag()}`.toUpperCase(), name: 'Pur Gel', categoryId, hsnCode: '30049099', gstRate: 5, unit: 'pcs', defaultRate: 420, mrp: 650, purchaseCost: 210 });
  gel5 = (await a.products.get({ id: g.id })).variants[0]!.id;
  const d = await a.products.create({ code: `PD${tag()}`.toUpperCase(), name: 'Pur Drape', categoryId, hsnCode: '63079090', gstRate: 12, unit: 'pcs', defaultRate: 200, mrp: 400, purchaseCost: 100 });
  drape12 = (await a.products.get({ id: d.id })).variants[0]!.id;
  local = await newSupplier('Pur Local');
  mumbai = await newSupplier('Pur Mumbai', '27', 45);
  courier = await (await api(accountant)).accounts.ledgers.create({ name: `Pur Courier ${tag()}`, group: 'INDIRECT_EXPENSES', openingBalance: 0 });
});

afterAll(unlock);

describe('bill from goods received (GRN)', () => {
  let grnId: string;
  let invNo: string;

  it('prefills the bill from the GRN: items merged, product HSN and GST, supplier invoice, due date by terms, IGST', async () => {
    const a = await api();
    invNo = `MH/${tag()}`;
    const invDate = addDays(today, -3);
    const grn = await a.inventory.createGrn({ supplierId: mumbai, date: today, supplierInvoiceNo: invNo, supplierInvoiceDate: invDate, lines: [
      { variantId: gel5, batchNo: `G1${tag()}`, expiryDate: addDays(today, 500), qty: 6, rate: 210 },
      { variantId: gel5, batchNo: `G2${tag()}`, expiryDate: addDays(today, 600), qty: 4, rate: 210 },
      { variantId: drape12, batchNo: `D1${tag()}`, expiryDate: addDays(today, 500), qty: 5, rate: 99.9 },
    ] });
    grnId = grn.id;
    const ac = await api(accountant);
    expect((await ac.accounts.purchaseBills.unbilledGrns({ supplierId: mumbai })).map((g) => g.id)).toContain(grnId);
    const d = await ac.accounts.purchaseBills.fromGrn({ grnId });
    expect(d).toMatchObject({ billNo: invNo, billDate: invDate, dueDate: addDays(invDate, 45), taxType: 'INTER_STATE', billed: null, supplier: { id: mumbai } });
    expect(d.lines.map((l) => [l.variantId, l.qty, l.rate, l.hsnCode, l.gstRate, l.amount])).toEqual([
      [gel5, 10, 210, '30049099', 5, 2100],
      [drape12, 5, 99.9, '63079090', 12, 499.5],
    ]);
    // 2100 + 499.5 = 2599.50; IGST 105 + 59.94 = 164.94; 2764.44 → 2764
    expect(d.totals).toEqual({ taxable: 2599.5, cgst: 0, sgst: 0, igst: 164.94, tax: 164.94, roundOff: -0.44, total: 2764 });
  });

  it('saves the bill against the GRN with the supplier’s printed total, posts it, and refuses billing the GRN twice', async () => {
    const ac = await api(accountant);
    const d = await ac.accounts.purchaseBills.fromGrn({ grnId });
    const lines = d.lines.map((l) => ({ variantId: l.variantId, qty: l.qty, rate: l.rate, discPct: l.discPct, gstRate: l.gstRate }));
    // The supplier rounded to 2764.50: the 0.06 goes to Round Off.
    const b = await ac.accounts.purchaseBills.create({ supplierId: mumbai, billNo: d.billNo, billDate: d.billDate, dueDate: d.dueDate, grnId, billTotal: 2764.5, lines });
    expect(b).toMatchObject({ total: 2764.5, roundOff: 0.06 });
    const { v, m } = await posted('PurchaseBill', b.id);
    expect(m).toEqual({ PARTY: -2764.5, PURCHASE_5: 2100, PURCHASE_12: 499.5, INPUT_IGST: 164.94, ROUND_OFF: 0.06 });
    const got = await ac.accounts.purchaseBills.get({ id: b.id });
    expect(got).toMatchObject({ grn: { id: grnId }, taxType: 'INTER_STATE', igstTotal: 164.94, grandTotal: 2764.5, due: 2764.5, payStatus: 'UNPAID', voucherId: v.id, voucher: { number: b.number, vchType: 'Purchase' } });
    expect(got.taxByRate).toEqual([{ rate: 5, taxable: 2100, cgst: 0, sgst: 0, igst: 105 }, { rate: 12, taxable: 499.5, cgst: 0, sgst: 0, igst: 59.94 }]);
    expect(got.voucher!.entries!.find((e) => e.credit === 2764.5)?.billRef).toBe(invNo);

    expect((await ac.accounts.purchaseBills.unbilledGrns({ supplierId: mumbai })).map((g) => g.id)).not.toContain(grnId);
    expect((await ac.accounts.purchaseBills.fromGrn({ grnId })).billed?.id).toBe(b.id);
    await expect(ac.accounts.purchaseBills.create({ supplierId: mumbai, billNo: `${d.billNo}-B`, billDate: d.billDate, grnId, lines })).rejects.toThrow(/already billed/);
    await expect(ac.accounts.purchaseBills.create({ supplierId: local, billNo: `X/${tag()}`, billDate: today, grnId, lines })).rejects.toThrow(/is not from/);
    // More than ₹1 off the printed total is a mistake, not rounding.
    const grn2 = await (await api()).inventory.createGrn({ supplierId: mumbai, date: today, lines: [{ variantId: gel5, batchNo: `G3${tag()}`, expiryDate: addDays(today, 500), qty: 1, rate: 210 }] });
    await expect(ac.accounts.purchaseBills.create({ supplierId: mumbai, billNo: `MH/${tag()}`, billDate: today, grnId: grn2.id, billTotal: 230, lines: [{ variantId: gel5, qty: 1, rate: 210, discPct: 0 }] })).rejects.toThrow(/differs from items \+ GST/);
  });

  it('charges CGST + SGST for a supplier in our state', async () => {
    const grn = await (await api()).inventory.createGrn({ supplierId: local, date: today, supplierInvoiceNo: `GJ/${tag()}`, lines: [{ variantId: drape12, batchNo: `D2${tag()}`, expiryDate: addDays(today, 500), qty: 10, rate: 100 }] });
    const ac = await api(accountant);
    const d = await ac.accounts.purchaseBills.fromGrn({ grnId: grn.id });
    expect(d).toMatchObject({ taxType: 'INTRA_STATE', billDate: today, dueDate: addDays(today, 30), totals: { taxable: 1000, cgst: 60, sgst: 60, igst: 0, total: 1120 } });
    const b = await ac.accounts.purchaseBills.create({ supplierId: local, billNo: d.billNo, billDate: d.billDate, grnId: grn.id, lines: d.lines.map((l) => ({ variantId: l.variantId, qty: l.qty, rate: l.rate, discPct: 0 })) });
    expect((await posted('PurchaseBill', b.id)).m).toEqual({ PARTY: -1120, PURCHASE_12: 1000, INPUT_CGST: 60, INPUT_SGST: 60 });
  });
});

describe('direct bills (expenses with GST)', () => {
  it('books courier, rent or repairs to their own ledger with input GST', async () => {
    const ac = await api(accountant);
    const repairs = await ac.accounts.ledgers.create({ name: `Pur Repairs ${tag()}`, group: 'DIRECT_EXPENSES', openingBalance: 0 });
    const b = await ac.accounts.purchaseBills.create({ supplierId: local, billNo: `CR/${tag()}`, billDate: today, lines: [
      { ledgerId: courier.id, description: 'Courier Nov', rate: 500, gstRate: 18, discPct: 0 },
      { ledgerId: repairs.id, description: 'AC repair', hsnCode: '998719', rate: 1000, gstRate: 18, discPct: 10 },
    ] });
    // 500 + 900 = 1400; CGST 126 + SGST 126 = 1652
    expect(b.total).toBe(1652);
    expect((await posted('PurchaseBill', b.id)).m).toEqual({ PARTY: -1652, [courier.name]: 500, [repairs.name]: 900, INPUT_CGST: 126, INPUT_SGST: 126 });
    const got = await ac.accounts.purchaseBills.get({ id: b.id });
    expect(got.lines.map((l) => [l.ledger?.name, l.description, l.amount])).toEqual([[courier.name, 'Courier Nov', 500], [repairs.name, 'AC repair', 900]]);
  });

  it('never books a bill line to sales, tax, cash or party ledgers', async () => {
    const ac = await api(accountant);
    const ids = await systemLedgerIds(prisma, ['SALES_5', 'INPUT_CGST', 'CASH', 'ROUND_OFF']);
    for (const ledgerId of ids.values()) {
      await expect(ac.accounts.purchaseBills.create({ supplierId: local, billNo: `NO/${tag()}`, billDate: today, lines: [{ ledgerId, rate: 100, gstRate: 0, discPct: 0 }] })).rejects.toThrow(/can't be used on a bill line/);
    }
    const party = await prisma.ledger.findUniqueOrThrow({ where: { supplierId: mumbai } });
    await expect(ac.accounts.purchaseBills.create({ supplierId: local, billNo: `NO/${tag()}`, billDate: today, lines: [{ ledgerId: party.id, rate: 100, gstRate: 0, discPct: 0 }] })).rejects.toThrow(/can't be used on a bill line/);
  });

  it('lets a cancelled bill be entered again under the same bill number', async () => {
    const ac = await api(accountant);
    const billNo = `RE/${tag()}`;
    const first = await ac.accounts.purchaseBills.create({ supplierId: local, billNo, billDate: today, lines: [{ ledgerId: courier.id, rate: 100, gstRate: 0, discPct: 0 }] });
    await expect(ac.accounts.purchaseBills.create({ supplierId: local, billNo, billDate: today, lines: [{ ledgerId: courier.id, rate: 110, gstRate: 0, discPct: 0 }] })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(ac.accounts.purchaseBills.cancel({ id: first.id, reason: 'Wrong amount' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await (await api()).accounts.purchaseBills.cancel({ id: first.id, reason: 'Wrong amount' });
    expect((await posted('PurchaseBill', first.id)).v.cancelled).toBe(true);
    const again = await ac.accounts.purchaseBills.create({ supplierId: local, billNo, billDate: today, lines: [{ ledgerId: courier.id, rate: 110, gstRate: 0, discPct: 0 }] });
    expect((await ac.accounts.purchaseBills.get({ id: again.id })).billNo).toBe(billNo);
    expect((await ac.accounts.purchaseBills.get({ id: first.id })).billNo).toBe(`${billNo} [cancelled ${first.number}]`);
  });
});

describe('supplier payments, bill-wise', () => {
  let sup: string;
  let b1: string; // oldest
  let b2: string;
  let b3: string; // newest
  let firstPay: string;
  let advancePay: string;

  beforeAll(async () => {
    sup = await newSupplier('Pur Alloc');
    b2 = (await expenseBill(sup, 2000, addDays(today, -10))).id;
    b1 = (await expenseBill(sup, 1000, addDays(today, -50))).id; // entered later, but older: still paid first
    b3 = (await expenseBill(sup, 500, today)).id;
  });

  it('applies a payment oldest first and keeps nothing on account when the bills take it all', async () => {
    const ac = await api(accountant);
    const p = await ac.accounts.supplierPayments.create({ supplierId: sup, date: today, amount: 1500, mode: 'NEFT_RTGS', reference: 'UTR-OLD-1', autoAllocate: true });
    firstPay = p.id;
    expect(p).toMatchObject({ allocated: 1500, onAccount: 0, bills: 2 });
    expect([await billDue(b1), await billDue(b2), await billDue(b3)]).toEqual([0, 1500, 500]);
    const { v, m } = await posted('SupplierPayment', p.id);
    expect(m).toEqual({ PARTY: 1500, BANK: -1500 });
    expect(v.narration).toMatch(/NEFT \/ RTGS UTR-OLD-1 against bill EX\//);
    const got = await ac.accounts.supplierPayments.get({ id: p.id });
    expect(got.bills.map((b) => [b.billId, b.applied, b.dueNow, b.payStatus])).toEqual([[b1, 1000, 0, 'PAID'], [b2, 500, 1500, 'PARTLY_PAID']]);
    expect((await ac.accounts.purchaseBills.list({ supplierId: sup, payment: 'PAID' })).map((b) => b.id)).toEqual([b1]);
    expect((await ac.accounts.purchaseBills.list({ supplierId: sup, payment: 'PART' })).map((b) => b.id)).toEqual([b2]);
    expect((await ac.accounts.purchaseBills.list({ supplierId: sup, payment: 'DUE' })).map((b) => b.id)).toEqual([b2, b3]);
  });

  it('applies to the bills and amounts picked, from cash by default for cash, and refuses too much', async () => {
    const ac = await api(accountant);
    await expect(ac.accounts.supplierPayments.create({ supplierId: sup, date: today, amount: 100, mode: 'CASH', allocations: [{ billId: b3, amount: 150 }] })).rejects.toThrow(/more than the ₹100.00 paid/);
    await expect(ac.accounts.supplierPayments.create({ supplierId: sup, date: today, amount: 900, mode: 'CASH', allocations: [{ billId: b3, amount: 900 }] })).rejects.toThrow(/Only ₹500.00 is due/);
    await expect(ac.accounts.supplierPayments.create({ supplierId: sup, date: today, amount: 100, mode: 'CASH', allocations: [{ billId: b1, amount: 100 }] })).rejects.toThrow(/already paid/);
    // The same bill twice counts once.
    const p = await ac.accounts.supplierPayments.create({ supplierId: sup, date: today, amount: 300, mode: 'CASH', allocations: [{ billId: b3, amount: 200 }, { billId: b3, amount: 100 }] });
    expect(p).toMatchObject({ allocated: 300, onAccount: 0 });
    expect((await posted('SupplierPayment', p.id)).m).toEqual({ PARTY: 300, CASH: -300 });
    expect(await billDue(b3)).toBe(200);
  });

  it('keeps what is left as an advance on account, and applies it to a later bill', async () => {
    const ac = await api(accountant);
    // Due now: b2 1500 + b3 200 = 1700; paying 2000 leaves 300 on account.
    const p = await ac.accounts.supplierPayments.create({ supplierId: sup, date: today, amount: 2000, mode: 'UPI', autoAllocate: true });
    advancePay = p.id;
    expect(p).toMatchObject({ allocated: 1700, onAccount: 300 });
    const sp = await ac.accounts.payables.supplier({ supplierId: sup });
    expect(sp).toMatchObject({ pending: 0, onAccount: 300, outstanding: -300 }); // we paid 300 more than billed: Dr balance
    expect(sp.unapplied.map((u) => [u.id, u.left])).toEqual([[p.id, 300]]);
    expect((await ac.accounts.supplierPayments.list({ supplierId: sup, onAccount: true })).map((x) => x.id)).toEqual([p.id]);

    const b4 = (await expenseBill(sup, 800, today)).id;
    const r = await ac.accounts.supplierPayments.allocate({ paymentId: p.id, autoAllocate: true });
    expect(r).toEqual({ applied: 300, onAccount: 0 });
    expect(await billDue(b4)).toBe(500);
    expect((await ac.accounts.supplierPayments.get({ id: p.id })).onAccount).toBe(0);
    expect((await posted('SupplierPayment', p.id)).v.narration).toContain((await ac.accounts.purchaseBills.get({ id: b4 })).billNo);
    await expect(ac.accounts.supplierPayments.allocate({ paymentId: p.id, autoAllocate: true })).rejects.toThrow(/Nothing of .* is left on account/);
  });

  it('lets only the owner delete a payment: its bills are due again and its voucher goes', async () => {
    const ac = await api(accountant);
    await expect(ac.accounts.supplierPayments.remove({ id: firstPay, reason: 'Entered twice' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const before = [await billDue(b1), await billDue(b2)];
    await (await api()).accounts.supplierPayments.remove({ id: firstPay, reason: 'Entered twice' });
    expect([await billDue(b1), await billDue(b2)]).toEqual([round2(before[0]! + 1000), round2(before[1]! + 500)]);
    expect(await prisma.voucher.count({ where: { sourceType: 'SupplierPayment', sourceId: firstPay } })).toBe(0);
    expect(await prisma.supplierPayment.count({ where: { id: firstPay } })).toBe(0);
    const log = await prisma.activityLog.findFirstOrThrow({ where: { action: 'supplier_payment.delete', entityId: firstPay } });
    expect(log.summary).toMatch(/Entered twice/);
    expect((log.before as { amount: number }).amount).toBe(1500);
    // The other payments still stand.
    expect(await prisma.supplierPayment.count({ where: { id: advancePay } })).toBe(1);
    // The supplier's ledger agrees with the bills: billed 1000 + 2000 + 500 + 800 = 4300, paid 300 + 2000 = 2300.
    const ledger = await prisma.ledger.findUniqueOrThrow({ where: { supplierId: sup } });
    expect((await ac.accounts.ledgers.get({ id: ledger.id })).closing).toBe(-2000);
    expect((await ac.accounts.payables.supplier({ supplierId: sup })).pending).toBe(2000);
  });
});

describe('payables', () => {
  let sup: string;
  let opening: string;

  beforeAll(async () => {
    sup = await newSupplier('Pur Tally Old');
    // As the Tally import brings it: a bill-wise opening bill (no lines, no voucher) and the ledger's opening balance.
    const o = await prisma.purchaseBill.create({
      data: {
        isOpening: true, number: `OPB/${tag()}`, supplierId: sup, billNo: `OLD/${tag()}`, billDate: new Date(`${addDays(today, -75)}T00:00:00Z`), dueDate: new Date(`${addDays(today, -45)}T00:00:00Z`),
        taxType: 'INTRA_STATE', taxableTotal: 5000, grandTotal: 5000, amountPaid: 1000, createdById: owner.id,
      },
    });
    opening = o.id;
    await prisma.ledger.update({ where: { id: (await ledgerForSupplier(prisma, sup)).id }, data: { openingBalance: -4000 } });
  });

  it('counts an opening bill from Tally in outstanding, overdue, ageing and Pending Bills', async () => {
    const v = await api(viewer);
    await expenseBill(sup, 600, today);
    const row = (await v.accounts.payables.summary()).rows.find((r) => r.supplierId === sup)!;
    expect(row).toMatchObject({ outstanding: 4600, pending: 4600, overdue: 4000, overdueBills: 1, maxOverdueDays: 45, bills: 2, onAccount: 0 });
    expect(row.ageing).toEqual({ '0–30': 600, '31–60': 0, '61–90': 4000, '90+': 0 });
    const sp = await v.accounts.payables.supplier({ supplierId: sup });
    expect(sp.pendingBills[0]).toMatchObject({ id: opening, isOpening: true, billDate: addDays(today, -75), opening: 5000, pending: 4000, dueDate: addDays(today, -45), overdueDays: 45, payStatus: 'OVERDUE' });
    expect(sp.outstanding).toBe(4600);
    // No voucher for an opening bill, ever (sync skips it too).
    await syncAccounts(prisma);
    expect(await prisma.voucher.count({ where: { sourceType: 'PurchaseBill', sourceId: opening } })).toBe(0);
    // The full ledger is the accounts ledger report on the supplier's ledger.
    const rep = await v.accounts.reports.ledger({ ledgerId: sp.ledger!.id });
    expect(rep.closing).toBe(-4600);
  });

  it('pays the opening bill first when paying oldest first', async () => {
    const ac = await api(accountant);
    const p = await ac.accounts.supplierPayments.create({ supplierId: sup, date: today, amount: 1000, mode: 'CHEQUE', reference: 'CHQ 000123', autoAllocate: true });
    const got = await ac.accounts.supplierPayments.get({ id: p.id });
    expect(got.bills.map((b) => [b.billId, b.applied, b.isOpening])).toEqual([[opening, 1000, true]]);
    expect((await ac.accounts.payables.supplier({ supplierId: sup })).pendingBills[0]!.pending).toBe(3000);
    await expect((await api()).accounts.purchaseBills.cancel({ id: opening, reason: 'Testing it' })).rejects.toThrow(/opening bill/);
  });

  it('leaves opening bills out of the purchase register, and shows cancelled bills at nil', async () => {
    const v = await api(viewer);
    const reg = await v.accounts.purchaseBills.register({ from: addDays(today, -400), to: today });
    expect(reg.rows.some((r) => r.number.startsWith('OPB/'))).toBe(false);
    const cancelled = reg.rows.find((r) => r.status.startsWith('Cancelled'));
    expect(cancelled).toMatchObject({ taxable: 0, total: 0 });
    expect(reg.totals.total).toBe(round2(reg.rows.reduce((t, r) => t + r.total, 0)));
    expect(reg.byRateTotals.taxable).toBe(reg.totals.taxable);
    expect(reg.byRate.some((r) => r.kind === 'Goods (stock items)' && r.rate === 5)).toBe(true);
  });

  it('gates payables on VIEW_ACCOUNTS and entering on MANAGE_ACCOUNTS', async () => {
    const c = await api(clerk);
    await expect(c.accounts.payables.summary()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(c.accounts.purchaseBills.register({ from: today, to: today })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const picks = await c.accounts.payables.suppliers();
    expect(picks.find((s) => s.id === sup)).toMatchObject({ outstanding: null });
    const bills = await c.accounts.purchaseBills.list({ supplierId: sup, payment: 'DUE' });
    expect(bills.map((b) => b.id)).toContain(opening);
    expect((await c.accounts.purchaseBills.get({ id: bills[0]!.id })).voucher?.entries ?? null).toBeNull();
    const v = await api(viewer);
    expect((await v.accounts.payables.suppliers()).find((s) => s.id === sup)?.outstanding).toBe(3600);
    await expect(v.accounts.supplierPayments.create({ supplierId: sup, date: today, amount: 1, mode: 'CASH' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('period lock', () => {
  it('blocks back-dated bills and payments, and cancelling or deleting inside the locked period', async () => {
    const ac = await api(accountant);
    const sup = await newSupplier('Pur Locked');
    const old = await expenseBill(sup, 700, addDays(today, -20));
    const oldPay = await ac.accounts.supplierPayments.create({ supplierId: sup, date: addDays(today, -15), amount: 100, mode: 'CASH', autoAllocate: true });
    await prisma.companySettings.update({ where: { id: 'company' }, data: { booksLockedUntil: new Date(`${addDays(today, -5)}T00:00:00Z`) } });
    try {
      await expect(expenseBill(sup, 50, addDays(today, -6))).rejects.toThrow(/books are locked up to .*This bill dated/);
      await expect(ac.accounts.supplierPayments.create({ supplierId: sup, date: addDays(today, -5), amount: 10, mode: 'CASH' })).rejects.toThrow(/This payment dated/);
      await expect((await api()).accounts.purchaseBills.cancel({ id: old.id, reason: 'Testing lock' })).rejects.toThrow(/books are locked/);
      await expect((await api()).accounts.supplierPayments.remove({ id: oldPay.id, reason: 'Testing lock' })).rejects.toThrow(/books are locked/);
      // After the lock date everything works as usual.
      const fresh = await expenseBill(sup, 50, addDays(today, -4));
      expect(fresh.total).toBe(50);
      const pay = await ac.accounts.supplierPayments.create({ supplierId: sup, date: today, amount: 650, mode: 'CASH', autoAllocate: true });
      expect(pay.onAccount).toBe(0);
    } finally {
      await unlock();
    }
  });
});

describe('books still tie', () => {
  it('keeps the trial balance balanced after all of the above', async () => {
    const tb = await (await api(viewer)).accounts.reports.trialBalance();
    expect(tb.totals.debit).toBe(tb.totals.credit);
    expect(tb.totals.debit).toBeGreaterThan(0);
  });
});
