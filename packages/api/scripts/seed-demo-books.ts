/**
 * Demo books and a busy day, on top of the demo masters and activity (development, UAT and the hosted
 * demo; never production). Fills the accounts and the screens the earlier demo seeds leave empty:
 *  - opening balances (capital, loan, bank, cash, fixed assets, deposit) so the opening trial balance
 *    agrees with the opening stock: no "Difference in opening balances";
 *  - supplier bills for the goods received (paid, part paid, unpaid and overdue) and expense bills
 *    (courier, AC maintenance, packing material), payments to suppliers (full, part, an advance on
 *    account) and a debit note (lens returned to the supplier);
 *  - hand vouchers over the last two months: payments (salaries, rent, electricity, internet, bank
 *    charges, petrol, office), receipts (capital, bank interest), contras and journals (depreciation,
 *    professional fees with TDS), and bank dates on all but the latest bank entries;
 *  - per-power reorder levels on every lens model, toric stock on several sphere × cylinder
 *    combinations and short-dated batches;
 *  - today's orders: deliveries for the delivery staff, orders assigned to each employee, surgeries
 *    today to three days out, an order on hold, one placed by a customer on the portal (not
 *    assigned), proformas (sent, converted), a customer receipt and two website enquiries.
 * Everything goes through the real API procedures, so each document posts its voucher as in the app.
 * Runs once: the last step places the portal order with clientRequestId 'demo-books-final', the marker
 * scripts/render-start.mjs checks; every earlier step is keyed too, so an interrupted run resumes.
 * `--resume` runs the steps again even when the marker exists (only what is missing is added), e.g. on a
 * database loaded by an older version of this script.
 * Needs `pnpm db:seed:demo` (masters, opening stock and the demo activity) first.
 */
import { resolve } from 'node:path';
import { config } from 'dotenv';
config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

const { addDays, financialYear, financialYearRange, gstinCheckChar, istDateString, round2, tallyDate } = await import('@kush/core');
const { prisma } = await import('@kush/db');
const { createSession } = await import('../src/auth/session');
const { createCaller } = await import('../src/root');
const { createContext } = await import('../src/trpc');
const { systemLedgerIds } = await import('../src/services/accounts/ledgers');

if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
  console.error('Refusing to load demo data in production (pass --force if you really mean it).');
  process.exit(1);
}

/** The last step's order; when it exists the demo books are loaded. */
const MARKER = 'demo-books-final';
/** Sessions this script opens (removed at the end). */
const UA = 'seed-demo-books';
const today = istDateString();
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const monthName = (d: string) => asDate(d).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const endOfPrevMonth = (d: string) => addDays(`${d.slice(0, 8)}01`, -1);

async function callerFor(userId: string) {
  const { token } = await createSession(prisma, userId, { client: 'web', userAgent: UA });
  return createCaller(await createContext({ headers: new Headers({ cookie: `ke_session=${token}`, 'user-agent': UA }) }));
}
type Api = Awaited<ReturnType<typeof callerFor>>;

// GSTINs with valid check digits from fictional PANs.
const gstin = (state: string, pan: string) => { const b = `${state}${pan}1Z`; return b + gstinCheckChar(b); };

/** First day documents may carry: this financial year, the books start, the day after any period lock. */
let floor = today;
/** n days ago, never before `floor`. */
const day = (n: number) => { const d = addDays(today, -n); return d < floor ? floor : d; };

async function main() {
  if (!process.argv.includes('--resume') && (await prisma.salesOrder.count({ where: { clientRequestId: MARKER } }))) { console.log('Demo books already loaded.'); return; }
  if (!(await prisma.salesOrder.count({ where: { clientRequestId: { startsWith: 'demo-dlv-' } } }))) { console.log('Demo books skipped: load the demo masters and activity first (pnpm db:seed:demo).'); return; }
  const owner = await prisma.user.findFirst({ where: { role: 'OWNER', isActive: true }, orderBy: { createdAt: 'asc' } });
  const [ravi, sunita, ramesh] = await Promise.all(['ravi.counter', 'sunita.store', 'ramesh.delivery'].map((e) => prisma.user.findUnique({ where: { email: `${e}@demo.local` } })));
  if (!owner || !ravi || !sunita || !ramesh) { console.log('Demo books skipped: the owner or the demo staff are missing (pnpm db:seed && pnpm db:seed:demo).'); return; }

  const settings = await prisma.companySettings.findUniqueOrThrow({ where: { id: 'company' } });
  const fyStart = financialYearRange(financialYear(today)).start;
  const booksFrom = iso(settings.booksFrom) ?? fyStart;
  const lock = iso(settings.booksLockedUntil);
  floor = [fyStart, booksFrom, lock ? addDays(lock, 1) : fyStart].sort().at(-1)!;
  if (floor > today) { console.log(`Demo books skipped: the books are locked up to ${tallyDate(lock)}.`); return; }

  const api = await callerFor(owner.id);
  const asRavi = await callerFor(ravi.id);
  const asSunita = await callerFor(sunita.id);
  const people = { owner: owner.id, ravi: ravi.id, sunita: sunita.id, ramesh: ramesh.id };
  // Opening balances are as on the books start: locked once the period lock reaches it.
  const openingsLocked = !!(lock && booksFrom <= lock);

  const L = await ledgers(api);
  await openingBalances(api, L, openingsLocked);
  const sup = await suppliers(api);
  await purchases(api, sup, L);
  await vouchers(api, L, booksFrom);
  await powerLevels(api);
  await sales(api, asRavi, asSunita, people);
  await bankDates(api, L.bank);
  await balanceOpenings(api, L.capital, openingsLocked);
  await portalOrder();

  const tb = await api.books.trialBalance();
  const bs = await api.books.balanceSheet();
  console.log(`Demo books ready. Trial balance Dr ₹${tb.totals.debit} = Cr ₹${tb.totals.credit}; balance sheet ₹${bs.totals.liabilities} = ₹${bs.totals.assets}; difference in opening balances: ${tb.openingDifference ? `₹${tb.openingDifference.debit || tb.openingDifference.credit}` : 'nil'}.`);
}

