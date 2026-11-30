import { addDays, gstinCheckChar, istDateString } from '@kush/core';
import { prisma } from '@kush/db';
import { beforeAll, describe, expect, it } from 'vitest';
import { ownerDashboard } from '../src/services/analytics';
import { tallyMastersXml, tallyVouchersXml } from '../src/services/integrations/tally';
import { renderDocument, renderDocumentHtml } from '../src/services/sales/documents';
import { callerFor, makeUser, randomMobile, tag } from './helpers';

/**
 * Opening balance bills (Invoice.isOpening) are customer bills brought over from Tally's bill-wise
 * opening balances: no lines, no voucher, no PDF. They are still owed (lists, pending bills), but they
 * are never sales, never GST, never re-exported to Tally and never offered for e-invoice / e-way bill.
 */
const today = istDateString();
const r = { from: today, to: today };
const gstin = (state: string, pan: string) => `${state}${pan}1Z${gstinCheckChar(`${state}${pan}1Z`)}`;
let owner: Awaited<ReturnType<typeof makeUser>>;
let gel: string;
let reg: { id: string; name: string; code: string }; // has a normal invoice and an opening bill
let only: { id: string; name: string }; // has nothing but an opening bill
let normalId: string;
let opening: { id: string; number: string; ref: string };
let lone: { id: string; number: string };
let before: { sales: number; units: number; register: number; registerRows: number; gst: number; b2b: number; hsn: number; dashInvoices: number; dashSales: number };
const api = async (u = owner) => (await callerFor(u.id)).api;

async function openingBill(customer: { id: string; name: string; code?: string }, ref: string, number: string, pending: number, supplierSnapshot: unknown, gst: string | null) {
  const buyer = { name: customer.name, addressLines: [], gstin: gst, stateCode: '24', stateName: 'Gujarat' };
  return prisma.invoice.create({
    data: {
      isOpening: true, number, referenceNo: ref, financialYear: '2025-26', date: new Date(`${today}T00:00:00Z`), dueDate: new Date(`${addDays(today, 30)}T00:00:00Z`),
      taxType: 'INTRA_STATE', customerId: customer.id, supplierSnapshot: supplierSnapshot as never, buyerSnapshot: buyer, consigneeSnapshot: buyer, placeOfSupply: '24',
      paymentTerms: 'Opening balance (Tally)', taxableTotal: 0, grandTotal: pending, createdById: owner.id,
    },
  });
}

