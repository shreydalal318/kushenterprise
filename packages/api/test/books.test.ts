import { addDays, financialYear, financialYearRange, istDateString, round2 } from '@kush/core';
import { prisma } from '@kush/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { booksReportHtml, ledgerAccountHtml, voucherHtml } from '../src/services/accounts/books-print';
import { stockValueAsOf } from '../src/services/accounts/stock-value';
import { ensureSystemLedgers } from '../src/services/accounts/ledgers';
import { variantStock } from '../src/services/stock';
import { callerFor, makeUser, tag } from './helpers';

/**
 * Books & reports. The test database is shared and never wiped, so figures are checked as the change a
 * scenario makes (before / after), plus the identities that must hold on any data: the Trial Balance and
 * the Balance Sheet agree, and the Balance Sheet's current-period profit is the Profit & Loss for that period.
 */
const today = istDateString();
const month = today.slice(0, 7);
let owner: Awaited<ReturnType<typeof makeUser>>;
let accountant: Awaited<ReturnType<typeof makeUser>>;
let viewer: Awaited<ReturnType<typeof makeUser>>;
let clerk: Awaited<ReturnType<typeof makeUser>>;
let nobody: Awaited<ReturnType<typeof makeUser>>;
let categoryId: string;
let supplier: string;
let customer: string;
let cash: string;
let bank: string;

const api = async (u = owner) => (await callerFor(u.id)).api;
const unlock = () => prisma.companySettings.updateMany({ where: { id: 'company' }, data: { booksLockedUntil: null } });
const d = (n: number) => round2(n);

async function newProduct(name: string, cost: number) {
  const a = await api();
  const p = await a.products.create({ code: `BK${tag()}`.toUpperCase(), name: `${name} ${tag()}`, categoryId, hsnCode: '90189099', gstRate: 12, unit: 'pcs', defaultRate: cost * 3, mrp: cost * 4, purchaseCost: cost });
  return (await a.products.get({ id: p.id })).variants[0]!.id;
}

beforeAll(async () => {
  for (const s of [{ code: '24', name: 'Gujarat', shortCode: 'GJ' }, { code: '27', name: 'Maharashtra', shortCode: 'MH' }]) await prisma.state.upsert({ where: { code: s.code }, create: s, update: {} });
  owner = await makeUser('OWNER');
  accountant = await makeUser('EMPLOYEE', { permissions: ['VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS'] });
  viewer = await makeUser('EMPLOYEE', { permissions: ['VIEW_ACCOUNTS'] });
  clerk = await makeUser('EMPLOYEE', { permissions: ['MANAGE_ACCOUNTS'] });
  nobody = await makeUser('EMPLOYEE', { permissions: ['VIEW_ORDERS'] });
  await unlock();
  const a = await api();
  const s = await a.settings.get();
  await a.settings.updateCompany({ legalName: s.legalName, addressLine1: '1 Books Rd', addressLine2: '', city: 'Ahmedabad', pincode: '380001', stateCode: '24', phone: '', email: '', gstin: s.gstin, pan: s.pan, drugLicenceNo: 'DL-1', jurisdictionCity: 'Ahmedabad' });
  // Opening balances are as on the books start; set it the way the first sync does when nobody has yet.
  if (!s.booksFrom) await prisma.companySettings.update({ where: { id: 'company' }, data: { booksFrom: new Date(`${financialYearRange(financialYear(today)).start}T00:00:00Z`) } });
  categoryId = (await a.settings.createCategory({ name: `Books ${tag()}` })).id;
  supplier = (await a.suppliers.create({ name: `Books Supplier ${tag()}`, addressLine1: 'GIDC', city: 'Ahmedabad', stateCode: '24', paymentTermsDays: 30 })).id;
  customer = (await a.customers.create({ type: 'HOSPITAL', name: `Books Hospital ${tag()}`, stateCode: '24', paymentTermsDays: 30, billingAddress: { line1: 'a', city: 'Surat', pincode: '395001', stateCode: '24' } })).id;
  await ensureSystemLedgers(prisma);
  cash = (await prisma.ledger.findUniqueOrThrow({ where: { systemKey: 'CASH' } })).id;
  bank = (await prisma.ledger.findUniqueOrThrow({ where: { systemKey: 'BANK' } })).id;
});
afterAll(unlock);