// ------------------------------------------------------------------ ledgers and opening balances

const LEDGERS = {
  capital: ["Proprietor's Capital A/c", 'CAPITAL'],
  loan: ['Unsecured Loan - Mr. Naresh Bhatt', 'LOANS_LIABILITY'],
  furniture: ['Furniture & Fixtures', 'FIXED_ASSETS'],
  computers: ['Computers & Printers', 'FIXED_ASSETS'],
  vehicle: ['Delivery Two-Wheeler', 'FIXED_ASSETS'],
  deposit: ['Office Rent Deposit', 'DEPOSITS'],
  tds: ['TDS Payable', 'DUTIES_TAXES'],
  payable: ['Expenses Payable', 'CURRENT_LIABILITIES'],
  salaries: ['Salaries & Wages', 'INDIRECT_EXPENSES'],
  rent: ['Office Rent', 'INDIRECT_EXPENSES'],
  electricity: ['Electricity Charges', 'INDIRECT_EXPENSES'],
  internet: ['Internet & Telephone', 'INDIRECT_EXPENSES'],
  bankCharges: ['Bank Charges', 'INDIRECT_EXPENSES'],
  petrol: ['Petrol & Conveyance', 'INDIRECT_EXPENSES'],
  office: ['Office Expenses', 'INDIRECT_EXPENSES'],
  courier: ['Courier Charges', 'INDIRECT_EXPENSES'],
  repairs: ['Repairs & Maintenance', 'INDIRECT_EXPENSES'],
  packing: ['Packing Material', 'INDIRECT_EXPENSES'],
  fees: ['Professional Fees', 'INDIRECT_EXPENSES'],
  depreciation: ['Depreciation', 'INDIRECT_EXPENSES'],
  interest: ['Interest Received', 'INDIRECT_INCOMES'],
} as const;
type Ledgers = Record<keyof typeof LEDGERS | 'bank' | 'cash', string>;

async function ledgers(api: Api): Promise<Ledgers> {
  const sys = await systemLedgerIds(prisma, ['BANK', 'CASH']);
  const out = { bank: sys.get('BANK')!, cash: sys.get('CASH')! } as Ledgers;
  for (const [key, [name, group]] of Object.entries(LEDGERS) as [keyof typeof LEDGERS, readonly [string, string]][]) {
    const hit = await prisma.ledger.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true } });
    out[key] = hit?.id ?? (await api.accounts.ledgers.create({ name, group, openingBalance: 0 })).id;
  }
  return out;
}

async function setOpening(api: Api, id: string, amount: number, onlyIfZero: boolean) {
  const l = await prisma.ledger.findUniqueOrThrow({ where: { id } });
  const cur = round2(Number(l.openingBalance));
  if (cur === round2(amount) || (onlyIfZero && cur !== 0)) return false;
  await api.accounts.ledgers.update({ id, name: l.name, group: l.group, openingBalance: amount, bankAccountNo: l.bankAccountNo, bankIfsc: l.bankIfsc, note: l.note, isActive: l.isActive });
  return true;
}

/** Openings as on the books start (+ Dr, − Cr); the capital is set last, to whatever makes them agree with the opening stock. */
async function openingBalances(api: Api, L: Ledgers, locked: boolean) {
  if (locked) { console.log('Opening balances left alone: the books are locked past the books start date.'); return; }
  const openings: [string, number][] = [
    [L.bank, 475000], [L.cash, 38600], [L.furniture, 240000], [L.computers, 110000], [L.vehicle, 68000], [L.deposit, 150000], [L.loan, -500000],
  ];
  let n = 0;
  for (const [id, amt] of openings) if (await setOpening(api, id, amt, true)) n++;
  if (n) console.log(`Opening balances: ${n} ledger(s) set.`);
}

async function balanceOpenings(api: Api, capitalId: string, locked: boolean) {
  if (locked) return;
  const tb = await api.books.trialBalance();
  const diff = round2(tb.openingLedgerTotal + tb.openingStock);
  if (diff === 0) return;
  const cap = await prisma.ledger.findUniqueOrThrow({ where: { id: capitalId } });
  const opening = round2(Number(cap.openingBalance) - diff);
  await setOpening(api, capitalId, opening, false);
  console.log(`Capital opening ₹${Math.abs(opening)} ${opening < 0 ? 'Cr' : 'Dr'}: openings now agree with the opening stock of ₹${tb.openingStock}.`);
}

// ------------------------------------------------------------------ suppliers, goods received, bills, payments

type Suppliers = { vis: string; clr: string; prc: string; courier: string; aircon: string; packing: string };

async function suppliers(api: Api): Promise<Suppliers> {
  const find = async (prefix: string) => (await prisma.supplier.findFirst({ where: { name: { startsWith: prefix } }, select: { id: true } }))?.id;
  const [vis, clr, prc] = [await find('Visiona'), await find('ClearSight'), await find('Precisa')];
  if (!vis || !clr || !prc) throw new Error('Demo suppliers missing: run pnpm db:seed:demo first.');
  const ensure = async (s: { name: string; addressLine1: string; city: string; pincode: string; contactPerson: string; mobile: string; email: string; paymentTermsDays: number; pan: string }) => {
    const hit = await find(s.name);
    if (hit) return hit;
    const { pan, ...data } = s;
    return (await api.suppliers.create({ ...data, stateCode: '24', gstin: gstin('24', pan) })).id;
  };
  return {
    vis, clr, prc,
    courier: await ensure({ name: 'SwiftLink Couriers', addressLine1: '18 Commerce House, Ashram Road', city: 'Ahmedabad', pincode: '380009', contactPerson: 'Jignesh Parmar', mobile: '9000050001', email: 'billing@swiftlink.example', paymentTermsDays: 15, pan: 'AASFS4471M' }),
    aircon: await ensure({ name: 'CoolAir Services', addressLine1: '5 Shanti Industrial Estate, Naroda', city: 'Ahmedabad', pincode: '382330', contactPerson: 'Imran Shaikh', mobile: '9000050002', email: 'service@coolair.example', paymentTermsDays: 15, pan: 'AAKFC6612K' }),
    packing: await ensure({ name: 'Unipack Packaging Pvt. Ltd.', addressLine1: 'Plot 77, GIDC Vatva', city: 'Ahmedabad', pincode: '382445', contactPerson: 'Nilesh Joshi', mobile: '9000050003', email: 'sales@unipack.example', paymentTermsDays: 30, pan: 'AABCU3305R' }),
  };
}