beforeAll(async () => {
  await prisma.state.upsert({ where: { code: '24' }, create: { code: '24', name: 'Gujarat', shortCode: 'GJ' }, update: {} });
  owner = await makeUser('OWNER');
  const a = await api();
  const s = await a.settings.get();
  await a.settings.updateCompany({ legalName: s.legalName, addressLine1: '1 Opening Rd', addressLine2: '', city: 'Ahmedabad', pincode: '380001', stateCode: '24', phone: '', email: '', gstin: gstin('24', 'AAACK5678K'), pan: 'AAACK5678K', drugLicenceNo: 'DL-1', jurisdictionCity: 'Ahmedabad' });
  const categoryId = (await a.settings.createCategory({ name: `Ob ${tag()}` })).id;
  const g = await a.products.create({ code: `OB${tag()}`.toUpperCase(), name: 'Opening Gel', categoryId, hsnCode: '30049099', gstRate: 12, unit: 'pcs', defaultRate: 500, mrp: 800, purchaseCost: 300 });
  gel = (await a.products.get({ id: g.id })).variants[0]!.id;
  const sup = (await a.suppliers.create({ name: `OS ${tag()}`, addressLine1: 'x', city: 'Ahmedabad', stateCode: '24', paymentTermsDays: 30 })).id;
  await a.inventory.createGrn({ supplierId: sup, date: today, lines: [{ variantId: gel, batchNo: `O${tag()}`, expiryDate: addDays(today, 500), qty: 50, rate: 300 }] });
  const regGstin = gstin('24', 'AAACO1234O');
  const c1 = await a.customers.create({ type: 'HOSPITAL', name: `Opening Hospital ${tag()}`, stateCode: '24', gstin: regGstin, mobile: randomMobile(), paymentTermsDays: 30, billingAddress: { line1: 'Ring Road', city: 'Surat', pincode: '395001', stateCode: '24' } });
  reg = { id: c1.id, name: (await prisma.customer.findUniqueOrThrow({ where: { id: c1.id } })).name, code: (await prisma.customer.findUniqueOrThrow({ where: { id: c1.id } })).code };
  const c2 = await a.customers.create({ type: 'DOCTOR', name: `Dr Opening Only ${tag()}`, stateCode: '24', paymentTermsDays: 15, billingAddress: { line1: 'CG Road', city: 'Ahmedabad', pincode: '380009', stateCode: '24' } });
  only = { id: c2.id, name: (await prisma.customer.findUniqueOrThrow({ where: { id: c2.id } })).name };
  normalId = (await a.invoices.create({ customerId: reg.id, date: today, lines: [{ variantId: gel, qty: 2, rate: 500 }] })).id;

  const [sales, register, gst, dash] = await Promise.all([a.analytics.sales(r), a.analytics.salesRegister(r), a.analytics.gst(r), ownerDashboard(prisma, { showCost: false, today })]);
  before = { sales: sales.total, units: sales.units, register: register.totals.total, registerRows: register.rows.length, gst: gst.net.taxable, b2b: gst.b2b.invoices, hsn: gst.hsn.totals.taxable, dashInvoices: dash.tiles.today.invoices, dashSales: dash.tiles.today.sales };

  // As the Tally import writes them: Tally bill ref kept in referenceNo, number suffixed when needed.
  const supplierSnapshot = (await prisma.invoice.findUniqueOrThrow({ where: { id: normalId } })).supplierSnapshot;
  const ref = `KE/25-26/${tag()}`;
  const o = await openingBill(reg, ref, `${ref}-${reg.code}`, 11800, supplierSnapshot, regGstin);
  opening = { id: o.id, number: o.number, ref };
  const l = await openingBill(only, `T-${tag()}`, `T-${tag()}`, 2500, supplierSnapshot, null);
  lone = { id: l.id, number: l.number };
});