describe('stock value as on a date', () => {
  it('counts each batch by its documents’ dates at batch cost, and matches the stock screens today', async () => {
    const a = await api();
    const v = await newProduct('Books Stent', 100);
    await a.inventory.createGrn({ supplierId: supplier, date: addDays(today, -10), lines: [{ variantId: v, batchNo: `BS${tag()}`, expiryDate: addDays(today, 600), qty: 10, rate: 100 }] });
    const inv = await a.invoices.create({ customerId: customer, date: addDays(today, -5), lines: [{ variantId: v, qty: 3, rate: 300, discPct: 0 }] });
    const at = async (day: string) => (await stockValueAsOf(prisma, day, { variantIds: [v] })).items[0] ?? { units: 0, value: 0 };
    expect(await at(addDays(today, -11))).toMatchObject({ units: 0, value: 0 });
    expect(await at(addDays(today, -10))).toMatchObject({ units: 10, value: 1000 });
    expect(await at(addDays(today, -6))).toMatchObject({ units: 10, value: 1000 });
    expect(await at(addDays(today, -5))).toMatchObject({ units: 7, value: 700 });
    expect(await at(today)).toMatchObject({ units: 7, value: 700 });
    // A cancelled invoice never moved stock: its reversal carries the invoice's date.
    await a.invoices.cancel({ id: inv.id, reason: 'Wrong customer' });
    expect(await at(addDays(today, -5))).toMatchObject({ units: 10, value: 1000 });

    // Opening stock counts from the books start even when keyed in later.
    const o = await newProduct('Books Opening Kit', 40);
    await a.inventory.createOpening({ date: today, lines: [{ variantId: o, batchNo: `BO${tag()}`, expiryDate: addDays(today, 600), qty: 5, rate: 40 }] });
    const booksFrom = (await a.settings.get()).booksFrom as unknown as Date | string;
    const startDay = typeof booksFrom === 'string' ? booksFrom.slice(0, 10) : booksFrom.toISOString().slice(0, 10);
    expect((await stockValueAsOf(prisma, addDays(startDay, -1), { variantIds: [o] })).value).toBe(200);

    // As on today it is the stock screens' value at cost (on-hand quantity × batch cost).
    const screens = await variantStock(prisma, [v, o]);
    const now = await stockValueAsOf(prisma, today, { variantIds: [v, o] });
    expect(now.value).toBe(round2((screens.get(v)?.value ?? 0) + (screens.get(o)?.value ?? 0)));
    expect(now.value).toBe(1200);
    expect((await (await api(viewer)).books.stockValue({ asOf: today })).value).toBeGreaterThanOrEqual(now.value);
  });
});