type GrnLine = { variantId: string; batchNo: string; expiryDate: string | null; serialNos: string[]; qty: number; rate: number };
let serialSeq = 0;

/** A received line for a lens power (serial numbers made up from the batch). */
async function lensLine(code: string, sph: number, cyl: number | null, qty: number, batchNo: string, expiryDays: number): Promise<GrnLine> {
  const v = await prisma.productVariant.findFirst({ where: { product: { code }, powerSph: sph, cylinder: cyl, isActive: true }, include: { product: true } });
  if (!v) throw new Error(`${code} ${sph}/${cyl ?? '-'} not found`);
  const serialNos = Array.from({ length: qty }, () => `${batchNo}${String(++serialSeq).padStart(5, '0')}`);
  return { variantId: v.id, batchNo, expiryDate: addDays(today, expiryDays), serialNos, qty, rate: Number(v.purchaseCost ?? v.product.purchaseCost) };
}
async function itemLine(code: string, qty: number, batchNo: string, expiryDays: number | null): Promise<GrnLine> {
  const v = await prisma.productVariant.findFirst({ where: { product: { code }, isActive: true }, include: { product: true } });
  if (!v) throw new Error(`${code} not found`);
  return { variantId: v.id, batchNo, expiryDate: expiryDays == null ? null : addDays(today, expiryDays), serialNos: [], qty, rate: Number(v.purchaseCost ?? v.product.purchaseCost) };
}

async function receive(api: Api, supplierId: string, invoiceNo: string, n: number, note: string, lines: () => Promise<GrnLine[]>) {
  const hit = await prisma.grn.findFirst({ where: { supplierId, supplierInvoiceNo: invoiceNo }, select: { id: true } });
  if (hit) return hit.id;
  return (await api.inventory.createGrn({ supplierId, date: day(n), supplierInvoiceNo: invoiceNo, supplierInvoiceDate: day(n + 1), note, lines: await lines() })).id;
}

/** The supplier's bill for a GRN, filled in from the GRN the way the bill screen does. */
async function billGrn(api: Api, grnId: string | null | undefined) {
  if (!grnId) return null;
  const draft = await api.accounts.purchaseBills.fromGrn({ grnId });
  if (draft.billed) return draft.billed.id;
  const billDate = draft.billDate < floor ? floor : draft.billDate;
  const r = await api.accounts.purchaseBills.create({
    supplierId: draft.supplier.id, billNo: draft.billNo || `GRN ${draft.grn.number}`, billDate, dueDate: draft.dueDate < billDate ? billDate : draft.dueDate, grnId,
    lines: draft.lines.map((l) => ({ variantId: l.variantId, description: l.description, hsnCode: l.hsnCode, qty: l.qty, unit: l.unit, rate: l.rate, discPct: l.discPct, gstRate: l.gstRate })),
  });
  return r.id;
}

async function expenseBill(api: Api, supplierId: string, billNo: string, n: number, note: string | null, lines: { ledgerId: string; description: string; rate: number; gstRate: number }[]) {
  const hit = await prisma.purchaseBill.findFirst({ where: { supplierId, billNo }, select: { id: true } });
  if (hit) return hit.id;
  return (await api.accounts.purchaseBills.create({ supplierId, billNo, billDate: day(n), note, lines: lines.map((l) => ({ ...l, discPct: 0 })) })).id;
}

const due = async (billId: string) => { const b = await prisma.purchaseBill.findUniqueOrThrow({ where: { id: billId } }); return round2(Number(b.grandTotal) - Number(b.amountPaid)); };

async function paySupplier(api: Api, input: { supplierId: string; n: number; amount: number; mode: 'NEFT_RTGS' | 'UPI' | 'CHEQUE' | 'CASH'; reference: string; note?: string; billId?: string | null }) {
  if (await prisma.supplierPayment.findFirst({ where: { supplierId: input.supplierId, reference: input.reference }, select: { id: true } })) return;
  if (!(input.amount > 0)) return;
  await api.accounts.supplierPayments.create({
    supplierId: input.supplierId, date: day(input.n), amount: input.amount, mode: input.mode, reference: input.reference, note: input.note ?? null,
    autoAllocate: false, allocations: input.billId ? [{ billId: input.billId, amount: input.amount }] : [],
  });
}