describe('opening balance bills', () => {
  it('are not sales: analytics totals, invoice counts, the sales register and GSTR-1 are unchanged', async () => {
    const a = await api();
    const [sales, register, gst, dash] = await Promise.all([a.analytics.sales(r), a.analytics.salesRegister(r), a.analytics.gst(r), ownerDashboard(prisma, { showCost: false, today })]);
    expect(sales.total).toBe(before.sales);
    expect(sales.units).toBe(before.units);
    expect((sales.customers as { id?: string }[]).find((c) => c.id === only.id)).toBeUndefined();
    expect(register.rows.map((x) => x.number)).not.toContain(opening.number);
    expect(register.rows.map((x) => x.number)).not.toContain(lone.number);
    expect(register.rows.length).toBe(before.registerRows);
    expect(register.totals.total).toBe(before.register);
    expect(gst.net.taxable).toBe(before.gst);
    expect(gst.b2b.invoices).toBe(before.b2b);
    expect(gst.b2b.rows.map((x) => x.number)).not.toContain(opening.number);
    expect(gst.hsn.totals.taxable).toBe(before.hsn);
    expect(dash.tiles.today.invoices).toBe(before.dashInvoices);
    expect(dash.tiles.today.sales).toBe(before.dashSales);
  });

  it('are never re-exported to Tally (vouchers or party masters); receipts against them use the Tally bill ref', async () => {
    const a = await api();
    await a.payments.record({ customerId: reg.id, date: today, amount: 1000, mode: 'NEFT_RTGS', reference: `UTR${tag()}`, allocations: [{ invoiceId: opening.id, amount: 1000 }] });
    const { xml } = await tallyVouchersXml(prisma, r); // throws if any voucher does not balance
    expect(xml).toContain(`kush-inv-${normalId}`);
    expect(xml).not.toContain(`kush-inv-${opening.id}`);
    expect(xml).not.toContain(`kush-inv-${lone.id}`);
    expect(xml).toContain(`<NAME>${opening.ref}</NAME><BILLTYPE>Agst Ref</BILLTYPE><AMOUNT>1000.00</AMOUNT>`);
    expect(xml).not.toContain(`<NAME>${opening.number}</NAME>`);
    const masters = await tallyMastersXml(prisma, r);
    expect(masters).toContain(reg.name); // has a real invoice and a receipt
    expect(masters).not.toContain(only.name); // only an opening bill: already a Tally party
  });

  it('are never offered for e-invoice or e-way bill', async () => {
    const a = await api();
    const bulk = await a.integrations.einvoiceBulk(r);
    const nos = bulk.documents.map((d) => (d as { DocDtls: { No: string } }).DocDtls.No);
    expect(nos).toContain((await a.invoices.get({ id: normalId })).number);
    expect(nos).not.toContain(opening.number);
    await expect(a.integrations.einvoice({ kind: 'invoice', id: opening.id })).rejects.toThrow(/opening balance bill/);
    await expect(a.integrations.eway({ invoiceId: opening.id, transMode: 1, distanceKm: 10 })).rejects.toThrow(/opening balance bill/);
    await expect(a.integrations.recordIrn({ kind: 'invoice', id: opening.id, irn: 'a'.repeat(64), ackNo: '1234567890', ackDate: today, signedQr: 'x'.repeat(30) })).rejects.toThrow(/opening balance bill/);
    await expect(a.integrations.recordEway({ invoiceId: opening.id, ewayBillNo: '331009876543', ewayBillDate: today })).rejects.toThrow(/opening balance bill/);
    expect((await prisma.invoice.findUniqueOrThrow({ where: { id: opening.id } })).irn).toBeNull();
  });

  it('have no PDF and no share link', async () => {
    await expect(renderDocument(prisma, 'invoice', opening.id)).rejects.toThrow(/opening balance bill brought over from Tally; it has no PDF/);
    await expect(renderDocumentHtml(prisma, 'invoice', opening.id)).rejects.toThrow(/no PDF/);
    await expect((await api()).integrations.shareLink({ kind: 'invoice', id: opening.id })).rejects.toThrow(/no PDF/);
  });

  it('stay in the staff invoice list and the customer portal, flagged isOpening, with payments applied', async () => {
    const a = await api();
    const rows = await a.invoices.list({ customerId: reg.id });
    const o = rows.find((x) => x.id === opening.id);
    expect(o).toMatchObject({ isOpening: true, total: 11800, settled: 1000, due: 10800, status: 'PARTLY_PAID', lines: 0 });
    expect(rows.find((x) => x.id === normalId)?.isOpening).toBe(false);
    expect((await a.invoices.list({ status: 'UNPAID', customerId: only.id })).map((x) => x.id)).toContain(lone.id);
    const got = await a.invoices.get({ id: opening.id });
    expect(got).toMatchObject({ isOpening: true, referenceNo: opening.ref, due: 10800, lines: [] });

    const doctor = await makeUser('CUSTOMER', { customerId: only.id, mobile: randomMobile() });
    const docs = await (await callerFor(doctor.id)).api.portal.documents();
    expect(docs.invoices.find((x) => x.id === lone.id)).toMatchObject({ isOpening: true, total: 2500, due: 2500 });
  });

  it('can never be dispatched against an order', async () => {
    const a = await api();
    const o = await a.orders.create({ customerId: reg.id, lines: [{ variantId: gel, qty: 1 }] });
    await a.invoices.create({ customerId: reg.id, orderId: o.id, date: today, lines: [{ variantId: gel, qty: 1 }] });
    await expect(a.orders.setStatus({ id: o.id, status: 'DISPATCHED', dispatch: { dispatchDate: today, method: 'PICKUP', invoiceId: opening.id } })).rejects.toThrow(/not on this order/);
    await a.orders.setStatus({ id: o.id, status: 'DISPATCHED', dispatch: { dispatchDate: today, method: 'PICKUP' } });
    expect(await prisma.dispatch.count({ where: { invoiceId: opening.id } })).toBe(0);
  });
});