describe('profit & loss, balance sheet and GSTR-3B on a known scenario', () => {
  type Pl = Awaited<ReturnType<Awaited<ReturnType<typeof api>>['books']['profitLoss']>>;
  type Bs = Awaited<ReturnType<Awaited<ReturnType<typeof api>>['books']['balanceSheet']>>;
  type G3 = Awaited<ReturnType<Awaited<ReturnType<typeof api>>['books']['gstr3b']>>;
  let pl0: Pl, pl1: Pl, bs0: Bs, bs1: Bs, g0: G3, g1: G3;
  let rent: { id: string; name: string };
  let interest: { id: string; name: string };
  let invoiceId: string;
  let billId: string;
  let expenseId: string;

  beforeAll(async () => {
    const a = await api(accountant);
    const o = await api();
    rent = await a.accounts.ledgers.create({ name: `Books Rent ${tag()}`, group: 'INDIRECT_EXPENSES', openingBalance: 0 });
    interest = await a.accounts.ledgers.create({ name: `Books Interest ${tag()}`, group: 'INDIRECT_INCOMES', openingBalance: 0 });
    const v = await newProduct('Books Catheter', 100);
    [pl0, bs0, g0] = await Promise.all([o.books.profitLoss({ from: today, to: today }), o.books.balanceSheet({ asOf: today }), o.books.gstr3b({ month })]);

    // Buy 20 @ 100 (+12% GST), sell 5 @ 300, take 1 back, pay rent 1000 + 18% GST in cash, get 250 interest in the bank.
    await o.inventory.createGrn({ supplierId: supplier, date: today, lines: [{ variantId: v, batchNo: `BC${tag()}`, expiryDate: addDays(today, 700), qty: 20, rate: 100 }] });
    billId = (await a.accounts.purchaseBills.create({ supplierId: supplier, billNo: `BK/${tag()}`, billDate: today, lines: [{ variantId: v, qty: 20, rate: 100, discPct: 0 }] })).id;
    const inv = await o.invoices.create({ customerId: customer, date: today, lines: [{ variantId: v, qty: 5, rate: 300, discPct: 0 }] });
    invoiceId = inv.id;
    const line = (await o.invoices.get({ id: inv.id })).lines[0]!;
    await o.creditNotes.create({ invoiceId: inv.id, date: today, reason: 'One pack returned', restock: true, lines: [{ invoiceLineId: line.id, qty: 1 }] });
    const exp = await a.books.recordExpense({ date: today, paidFromId: cash, narration: 'November rent', lines: [{ ledgerId: rent.id, amount: 1000 }], gstRate: 18, interState: false });
    expenseId = exp.id;
    expect(exp).toMatchObject({ amount: 1180, taxable: 1000, tax: 180 });
    await a.accounts.vouchers.create({ type: 'RECEIPT', date: today, narration: 'Interest on FD', entries: [{ ledgerId: bank, amount: 250 }, { ledgerId: interest.id, amount: -250 }] });

    [pl1, bs1, g1] = await Promise.all([o.books.profitLoss({ from: today, to: today }), o.books.balanceSheet({ asOf: today }), o.books.gstr3b({ month })]);
  });

  it('moves the P&L by exactly the scenario: sales net of returns, purchases, closing stock, expenses, income', () => {
    expect(d(pl1.totals.sales - pl0.totals.sales)).toBe(1200); // 1500 sold − 300 returned
    expect(d(pl1.totals.purchases - pl0.totals.purchases)).toBe(2000);
    expect(d(pl1.closingStock - pl0.closingStock)).toBe(1600); // +2000 received − 500 sold + 100 returned
    expect(pl1.openingStock).toBe(pl0.openingStock);
    expect(d(pl1.totals.indirectExpenses - pl0.totals.indirectExpenses)).toBe(1000);
    expect(d(pl1.totals.indirectIncomes - pl0.totals.indirectIncomes)).toBe(250);
    expect(d(pl1.grossProfit - pl0.grossProfit)).toBe(800); // 4 net units × (300 − 100)
    expect(d(pl1.netProfit - pl0.netProfit)).toBe(50); // 800 + 250 − 1000
    const exp = pl1.profitLoss.debit.find((l) => l.key === 'INDIRECT_EXPENSES')!;
    expect(exp.ledgers?.find((l) => l.id === rent.id)?.amount).toBe(1000);
    expect(pl1.profitLoss.credit.find((l) => l.key === 'INDIRECT_INCOMES')!.ledgers?.find((l) => l.id === interest.id)?.amount).toBe(250);
  });

  it('keeps both sides of the T-format equal', () => {
    for (const s of [pl1.trading, pl1.profitLoss]) {
      expect(d(s.debit.reduce((t, l) => t + l.amount, 0))).toBe(s.total);
      expect(d(s.credit.reduce((t, l) => t + l.amount, 0))).toBe(s.total);
    }
    const gp = pl1.trading.debit.find((l) => l.key === 'GROSS_PROFIT')?.amount ?? -(pl1.trading.credit.find((l) => l.key === 'GROSS_LOSS')?.amount ?? 0);
    expect(gp).toBe(pl1.grossProfit);
  });

  it('balances the Balance Sheet, with its current-period profit equal to the P&L for that period', async () => {
    expect(bs1.totals.liabilities).toBe(bs1.totals.assets);
    expect(bs0.totals.liabilities).toBe(bs0.totals.assets);
    const pl = await (await api(viewer)).books.profitLoss({ from: bs1.periodStart, to: today });
    expect(bs1.netProfit).toBe(pl.netProfit);
    expect(bs1.profitLoss.currentPeriod).toBe(pl.netProfit);
    expect(d(bs1.profitLoss.opening + bs1.profitLoss.currentPeriod)).toBe(bs1.profitLoss.total);
    expect(d(bs1.netProfit - bs0.netProfit)).toBe(50);
    expect(d(bs1.closingStock - bs0.closingStock)).toBe(1600);
    const stock = bs1.assets.find((l) => l.key === 'CURRENT_ASSETS')!.groups!.find((g) => g.key === 'STOCK_IN_HAND')!.ledgers.find((l) => l.name === 'Closing Stock')!;
    expect(stock.amount).toBe(bs1.closingStock);
    // A day before the period: still balanced.
    const earlier = await (await api(viewer)).books.balanceSheet({ asOf: addDays(today, -40) });
    expect(earlier.totals.liabilities).toBe(earlier.totals.assets);
  });

  it('agrees with the trial balance: totals equal, the same difference in opening balances', async () => {
    const tb = await (await api(viewer)).books.trialBalance({ asOf: today });
    expect(tb.totals.debit).toBe(tb.totals.credit);
    expect(tb.openingDifference).toEqual(bs1.openingDifference);
    expect(tb.openingStock).toBe(bs1.openingStock);
    const g = tb.rows.find((r) => r.kind === 'group' && r.key === 'SALES')!;
    expect(g.credit).toBeGreaterThan(0);
    expect(tb.rows.some((r) => r.ledgerId === rent.id && r.debit === 1000)).toBe(true);
  });

  it('summarises GSTR-3B: outward tax less credit notes, ITC from bills and expenses, net per head', () => {
    expect(d(g1.outward.taxable - g0.outward.taxable)).toBe(1200);
    expect(d(g1.outward.cgst - g0.outward.cgst)).toBe(72); // 6% of 1500 − 6% of 300
    expect(d(g1.outward.sgst - g0.outward.sgst)).toBe(72);
    expect(d(g1.outward.igst - g0.outward.igst)).toBe(0);
    expect(d(g1.itc.cgst - g0.itc.cgst)).toBe(210); // 120 on the bill + 90 on the rent
    expect(d(g1.itc.sgst - g0.itc.sgst)).toBe(210);
    expect(d(g1.itc.other.cgst - g0.itc.other.cgst)).toBe(90);
    expect(d(g1.net.cgst - g0.net.cgst)).toBe(-138);
    expect(g1.payable.cgst - g1.creditCarried.cgst).toBe(g1.net.cgst);
    expect(g1.counts.invoices - g0.counts.invoices).toBe(1);
  });

  it('lists the scenario in the registers, cash book and day book', async () => {
    const v = await api(viewer);
    const sr = await v.books.salesRegister({ from: today, to: today });
    expect(sr.rows.find((r) => r.id === invoiceId)).toMatchObject({ taxable: 1500, cgst: 90, sgst: 90, total: 1680, cancelled: false });
    expect(sr.months).toHaveLength(1);
    expect(sr.months[0]!.total).toBe(sr.totals.total);
    const pr = await v.books.purchaseRegister({ month });
    expect(pr.rows.find((r) => r.id === billId)).toMatchObject({ taxable: 2000, total: 2240 });
    const cb = await v.books.cashBank({ kind: 'CASH', from: today, to: today });
    const c = cb.rows.find((r) => r.id === cash)!;
    expect(c.payments).toBeGreaterThanOrEqual(1180);
    expect(d(c.opening + c.receipts - c.payments)).toBe(c.closing);
    const book = await v.books.dayBook({ from: today, to: today, type: 'PAYMENT', ledgerId: rent.id });
    expect(book.rows.map((r) => r.id)).toEqual([expenseId]);
    expect(book.totals).toMatchObject({ count: 1, amount: 1180 });
    const gs = await v.books.groupSummary({ group: 'INDIRECT_EXPENSES', from: today, to: today });
    expect(gs.rows.find((r) => r.ledgerId === rent.id)).toMatchObject({ opening: 0, debit: 1000, credit: 0, closing: 1000 });
    const ca = await v.books.groupSummary({ group: 'CURRENT_ASSETS', from: today, to: today });
    expect(ca.rows.find((r) => r.key === 'STOCK_IN_HAND')?.closing).toBe(bs1.closingStock);
  });

  it('prints the ledger, the voucher and the three reports in Tally layout', async () => {
    const vch = await voucherHtml(prisma, expenseId);
    expect(vch.html).toContain('Payment Voucher');
    expect(vch.html).toContain('Account :');
    expect(vch.html).toContain(`By ${rent.name}`);
    expect(vch.html).toContain('To Cash');
    expect(vch.html).toContain('INR One Thousand One Hundred Eighty Only');
    expect(vch.html).toContain("Receiver's Signature");
    expect(vch.html).toContain('Authorised Signatory');
    const led = await ledgerAccountHtml(prisma, rent.id, { from: today, to: today });
    expect(led.html).toContain('Ledger Account');
    expect(led.html).toContain('To Cash');
    for (const r of ['trial-balance', 'profit-loss', 'balance-sheet'] as const) {
      const p = await booksReportHtml(prisma, r, { from: today, to: today, asOf: today });
      expect(p.filename).toMatch(/\.pdf$/);
      expect(p.html).toContain({ 'trial-balance': 'Trial Balance', 'profit-loss': 'Profit &amp; Loss A/c', 'balance-sheet': 'Balance Sheet' }[r]);
    }
  });
});