async function purchases(api: Api, s: Suppliers, L: Ledgers) {
  // Toric and trifocal lenses from ClearSight, seven weeks ago: several sphere × cylinder combinations, one short-dated batch.
  const clrGrn = await receive(api, s.clr, 'CSO/26-27/0472', 48, 'Toric stock for the winter OT season', async () => [
    await lensLine('OC-T300', 20, 1.5, 2, 'CST3K26A', 980), await lensLine('OC-T300', 21, 1.5, 2, 'CST3K26A', 980), await lensLine('OC-T300', 22, 1.5, 1, 'CST3K26A', 980),
    await lensLine('OC-T300', 20, 3, 1, 'CST3K26B', 980), await lensLine('OC-T300', 21, 3, 2, 'CST3K26B', 980),
    await lensLine('OC-T300', 20.5, 2.25, 3, 'CST3K26C', 1000), await lensLine('OC-T300', 21.5, 2.25, 3, 'CST3K26C', 1000),
    await lensLine('OC-T200', 20, 1.5, 2, 'CST2K26A', 940), await lensLine('OC-T200', 21, 1.5, 2, 'CST2K26A', 940), await lensLine('OC-T200', 20.5, 2.25, 2, 'CST2K26B', 940),
    await lensLine('OC-TV3', 20.5, null, 2, 'CSTVK26A', 900), await lensLine('OC-TV3', 21.5, null, 3, 'CSTVK26S', 85),
  ]);
  // Half powers and short-dated HPMC from Visiona, six weeks ago.
  const visGrn = await receive(api, s.vis, 'VMD/26-27/2954', 40, 'Half powers for the busy range', async () => [
    await lensLine('LV-HA600', 19.5, null, 8, 'HA6K2610A', 900), await lensLine('LV-HA600', 20.5, null, 8, 'HA6K2610A', 900),
    await lensLine('LV-HA600', 21.5, null, 8, 'HA6K2610A', 900), await lensLine('LV-HA600', 22.5, null, 6, 'HA6K2610A', 900),
    await lensLine('LV-HA600P', 20.5, null, 6, 'HA6PK2610', 880), await lensLine('LV-HA600P', 21.5, null, 6, 'HA6PK2610', 880),
    await lensLine('LV-ED50', 20.5, null, 5, 'ED5K2610', 950), await lensLine('LV-ED50', 21.5, null, 5, 'ED5K2610', 950),
    await itemLine('VG-HP2', 30, 'VGHP2608S', 60), await itemLine('VG-BSS500', 30, 'BSS2610', 540),
  ]);
  const visTopUp = await receive(api, s.vis, 'VMD/26-27/3105', 22, 'PMMA lenses for the government camps, OVD top-up', async () => [
    await lensLine('LV-PM100', 19, null, 10, 'PM1K2611', 1200), await lensLine('LV-PM100', 21, null, 10, 'PM1K2611', 1200), await itemLine('VG-SH14', 30, 'VGSH2611', 540),
  ]);
  const visRecent = (await prisma.grn.findFirst({ where: { supplierId: s.vis, supplierInvoiceNo: 'VMD/26-27/3318' }, select: { id: true } }))?.id;
  const prcGrn = (await prisma.grn.findFirst({ where: { supplierId: s.prc, supplierInvoiceNo: 'PSI/1187' }, select: { id: true } }))?.id;

  const clrBill = await billGrn(api, clrGrn); // unpaid and overdue (30-day terms)
  const visBill = await billGrn(api, visGrn); // part paid
  await billGrn(api, visTopUp); // unpaid, not due yet
  await billGrn(api, visRecent); // unpaid, not due yet
  const prcBill = await billGrn(api, prcGrn); // paid in full
  // Arrived today, the supplier's bill to follow: stays under "not billed yet" (the advance below waits for it).
  await receive(api, s.prc, 'PSI/1243', 0, 'Bill to follow by courier', async () => [await itemLine('TX-PC01', 4, 'PC0126K', null), await itemLine('PE-CAN27', 100, 'CAN2611K', 720)]);

  // Courier bill left unpaid (overdue on 15-day terms); AC maintenance paid; packing material not due yet.
  await expenseBill(api, s.courier, 'SLC/26-27/1184', 28, null, [{ ledgerId: L.courier, description: `Courier charges for ${monthName(endOfPrevMonth(day(28)))} (142 consignments)`, rate: 4280, gstRate: 18 }]);
  const airconBill = await expenseBill(api, s.aircon, 'CAS/0921', 25, 'Office and store room ACs', [
    { ledgerId: L.repairs, description: 'Annual maintenance contract, 2 split ACs', rate: 4800, gstRate: 18 },
    { ledgerId: L.repairs, description: 'Gas top-up and compressor relay replaced', rate: 2350, gstRate: 18 },
  ]);
  await expenseBill(api, s.packing, 'UPS/26-27/0562', 10, 'Dispatch packing', [{ ledgerId: L.packing, description: 'Corrugated boxes (3 sizes) and bubble wrap rolls', rate: 3640, gstRate: 18 }]);

  if (prcBill) await paySupplier(api, { supplierId: s.prc, n: 5, amount: await due(prcBill), mode: 'NEFT_RTGS', reference: 'UTR N334261144710', note: 'Bill PSI/1187 in full', billId: prcBill });
  if (visBill) await paySupplier(api, { supplierId: s.vis, n: 20, amount: Math.min(100000, await due(visBill)), mode: 'NEFT_RTGS', reference: 'UTR N327260988135', note: 'Part payment against bill VMD/26-27/2954', billId: visBill });
  await paySupplier(api, { supplierId: s.aircon, n: 18, amount: await due(airconBill), mode: 'UPI', reference: 'UPI 6270 1148 3391', billId: airconBill });
  await paySupplier(api, { supplierId: s.prc, n: 2, amount: 25000, mode: 'NEFT_RTGS', reference: 'UTR N334261200573', note: 'Advance against the order for phaco instruments' });

  // Debit note: one toric lens back to ClearSight, its sterile pouch damaged in transit.
  const reason = 'Sterile pouch damaged in transit';
  if (clrBill && !(await prisma.supplierReturn.count({ where: { supplierId: s.clr, reason } }))) {
    const unit = await prisma.serialUnit.findFirst({ where: { status: 'IN_STOCK', batch: { batchNo: 'CST3K26B', variant: { product: { code: 'OC-T300' }, powerSph: 21 } } }, include: { batch: true } });
    if (unit) await api.inventory.returnToSupplier({ supplierId: s.clr, date: day(42), reason, note: 'Replacement asked for on the next order', lines: [{ variantId: unit.batch.variantId, batchId: unit.batchId, qty: 1, serialNos: [unit.serialNo] }] });
  }
  const n = await prisma.purchaseBill.count({ where: { status: 'ISSUED' } });
  console.log(`Purchases: ${n} supplier bill(s), ${await prisma.supplierPayment.count()} payment(s) to suppliers, ${await prisma.supplierReturn.count()} debit note(s).`);
}

// ------------------------------------------------------------------ hand vouchers