describe('opening bills, period lock and permissions', () => {
  it('leaves Tally opening bills out of the registers, GSTR-3B and P&L', async () => {
    const o = await api();
    const [sr0, pr0, g0, pl0] = await Promise.all([o.books.salesRegister({ month }), o.books.purchaseRegister({ month }), o.books.gstr3b({ month }), o.books.profitLoss({ from: today, to: today })]);
    const buyer = { name: 'Old Party', addressLines: [], gstin: null, stateCode: '24', stateName: 'Gujarat' };
    const inv = await prisma.invoice.create({ data: {
      isOpening: true, number: `OPN/${tag()}`, financialYear: financialYear(today), date: new Date(`${today}T00:00:00Z`), dueDate: new Date(`${today}T00:00:00Z`), taxType: 'INTRA_STATE',
      customerId: customer, supplierSnapshot: {}, buyerSnapshot: buyer, consigneeSnapshot: buyer, placeOfSupply: '24', taxableTotal: 5000, cgstTotal: 300, sgstTotal: 300, grandTotal: 5600, createdById: owner.id,
    } });
    const bill = await prisma.purchaseBill.create({ data: {
      isOpening: true, number: `OPB/${tag()}`, supplierId: supplier, billNo: `OLD/${tag()}`, billDate: new Date(`${today}T00:00:00Z`), dueDate: new Date(`${today}T00:00:00Z`),
      taxType: 'INTRA_STATE', taxableTotal: 4000, cgstTotal: 240, sgstTotal: 240, grandTotal: 4480, createdById: owner.id,
    } });
    const [sr, pr, g, pl] = await Promise.all([o.books.salesRegister({ month }), o.books.purchaseRegister({ month }), o.books.gstr3b({ month }), o.books.profitLoss({ from: today, to: today })]);
    expect(sr.rows.some((r) => r.id === inv.id)).toBe(false);
    expect(pr.rows.some((r) => r.id === bill.id)).toBe(false);
    expect(sr.totals).toEqual(sr0.totals);
    expect(pr.totals).toEqual(pr0.totals);
    expect(g.outward).toEqual(g0.outward);
    expect(g.itc).toEqual(g0.itc);
    expect(pl.netProfit).toBe(pl0.netProfit);
  });

  it('blocks entering or cancelling a voucher dated inside the locked period', async () => {
    const a = await api(accountant);
    const o = await api();
    const rent = await a.accounts.ledgers.create({ name: `Lock Rent ${tag()}`, group: 'INDIRECT_EXPENSES', openingBalance: 0 });
    const old = await a.accounts.vouchers.create({ type: 'PAYMENT', date: addDays(today, -5), narration: 'Before the lock', entries: [{ ledgerId: rent.id, amount: 100 }, { ledgerId: cash, amount: -100 }] });
    await prisma.companySettings.update({ where: { id: 'company' }, data: { booksLockedUntil: new Date(`${addDays(today, -3)}T00:00:00Z`) } });
    try {
      await expect(a.accounts.vouchers.create({ type: 'PAYMENT', date: addDays(today, -3), entries: [{ ledgerId: rent.id, amount: 50 }, { ledgerId: cash, amount: -50 }] })).rejects.toThrow(/books are locked up to .*This voucher dated/);
      await expect(a.books.recordExpense({ date: addDays(today, -4), paidFromId: cash, lines: [{ ledgerId: rent.id, amount: 50 }], interState: false })).rejects.toThrow(/books are locked/);
      await expect(o.accounts.vouchers.cancel({ id: old.id, reason: 'Testing the lock' })).rejects.toThrow(/books are locked/);
      expect(await o.books.voucher({ id: old.id })).toMatchObject({ locked: true, canCancel: false });
      // After the lock date everything works as usual.
      const ok = await a.accounts.vouchers.create({ type: 'PAYMENT', date: addDays(today, -2), entries: [{ ledgerId: rent.id, amount: 50 }, { ledgerId: cash, amount: -50 }] });
      expect(await o.books.voucher({ id: ok.id })).toMatchObject({ locked: false, canCancel: true, manual: true });
      await o.accounts.vouchers.cancel({ id: ok.id, reason: 'Testing after the lock' });
    } finally {
      await unlock();
    }
  });

  it('gates reading on VIEW_ACCOUNTS and entering on MANAGE_ACCOUNTS', async () => {
    const v = await api(viewer);
    expect((await v.books.overview()).today).toBe(today);
    await expect(v.books.recordExpense({ date: today, paidFromId: cash, lines: [{ ledgerId: cash, amount: 1 }], interState: false })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const c = await api(clerk);
    await expect(c.books.trialBalance()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(c.books.balanceSheet()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const pick = await c.books.pickers();
    expect(pick.cashBank.some((l) => l.id === cash)).toBe(true);
    expect(pick.cashBank.every((l) => l.closing === null)).toBe(true);
    const n = await api(nobody);
    await expect(n.books.pickers()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(n.books.profitLoss()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('shows the accounts home: cash, bank, receivables, payables and this month', async () => {
    const h = await (await api(viewer)).books.overview();
    expect(h.cash.some((c) => c.id === cash)).toBe(true);
    expect(h.cashTotal).toBe(d(h.cash.reduce((t, c) => t + c.closing, 0)));
    expect(h.month.from).toBe(`${month}-01`);
    const pl = await (await api(viewer)).books.profitLoss({ from: `${month}-01`, to: today });
    expect(h.month.netProfit).toBe(pl.netProfit);
    expect(h.prevMonth.from).toBe(`${addDays(`${month}-01`, -1).slice(0, 8)}01`);
    expect(h.prevMonth.netProfit).toBe((await (await api(viewer)).books.profitLoss({ from: h.prevMonth.from, to: h.prevMonth.to })).netProfit);
    const list = await (await api(viewer)).books.ledgers({ group: 'SUNDRY_DEBTORS', includeInactive: true });
    expect(h.receivables).toBe(d(list.reduce((t, l) => t + l.closing, 0)));
  });
});