async function vouchers(api: Api, L: Ledgers, booksFrom: string) {
  type Entry = [string, number];
  const made: string[] = [];
  const voucher = async (type: 'PAYMENT' | 'RECEIPT' | 'CONTRA' | 'JOURNAL', date: string, narration: string, entries: Entry[]) => {
    if (await prisma.voucher.findFirst({ where: { sourceType: null, narration }, select: { id: true } })) return;
    await api.accounts.vouchers.create({ type, date, narration, entries: entries.map(([ledgerId, amount]) => ({ ledgerId, amount })) });
    made.push(type);
  };
  const expense = async (date: string, narration: string, ledgerId: string, amount: number, gstRate: number, paidFromId = L.bank) => {
    if (await prisma.voucher.findFirst({ where: { sourceType: null, narration }, select: { id: true } })) return;
    await api.books.recordExpense({ date, paidFromId, narration, lines: [{ ledgerId, amount }], gstRate, interState: false });
    made.push('PAYMENT');
  };
  const pay = (n: number, narration: string, ledgerId: string, amount: number, from = L.bank) => voucher('PAYMENT', day(n), narration, [[ledgerId, amount], [from, -amount]]);

  // Salaries in the first week for the month before; rent at the start of the month; power bills mid-month.
  for (const [n, amt] of [[55, 54500], [25, 56000]] as const) await pay(n, `Staff salaries for ${monthName(endOfPrevMonth(day(n)))} (3 staff), by NEFT`, L.salaries, amt);
  for (const n of [57, 27]) await pay(n, `Office rent for ${monthName(day(n))} (landlord not registered for GST)`, L.rent, 25000);
  for (const [n, amt] of [[48, 4380], [18, 4915]] as const) await pay(n, `Electricity bill for ${monthName(endOfPrevMonth(day(n)))} (consumer no. 30471-882)`, L.electricity, amt);
  for (const n of [40, 10]) await expense(day(n), `Broadband and office phone, ${monthName(day(n))}`, L.internet, 999, 18);
  await expense(day(31), `NEFT / RTGS charges for ${monthName(endOfPrevMonth(day(31)))}`, L.bankCharges, 295, 18);
  // Cash: petty cash drawn, petrol for deliveries, office sundries, the extra cash banked.
  await voucher('CONTRA', day(45), 'Cash withdrawn for petty expenses (self cheque 000231)', [[L.cash, 20000], [L.bank, -20000]]);
  for (const [n, amt] of [[50, 1240], [33, 1460], [9, 1180]] as const) await pay(n, `Petrol for local deliveries, ${tallyDate(day(n))}`, L.petrol, amt, L.cash);
  await pay(44, 'Tea, snacks and stationery for the office', L.office, 680, L.cash);
  await pay(15, 'Printer toner and courier envelopes', L.office, 920, L.cash);
  await voucher('CONTRA', day(14), 'Cash deposited into the bank', [[L.bank, 30000], [L.cash, -30000]]);
  // Receipts: capital brought in, savings interest.
  await voucher('RECEIPT', day(47), 'Capital introduced by the proprietor', [[L.bank, 100000], [L.capital, -100000]]);
  await voucher('RECEIPT', day(30), 'Interest on the savings account credited for the quarter', [[L.bank, 2146], [L.interest, -2146]]);
  // Journals: CA fees with TDS u/s 194J (then the fees and the TDS paid), and depreciation to the last half-year end.
  await voucher('JOURNAL', day(13), 'CA fees for GST returns and books review, TDS u/s 194J @ 10%', [[L.fees, 15000], [L.tds, -1500], [L.payable, -13500]]);
  await pay(12, 'CA fees paid (net of TDS)', L.payable, 13500);
  await pay(6, 'TDS u/s 194J deposited, challan 281', L.tds, 1500);
  const depDate = endOfPrevMonth(day(31));
  const months = (Number(depDate.slice(0, 4)) - Number(booksFrom.slice(0, 4))) * 12 + Number(depDate.slice(5, 7)) - Number(booksFrom.slice(5, 7)) + 1;
  if (months > 0 && depDate >= floor) {
    const dep = (base: number, pct: number) => Math.round((base * pct * months) / 1200);
    const parts: Entry[] = [[L.furniture, -dep(240000, 10)], [L.computers, -dep(110000, 40)], [L.vehicle, -dep(68000, 15)]];
    await voucher('JOURNAL', depDate, `Depreciation for ${months} month(s) to ${tallyDate(depDate)} (WDV: furniture 10%, computers 40%, vehicle 15% a year)`, [[L.depreciation, -parts.reduce((t, [, a]) => t + a, 0)], ...parts]);
  }
  if (made.length) console.log(`Vouchers: ${made.length} entered (${['PAYMENT', 'RECEIPT', 'CONTRA', 'JOURNAL'].map((t) => `${made.filter((m) => m === t).length} ${t.toLowerCase()}`).join(', ')}).`);
}

// ------------------------------------------------------------------ power grid: reorder levels

/**
 * 0 (not kept) for the rare powers at the ends, 2 for the usual range and more for the busy powers (+19 to +23).
 * Torics: the common cylinder over the middle range; the others only around +20 to +22.
 */
const BUSY: Record<string, number> = { 'LV-HA600': 6, 'LV-HA600P': 5, 'LV-PM100': 5, 'LV-ED50': 4, 'OC-TV3': 4, 'OC-BV2': 4, 'OC-T300': 4, 'OC-T200': 4 };
function levelFor(sph: number, cyl: number | null, busy: number) {
  if (cyl == null) return sph < 17 || sph > 25 ? 0 : sph >= 19 && sph <= 23 ? busy : 2;
  if (sph < 19 || sph > 23) return 0;
  if (cyl === 2.25) return sph >= 20 && sph <= 22 ? busy : 2;
  return sph >= 20 && sph <= 22 ? 2 : 0;
}

async function powerLevels(api: Api) {
  let changed = 0;
  for (const p of await prisma.product.findMany({ where: { isLens: true, deletedAt: null }, include: { variants: { where: { deletedAt: null } } }, orderBy: { code: 'asc' } })) {
    const groups = new Map<number, string[]>();
    for (const v of p.variants) {
      if (v.powerSph == null) continue;
      const want = levelFor(Number(v.powerSph), v.cylinder == null ? null : Number(v.cylinder), BUSY[p.code] ?? 4);
      if (v.reorderLevel === want) continue;
      groups.set(want, [...(groups.get(want) ?? []), v.id]);
    }
    for (const [level, variantIds] of groups) changed += (await api.products.setPowerLevels({ productId: p.id, variantIds, level })).updated;
  }
  if (changed) console.log(`Power grid: reorder levels set on ${changed} lens power(s).`);
}

// ------------------------------------------------------------------ today's orders, proformas, receipts, enquiries

/**
 * The n-th power / item of a product with at least `qty` usable units (not expired), lowest power first;
 * when none has that many (stock moved on the demo since), the one with the most.
 */
async function stocked(code: string, qty: number, nth = 0) {
  const bals = await prisma.stockBalance.findMany({
    where: { qty: { gt: 0 }, variant: { isActive: true, product: { code } }, batch: { OR: [{ expiryDate: null }, { expiryDate: { gt: asDate(today) } }] } },
    select: { variantId: true, qty: true, variant: { select: { powerSph: true, cylinder: true } } },
  });
  const byVariant = new Map<string, { qty: number; sph: number; cyl: number }>();
  for (const b of bals) {
    const cur = byVariant.get(b.variantId) ?? { qty: 0, sph: Number(b.variant.powerSph ?? 0), cyl: Number(b.variant.cylinder ?? 0) };
    cur.qty += b.qty;
    byVariant.set(b.variantId, cur);
  }
  const all = [...byVariant.entries()];
  const ok = all.filter(([, v]) => v.qty >= qty).sort((a, b) => a[1].sph - b[1].sph || a[1].cyl - b[1].cyl);
  if (ok.length) return ok[nth % ok.length]![0];
  const most = all.sort((a, b) => b[1].qty - a[1].qty)[0];
  if (most) return most[0];
  const any = await prisma.productVariant.findFirst({ where: { isActive: true, product: { code } }, select: { id: true } });
  if (!any) throw new Error(`${code} not found`);
  return any.id;
}

const fresh = () => ({ OR: [{ expiryDate: null }, { expiryDate: { gt: asDate(today) } }] });

/** Invoice lines for items: serial-tracked ones with in-stock serials of fresh batches; never more than is in stock. */
async function saleLines(items: { variantId: string; qty: number }[]) {
  const out: { variantId: string; qty: number; discPct: number; serialNos?: string[] }[] = [];
  for (const l of items) {
    const v = await prisma.productVariant.findUniqueOrThrow({ where: { id: l.variantId }, select: { product: { select: { trackSerial: true } } } });
    if (v.product.trackSerial) {
      const units = await prisma.serialUnit.findMany({
        where: { status: 'IN_STOCK', batch: { variantId: l.variantId, ...fresh() } },
        orderBy: [{ batch: { expiryDate: 'asc' } }, { serialNo: 'asc' }], take: l.qty, select: { serialNo: true },
      });
      if (units.length) out.push({ variantId: l.variantId, qty: units.length, discPct: 0, serialNos: units.map((u) => u.serialNo) });
    } else {
      const have = (await prisma.stockBalance.aggregate({ where: { variantId: l.variantId, qty: { gt: 0 }, batch: fresh() }, _sum: { qty: true } }))._sum.qty ?? 0;
      if (have > 0) out.push({ variantId: l.variantId, qty: Math.min(l.qty, have), discPct: 0 });
    }
  }
  return out;
}

/** Invoice lines for an order's own lines. */
const invoiceLines = async (orderId: string) => saleLines(await prisma.salesOrderLine.findMany({ where: { orderId }, select: { variantId: true, qty: true } }));

type Then = 'NONE' | 'CONFIRM' | 'HOLD' | 'INVOICE' | 'DISPATCH';

async function sales(api: Api, asRavi: Api, asSunita: Api, who: { owner: string; ravi: string; sunita: string; ramesh: string }) {
  const customers = await prisma.customer.findMany({ select: { id: true, name: true } });
  const cust = (prefix: string) => { const c = customers.find((x) => x.name.startsWith(prefix)); if (!c) throw new Error(`Customer ${prefix} not found`); return c.id; };

  // Equipment and instrument sets sold at the counter over the last five weeks (one paid, one part paid by cheque, one on credit).
  const counter = async (key: string, customer: string, n: number, items: [string, number][], buyersOrderNo: string) => {
    const clientRequestId = `demo-books-inv-${key}`;
    const hit = await prisma.invoice.findUnique({ where: { clientRequestId }, select: { id: true } });
    if (hit) return hit.id;
    const lines = await saleLines(await Promise.all(items.map(async ([code, qty]) => ({ variantId: await stocked(code, qty), qty }))));
    if (!lines.length) return null;
    return (await asRavi.invoices.create({ customerId: cust(customer), date: day(n), clientRequestId, buyersOrderNo, lines })).id;
  };
  const received = async (customer: string, invoiceId: string | null, n: number, amount: (total: number) => number, mode: 'NEFT_RTGS' | 'CHEQUE', reference: string) => {
    if (!invoiceId || (await prisma.payment.findFirst({ where: { reference }, select: { id: true } }))) return;
    const inv = await prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { grandTotal: true, amountPaid: true } });
    const amt = Math.min(round2(amount(Number(inv.grandTotal))), round2(Number(inv.grandTotal) - Number(inv.amountPaid)));
    if (amt > 0) await asRavi.payments.record({ customerId: cust(customer), date: day(n), amount: amt, mode, reference, allocations: [{ invoiceId, amount: amt }] });
  };
  const kera = await counter('equip-netra', 'Netra Jyoti', 34, [['OC-KERA', 1], ['TX-SET12', 1]], 'NJ/2026/0517');
  const ascan = await counter('equip-sankara', 'Sankara', 26, [['OC-ASCAN', 1]], 'SKH/PUR/2611');
  await counter('equip-district', 'District Government', 16, [['TX-SET12', 2], ['TX-INJ01', 2]], 'DGEH/OT/114');
  await received('Netra Jyoti', kera, 20, () => 50000, 'CHEQUE', 'Chq 004602');
  await received('Sankara', ascan, 12, (t) => t, 'NEFT_RTGS', 'UTR N317261127790');

  const specs: { key: string; by: Api; customer: string; doctor?: string; items: [string, number, number?][]; assignedTo: string; surgery?: number; patient?: string; note?: string; then: Then }[] = [
    // Ramesh: one more out for delivery today, one invoiced and waiting to go, one new.
    { key: 'ramesh-out', by: asRavi, customer: 'Drishti', items: [['LV-HA600', 2, 2], ['VG-SH14', 5]], assignedTo: who.ramesh, surgery: 1, patient: 'Mrs. K. Trivedi', note: 'Deliver to the OT stores, 1st floor', then: 'DISPATCH' },
    { key: 'ramesh-invoiced', by: asRavi, customer: 'District Government', items: [['LV-PM100', 5, 3], ['VG-BSS500', 10]], assignedTo: who.ramesh, surgery: 0, note: "For today's afternoon OT list", then: 'INVOICE' },
    { key: 'ramesh-new', by: asRavi, customer: 'ClearView', items: [['LV-HA600P', 2, 1], ['PE-CK22', 10]], assignedTo: who.ramesh, surgery: 3, patient: 'Mr. J. Mistry', then: 'NONE' },
    // Ravi: a trifocal for a surgery in two days, and an order on hold.
    { key: 'ravi-new', by: asRavi, customer: 'Sankara', doctor: 'Dr. Arvind', items: [['OC-TV3', 1, 2]], assignedTo: who.ravi, surgery: 2, patient: 'Mr. V. Rao', then: 'CONFIRM' },
    { key: 'ravi-hold', by: asRavi, customer: 'Dr. Kavita', items: [['LV-HA600', 3, 4], ['PE-SP15', 5]], assignedTo: who.ravi, note: 'Needed for Saturday camp', then: 'HOLD' },
    // Sunita: a surgery today, and a toric invoiced for tomorrow.
    { key: 'sunita-new', by: api, customer: 'Dr. Sameer', items: [['LV-ED50', 1, 1], ['TX-SG01', 1]], assignedTo: who.sunita, surgery: 0, patient: 'Mrs. P. Naik', then: 'NONE' },
    { key: 'sunita-invoiced', by: asRavi, customer: 'Netra Jyoti', doctor: 'Dr. Meera', items: [['OC-T300', 1, 3], ['VG-SH14', 4]], assignedTo: who.sunita, surgery: 1, patient: 'Mr. D. Gokhale', note: 'Axis sheet attached on WhatsApp', then: 'INVOICE' },
  ];
  let made = 0;
  for (const s of specs) {
    const clientRequestId = `demo-books-order-${s.key}`;
    let o = await prisma.salesOrder.findUnique({ where: { clientRequestId }, select: { id: true, status: true } });
    if (!o) {
      const lines = await Promise.all(s.items.map(async ([code, qty, nth]) => ({ variantId: await stocked(code, qty, nth ?? 0), qty })));
      const r = await s.by.orders.create({
        customerId: cust(s.customer), forDoctorId: s.doctor ? cust(s.doctor) : null, lines, assignedToId: s.assignedTo, clientRequestId,
        surgeryDate: s.surgery != null ? addDays(today, s.surgery) : null, patientName: s.patient ?? null, customerNote: s.note ?? null,
      });
      o = { id: r.id, status: 'PLACED' };
      made++;
    }
    if (s.then === 'CONFIRM' && o.status === 'PLACED') await asSunita.orders.setStatus({ id: o.id, status: 'CONFIRMED' });
    if (s.then === 'HOLD' && o.status === 'PLACED') await asSunita.orders.setStatus({ id: o.id, status: 'ON_HOLD', note: 'Overdue bills to be cleared first; part payment received today' });
    if ((s.then === 'INVOICE' || s.then === 'DISPATCH') && !(await prisma.invoice.count({ where: { orderId: o.id, status: 'ISSUED' } }))) {
      const lines = await invoiceLines(o.id);
      if (lines.length) await asRavi.invoices.create({ customerId: cust(s.customer), orderId: o.id, date: today, clientRequestId: `demo-books-inv-${s.key}`, lines });
    }
    if (s.then === 'DISPATCH' && (await prisma.salesOrder.findUniqueOrThrow({ where: { id: o.id }, select: { status: true } })).status === 'PACKED') {
      await asSunita.orders.setStatus({ id: o.id, status: 'DISPATCHED', dispatch: { method: 'OWN_DELIVERY', deliveryPersonId: who.ramesh, vehicleNo: 'GJ06AB1234', dispatchDate: today } });
    }
  }
  if (made) console.log(`Orders: ${made} entered today (deliveries for Ramesh, orders for Ravi and Sunita, surgeries today to 3 days out, one on hold).`);

  // A part payment from the doctor whose order is on hold.
  const ref = 'UPI 4417 2290 6618';
  if (!(await prisma.payment.findFirst({ where: { reference: ref }, select: { id: true } }))) {
    await asRavi.payments.record({ customerId: cust('Dr. Kavita'), date: today, amount: 15000, mode: 'UPI', reference: ref, note: 'Part payment against the overdue bills', autoAllocate: true });
  }

  // Proformas: one sent for a toric order, one accepted and turned into the tax invoice.
  const sentTerms = 'Rates valid for 15 days. Toric lenses supplied with the axis calculation sheet. Delivery within 2 working days of the PO.';
  if (!(await prisma.proforma.count({ where: { terms: sentTerms } }))) {
    const pf = await asRavi.proformas.create({
      customerId: cust('Netra Jyoti'), forDoctorId: cust('Dr. Meera'), date: today, validUntil: addDays(today, 15), terms: sentTerms,
      lines: [{ variantId: await stocked('OC-T300', 1, 1), qty: 2, discPct: 0 }, { variantId: await stocked('OC-T300', 1, 4), qty: 2, discPct: 0 }, { variantId: await stocked('VG-SH14', 10), qty: 10, discPct: 5 }],
    });
    await asRavi.proformas.markSent({ id: pf.id });
  }
  const convTerms = 'OT consumables for the month. Rates valid for 7 days; payment within 15 days of the invoice.';
  let conv = await prisma.proforma.findFirst({ where: { terms: convTerms }, select: { id: true, status: true } });
  if (!conv) {
    const pf = await asRavi.proformas.create({
      customerId: cust('Drishti'), date: day(4), validUntil: addDays(day(4), 7), terms: convTerms,
      lines: [{ variantId: await stocked('VG-BSS500', 10), qty: 10, discPct: 0 }, { variantId: await stocked('PE-KR28', 20), qty: 20, discPct: 0 }, { variantId: await stocked('PE-CAN27', 20), qty: 20, discPct: 0 }],
    });
    await asRavi.proformas.markSent({ id: pf.id });
    conv = { id: pf.id, status: 'SENT' };
  }
  if (conv.status !== 'CONVERTED') await asRavi.proformas.convert({ id: conv.id, date: day(1) });

  await enquiries(api, who.ravi);
}

/** Two website enquiries: one this morning (new, owners alerted), one turned into a customer last week. */
async function enquiries(api: Api, raviId: string) {
  if (await prisma.lead.count({ where: { ip: UA } })) return;
  const { notify } = await import('../src/notify');
  const owners = (await prisma.user.findMany({ where: { role: 'OWNER', isActive: true }, select: { id: true } })).map((u) => u.id);
  const product = async (code: string) => (await prisma.product.findFirst({ where: { code }, select: { id: true } }))?.id;
  const toric = await product('OC-T300');
  await prisma.$transaction(async (tx) => {
    const lead = await tx.lead.create({ data: {
      name: 'Dr. Farah Sheikh', organisation: 'Ankur Eye Care', type: 'CLINIC', mobile: '+919000020005', email: 'ankureyecare@example.com', city: 'Bharuch',
      message: 'We are starting toric IOL surgeries from next month, about 25 a month. Please send rates for toric and preloaded monofocal lenses.',
      productIds: toric ? [toric] : [], status: 'NEW', sourcePath: '/products/OC-T300', ip: UA, createdAt: new Date(Date.now() - 90 * 60_000),
    } });
    await notify(tx, { userIds: owners, title: 'Website enquiry: Ankur Eye Care', body: `Dr. Farah Sheikh, Bharuch · +919000020005: ${lead.message.slice(0, 140)}`, link: `/app/leads?open=${lead.id}` });
  });
  const won = await prisma.lead.create({ data: {
    name: 'Dr. Mehul Parikh', organisation: 'Parikh Netralaya', type: 'HOSPITAL', mobile: '+919000020006', email: 'purchase@parikhnetralaya.example', city: 'Mehsana',
    message: 'Need a regular supplier for hydrophobic IOLs and OT consumables. About 60 cataract surgeries a month.', productIds: [], status: 'CONTACTED',
    notes: 'Visited on Tuesday, rates agreed. Opening the account.', sourcePath: '/contact', ip: UA, createdAt: new Date(Date.now() - 9 * 86_400_000),
  } });
  if (!(await prisma.customer.findFirst({ where: { name: 'Parikh Netralaya' }, select: { id: true } }))) {
    await api.customers.create({
      type: 'HOSPITAL', name: 'Parikh Netralaya', contactPerson: 'Dr. Mehul Parikh', mobile: '+919000020006', email: 'purchase@parikhnetralaya.example', stateCode: '24',
      gstin: gstin('24', 'AAGFP7716D'), drugLicenceNo: 'DL-24-31877', creditLimit: 200000, paymentTermsDays: 30, assignedEmployeeId: raviId, fromLeadId: won.id,
      billingAddress: { line1: '4 Highway Complex, Modhera Road', city: 'Mehsana', pincode: '384002', stateCode: '24' },
    });
  }
  console.log('Enquiries: 1 new today, 1 converted to a customer (Parikh Netralaya).');
}

// ------------------------------------------------------------------ bank reconciliation

/** Bank dates on every bank entry older than a week (cheques clear in three days, transfers next day); the latest stay open. */
async function bankDates(api: Api, bankId: string) {
  const st = await api.accountsSetup.bank.statement({ ledgerId: bankId, show: 'ALL' });
  const cutoff = addDays(today, -7);
  const items = st.rows
    .filter((r) => !r.bankDate && r.date <= cutoff)
    .map((r) => {
      const lag = /chq|cheque/i.test(`${r.reference ?? ''} ${r.narration ?? ''}`) ? 3 : r.vchType === 'Contra' ? 0 : 1;
      const d = addDays(r.date, lag);
      return { entryId: r.entryId, bankDate: d > today ? today : d };
    });
  if (items.length) {
    const r = await api.accountsSetup.bank.reconcile({ items });
    console.log(`Bank reconciliation: ${r.set} entr${r.set === 1 ? 'y' : 'ies'} given a bank date; ${st.rows.length - items.length - st.rows.filter((x) => x.bankDate).length} recent one(s) left to reconcile.`);
  }
}

// ------------------------------------------------------------------ the marker: an order placed by a customer on the portal

async function portalOrder() {
  if (await prisma.salesOrder.count({ where: { clientRequestId: MARKER } })) return;
  const login = await prisma.user.findFirst({ where: { role: 'CUSTOMER', isActive: true, customer: { name: { startsWith: 'Drishti' } } }, select: { id: true } });
  const owner = await prisma.user.findFirstOrThrow({ where: { role: 'OWNER', isActive: true }, orderBy: { createdAt: 'asc' } });
  const lines = [{ variantId: await stocked('LV-HA600', 2, 5), qty: 2 }, { variantId: await stocked('PE-SP15', 5), qty: 5 }];
  const order = { clientRequestId: MARKER, surgeryDate: addDays(today, 3), patientName: 'Mr. N. Shah', customerNote: 'Please deliver before 10 am', lines };
  if (login) {
    const portal = await callerFor(login.id);
    await portal.portal.placeOrder(order);
  } else {
    // No portal login for the clinic (an older demo): enter it at the counter, still not assigned.
    const api = await callerFor(owner.id);
    await api.orders.create({ ...order, customerId: (await prisma.customer.findFirstOrThrow({ where: { name: { startsWith: 'Drishti' } } })).id, assignedToId: null });
  }
  console.log('Portal: 1 order placed by Drishti Eye Care Clinic, not assigned yet.');
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => {
    await prisma.session.deleteMany({ where: { userAgent: UA } }).catch(() => undefined);
    await prisma.$disconnect();
  });
