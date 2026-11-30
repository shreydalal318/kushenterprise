import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ExcelJS from 'exceljs';
import { addDays, gstinCheckChar, istDateString, round2 } from '@kush/core';
import { prisma } from '@kush/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  decodeText, guessBillColumns, guessGroup, guessLedgerColumns, parseAmount, parseDate, parseTallyMasters, parseTallyTrialBalance, reservedGroup, tallyAmount,
} from '../src/services/accounts/import-parse';
import { postReceipt } from '../src/services/accounts/posting';
import { looksLikeOurNumber } from '../src/services/accounts/tally-import';
import { renderStatementHtml } from '../src/services/sales/documents';
import { customerLedger } from '../src/services/sales/ledger';
import { callerFor, makeUser, tag } from './helpers';

const today = istDateString();
const T = tag();
const BOOKS_FROM = '2026-04-01';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const randomLetters = (n: number) => Array.from({ length: n }, () => LETTERS[Math.floor(Math.random() * 26)]).join('');
/** A valid GSTIN (checksum included) that no earlier run used. */
function gstin(state = '24') {
  const first14 = `${state}${randomLetters(5)}${String(Math.floor(Math.random() * 9000) + 1000)}${randomLetters(1)}1Z`;
  return first14 + gstinCheckChar(first14);
}
const G = { CITY: gstin(), SUNRISE: gstin(), SHREE: gstin(), AAROGYA: gstin() };
const fixture = (name: string) => readFileSync(resolve(import.meta.dirname, 'fixtures', name), 'utf8')
  .replaceAll('{{T}}', T).replaceAll('{{GSTIN_CITY}}', G.CITY).replaceAll('{{GSTIN_SUNRISE}}', G.SUNRISE).replaceAll('{{GSTIN_SHREE}}', G.SHREE).replaceAll('{{GSTIN_AAROGYA}}', G.AAROGYA);
const file = (content: string | Buffer, fileName: string) => ({ fileName, base64: Buffer.from(content).toString('base64') });
const masters = () => fixture('tally-masters.xml');

let owner: Awaited<ReturnType<typeof makeUser>>;
let accountant: Awaited<ReturnType<typeof makeUser>>; // VIEW + MANAGE accounts
let viewer: Awaited<ReturnType<typeof makeUser>>; // VIEW accounts only
const api = async (u = owner) => (await callerFor(u.id)).api;
const ledgerNamed = (name: string) => prisma.ledger.findFirst({ where: { name } });
let saved: { booksFrom: Date | null; booksLockedUntil: Date | null };
let sunriseId: string;
let visionId: string;

beforeAll(async () => {
  for (const s of [{ code: '24', name: 'Gujarat', shortCode: 'GJ' }, { code: '27', name: 'Maharashtra', shortCode: 'MH' }]) await prisma.state.upsert({ where: { code: s.code }, create: s, update: {} });
  owner = await makeUser('OWNER');
  accountant = await makeUser('EMPLOYEE', { permissions: ['VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS'] });
  viewer = await makeUser('EMPLOYEE', { permissions: ['VIEW_ACCOUNTS'] });
  const a = await api();
  const s = await a.settings.get();
  await a.settings.updateCompany({ legalName: s.legalName, addressLine1: '1 Test Rd', addressLine2: '', city: 'Ahmedabad', pincode: '380001', stateCode: '24', phone: '', email: '', gstin: '[GSTIN]', pan: '[PAN]', drugLicenceNo: 'DL-1', jurisdictionCity: 'Ahmedabad' });
  const cs = await prisma.companySettings.findUniqueOrThrow({ where: { id: 'company' } });
  saved = { booksFrom: cs.booksFrom, booksLockedUntil: cs.booksLockedUntil };
  await prisma.companySettings.update({ where: { id: 'company' }, data: { booksFrom: new Date(`${BOOKS_FROM}T00:00:00Z`), booksLockedUntil: null } });
  // Customers already in the app: one with the same GSTIN as in Tally (different name), one with the same name.
  sunriseId = (await a.customers.create({ type: 'HOSPITAL', name: `Sunrise Hospital Pvt Ltd ${T}`, gstin: G.SUNRISE, stateCode: '24', paymentTermsDays: 30, billingAddress: { line1: 'Ring Road', city: 'Surat', pincode: '395001', stateCode: '24' } })).id;
  visionId = (await a.customers.create({ type: 'CLINIC', name: `Vision Care Centre ${T}`, stateCode: '24', paymentTermsDays: 30, billingAddress: { line1: 'MG Road', city: 'Rajkot', pincode: '360001', stateCode: '24' } })).id;
});

afterAll(async () => {
  // Leave the shared test database as it was for the other test files.
  await prisma.companySettings.update({ where: { id: 'company' }, data: { booksLockedUntil: null, booksFrom: saved?.booksFrom ?? null } });
});

describe('reading what Tally, Marg and Busy export', () => {
  it('reads amounts with Tally signs, Dr/Cr words, commas and brackets', () => {
    expect(tallyAmount('-25000.00')).toBe(25000); // Tally: negative = Debit
    expect(tallyAmount('5000.00')).toBe(-5000); // positive = Credit
    expect(tallyAmount('1,25,000.00 Dr')).toBe(125000);
    expect(tallyAmount('300 Cr')).toBe(-300);
    expect(tallyAmount('')).toBe(0);
    expect(parseAmount('(1,200.50)')).toEqual({ value: 1200.5, side: null, negative: true });
    expect(parseAmount('₹ 12,500.00Dr')).toEqual({ value: 12500, side: 'Dr', negative: false });
    expect(parseAmount('abc')).toBeNull();
  });

  it('reads dates as Tally, Marg and Excel write them', () => {
    expect(parseDate('20260331')).toBe('2026-03-31');
    expect(parseDate('31-03-2026')).toBe('2026-03-31');
    expect(parseDate('31/03/26')).toBe('2026-03-31');
    expect(parseDate('1-Apr-25')).toBe('2025-04-01');
    expect(parseDate('10 March 2026')).toBe('2026-03-10');
    expect(parseDate('46112')).toBe('2026-03-31'); // Excel serial
    expect(parseDate('2026-03-31')).toBe('2026-03-31');
    expect(parseDate('31-02-2026')).toBeNull();
  });

  it('maps Tally groups to ours, walking nested user groups up to the reserved head', () => {
    const book = parseTallyMasters(masters());
    const by = (n: string) => book.ledgers.find((l) => l.name === `${n} ${T}`)!;
    expect(by('City Eye Hospital')).toMatchObject({ groupKey: 'SUNDRY_DEBTORS', groupPath: [`Ahmedabad Hospitals ${T}`, `Hospitals ${T}`, 'Sundry Debtors'], opening: 47200 });
    expect(by('Laptop')).toMatchObject({ groupKey: 'FIXED_ASSETS', opening: 60000 });
    expect(by('Alcon Labs India')).toMatchObject({ groupKey: 'SUNDRY_CREDITORS', opening: -88500, state: 'Maharashtra', city: 'Mumbai', pincode: '400069' });
    expect(by('Capital Account - Kush Shah')).toMatchObject({ groupKey: 'CAPITAL', opening: -199900 });
    expect(by('Partner Current A/c - Ravi')).toMatchObject({ groupKey: null, askGroup: `Partners Accounts ${T}` });
    expect(book.ledgers.find((l) => l.name === 'Cash')).toMatchObject({ groupKey: 'CASH_IN_HAND', opening: 25000 });
    // Bill-wise openings keep Tally's sign flipped to ours: bills Dr, the advance Cr.
    expect(by('City Eye Hospital').bills.map((b) => [b.ref, b.date, b.amount, b.creditDays])).toEqual([['INV/101', '2026-02-15', 23600, 30], ['INV/115', '2026-03-10', 29600, 30], ['ADV/1', '2026-03-28', -6000, null]]);
    expect(by('City Eye Hospital')).toMatchObject({ gstin: G.CITY, state: 'Gujarat', city: 'Ahmedabad', mobile: '98250 12345', creditDays: 30 });
    // TallyPrime 3 layout: address and GST under LEDMAILINGDETAILS / LEDGSTREGDETAILS.
    expect(by('Dr. Mehta Eye Clinic')).toMatchObject({ addressLines: ['3rd Floor, Shivalik Plaza', 'Station Road, Vadodara'], pincode: '390001', state: 'Gujarat', creditDays: 15 });
    expect(by('Sunrise Hospital').gstin).toBe(G.SUNRISE);
    // The whole file balances.
    expect(round2(book.ledgers.reduce((t, l) => t + l.opening, 0))).toBe(0);
  });

  it('reads Tally’s UTF-16 export the same way', () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(masters(), 'utf16le')]);
    expect(parseTallyMasters(decodeText(utf16)).ledgers.length).toBe(parseTallyMasters(masters()).ledgers.length);
  });

  it('knows Tally, Marg and Busy group names and guesses the rest', () => {
    expect(reservedGroup('Bank OD A/c')).toBe('LOANS_LIABILITY');
    expect(reservedGroup('Reserves & Surplus')).toBe('CAPITAL');
    expect(reservedGroup('Unsecured Loans')).toBe('LOANS_LIABILITY');
    expect(reservedGroup('Expenses (Indirect/Admn.)')).toBe('INDIRECT_EXPENSES');
    expect(reservedGroup('Duties & Taxes')).toBe('DUTIES_TAXES');
    expect(reservedGroup('Hospitals')).toBeNull();
    expect(guessGroup('Debtors - Surat')).toBe('SUNDRY_DEBTORS');
    expect(guessGroup('Partners Accounts')).toBe('CAPITAL');
  });

  it('guesses columns from Tally, Marg and Busy headers', () => {
    expect(guessLedgerColumns(['S.No.', 'Party Name', 'Station', 'State', 'GST No', 'Mobile No', 'Op. Balance', 'Dr/Cr'])).toMatchObject({ name: 1, city: 2, state: 3, gstin: 4, mobile: 5, amount: 6, drCr: 7 });
    expect(guessLedgerColumns(['Particulars', 'Debit', 'Credit'])).toMatchObject({ name: 0, debit: 1, credit: 2 });
    expect(guessLedgerColumns(['Ledger Name', 'Under', 'Opening Balance', 'Credit Days'])).toMatchObject({ name: 0, group: 1, amount: 2, creditDays: 3 });
    expect(guessBillColumns(['Date', 'Ref. No.', "Party's Name", 'Pending Amount', 'Due on', 'Overdue by days'])).toMatchObject({ date: 0, ref: 1, party: 2, pending: 3, dueDate: 4 });
    expect(guessBillColumns(['Party Name', 'Bill No', 'Bill Date', 'Bill Amount', 'Balance', 'Dr/Cr', 'Due Date'])).toMatchObject({ party: 0, ref: 1, date: 2, billAmount: 3, pending: 4, drCr: 5, dueDate: 6 });
  });

  it('reads Tally’s trial balance XML, debits negative', () => {
    const rows = parseTallyTrialBalance(fixture('tally-trial-balance.xml'));
    expect(rows.find((r) => r.name === `Laptop ${T}`)?.amount).toBe(65000);
    expect(rows.find((r) => r.name === `Alcon Labs India ${T}`)?.amount).toBe(-88500);
  });

  it('spots references written like our own invoice numbers', () => {
    expect(looksLikeOurNumber('KE/2025-26/0042', ['KE/'])).toBe(true);
    expect(looksLikeOurNumber('ke/2026-27/7', ['KE/'])).toBe(true);
    expect(looksLikeOurNumber('INV/101', ['KE/'])).toBe(false);
    expect(looksLikeOurNumber('KE/PI/2026-27/0001', ['KE/'])).toBe(false);
  });
});

describe('Tally XML import', () => {
  const input = (decisions: Record<string, unknown> = {}, content = masters()) => ({ source: 'TALLY_XML' as const, file: file(content, 'Masters.xml'), decisions: decisions as never });
  const groupMap = () => ({ [`Partners Accounts ${T}`]: 'CAPITAL' });

  it('previews: asks about unknown groups, matches parties and the app’s own ledgers, checks bills', async () => {
    const a = await api();
    const first = await a.accountsSetup.previewImport(input());
    expect(first.errors.join(' ')).toContain(`Partners Accounts ${T}`);
    expect(first.unknownGroups).toEqual([expect.objectContaining({ name: `Partners Accounts ${T}`, ledgers: 1, suggestion: 'CAPITAL' })]);

    const p = await a.accountsSetup.previewImport(input({ groupMap: groupMap() }));
    expect(p.errors).toEqual([]);
    const row = (n: string) => p.ledgers.find((l) => l.name === n || l.name === `${n} ${T}`)!;
    expect(row('Cash').match).toMatchObject({ kind: 'SYSTEM', systemKey: 'CASH' });
    expect(row('CGST Input').match).toMatchObject({ kind: 'SYSTEM', by: 'ALIAS', systemKey: 'INPUT_CGST' });
    expect(row('Output CGST').match.systemKey).toBe('OUTPUT_CGST');
    expect(row('Sunrise Hospital').match).toMatchObject({ kind: 'CUSTOMER', by: 'GSTIN', partyId: sunriseId });
    expect(row('Vision Care Centre').match).toMatchObject({ kind: 'CUSTOMER', by: 'NAME', partyId: visionId });
    expect(row('City Eye Hospital').match.kind).toBe('NEW_CUSTOMER');
    expect(row('Alcon Labs India').match.kind).toBe('NEW_SUPPLIER');
    expect(row('Partner Current A/c - Ravi')).toMatchObject({ group: 'CAPITAL', opening: -20000 });
    // Bill-wise: City Eye's bills (with its advance) add up; Dr. Mehta's leave ₹2,000 on account.
    expect(row('City Eye Hospital')).toMatchObject({ billsTotal: 47200, onAccount: 0, billsMatch: true });
    expect(row('City Eye Hospital').bills!.map((b) => [b.ref, b.kind, b.dueDate])).toEqual([['INV/101', 'BILL', '2026-03-17'], ['INV/115', 'BILL', '2026-04-09'], ['ADV/1', 'ON_ACCOUNT', '2026-04-27']]);
    expect(row('Dr. Mehta Eye Clinic')).toMatchObject({ billsTotal: 8000, onAccount: 2000, billsMatch: false });
    expect(row('Dr. Mehta Eye Clinic').warnings.join(' ')).toMatch(/stays on account/);
    expect(p.totals.partiesNotAddingUp).toBe(1);
    // Books start 1 April: income / expense balances go into Profit & Loss A/c.
    expect(p.pnl).toMatchObject({ mode: 'CLOSE', net: 1500, ledgers: 1 });
    expect(row('Discount Allowed').opening).toBe(0);
    // The file's openings net to zero.
    expect(p.totals).toMatchObject({ fileDebit: 313400, fileCredit: 313400, fileDifference: 0, customersNew: 2, suppliersNew: 1, partiesMatched: 2, bills: 6 });
  });

  it('imports in one go: ledgers with Dr/Cr openings, new customers and suppliers, opening bills never posted', async () => {
    const a = await api();
    const r = await a.accountsSetup.runImport(input({ groupMap: groupMap() }));
    expect(r).toMatchObject({ customersCreated: 2, suppliersCreated: 1, billsCreated: 6, billsUpdated: 0, billsRemoved: 0 });
    // Signs: Tally negative (Dr) → positive here.
    expect(Number((await ledgerNamed(`Capital Account - Kush Shah ${T}`))!.openingBalance)).toBe(-199900);
    expect(await ledgerNamed(`Laptop ${T}`)).toMatchObject({ group: 'FIXED_ASSETS' });
    expect(Number((await ledgerNamed(`Laptop ${T}`))!.openingBalance)).toBe(60000);
    expect(Number((await prisma.ledger.findUniqueOrThrow({ where: { systemKey: 'CASH' } })).openingBalance)).toBe(25000);
    expect(Number((await prisma.ledger.findUniqueOrThrow({ where: { systemKey: 'INPUT_CGST' } })).openingBalance)).toBe(2000);
    expect(Number((await prisma.ledger.findUniqueOrThrow({ where: { systemKey: 'OUTPUT_CGST' } })).openingBalance)).toBe(-5000);
    expect(Number((await ledgerNamed(`Partner Current A/c - Ravi ${T}`))!.openingBalance)).toBe(-20000);
    expect(Number((await ledgerNamed('Profit & Loss A/c'))!.openingBalance)).toBe(1500);
    const bank = (await ledgerNamed(`HDFC Bank A/c 50100 ${T}`))!;
    expect(bank).toMatchObject({ group: 'BANK_ACCOUNTS', bankIfsc: 'HDFC0000123', bankAccountNo: '50100123456789' });
    expect(Number(bank.openingBalance)).toBe(150000);

    // The new customer, with what Tally gave.
    const city = await prisma.customer.findFirstOrThrow({ where: { name: `City Eye Hospital ${T}` }, include: { addresses: true, ledger: true } });
    expect(city).toMatchObject({ type: 'HOSPITAL', gstin: G.CITY, stateCode: '24', paymentTermsDays: 30, mobile: '+919825012345', email: 'accounts@cityeye.in', contactPerson: 'Mr. Patel' });
    expect(city.addresses[0]).toMatchObject({ kind: 'BILLING', line1: '12, Ashram Road', city: 'Ahmedabad', pincode: '380009' });
    expect(Number(city.ledger!.openingBalance)).toBe(47200);
    expect((await prisma.customer.findFirstOrThrow({ where: { name: `Dr. Mehta Eye Clinic ${T}` } })).type).toBe('DOCTOR');
    // Matched customers keep their own name; their ledger gets Tally's opening.
    expect(Number((await prisma.ledger.findUniqueOrThrow({ where: { customerId: sunriseId } })).openingBalance)).toBe(11800);
    const alcon = await prisma.supplier.findFirstOrThrow({ where: { name: `Alcon Labs India ${T}` }, include: { ledger: true } });
    expect(alcon).toMatchObject({ stateCode: '27', city: 'Mumbai', pincode: '400069' });
    expect(Number(alcon.ledger!.openingBalance)).toBe(-88500);

    // Opening bills: Invoice / PurchaseBill rows with isOpening, no lines, never a voucher.
    const inv = await prisma.invoice.findMany({ where: { customerId: city.id }, orderBy: { date: 'asc' }, include: { lines: true } });
    expect(inv.every((i) => i.number === i.referenceNo || i.number === `${i.referenceNo} (${city.code})`)).toBe(true); // suffixed only if an earlier run took the number
    expect(inv.map((i) => [i.referenceNo, i.referenceNo, i.isOpening, Number(i.grandTotal), i.date.toISOString().slice(0, 10), i.dueDate.toISOString().slice(0, 10), i.lines.length])).toEqual([
      ['INV/101', 'INV/101', true, 23600, '2026-02-15', '2026-03-17', 0], ['INV/115', 'INV/115', true, 29600, '2026-03-10', '2026-04-09', 0],
    ]);
    expect(await prisma.voucher.count({ where: { sourceType: 'Invoice', sourceId: { in: inv.map((i) => i.id) } } })).toBe(0);
    // A Tally reference written like our own series is suffixed, so our next invoice can never collide.
    const sun = await prisma.invoice.findFirstOrThrow({ where: { customerId: sunriseId, isOpening: true } });
    expect(sun.number).toBe(`KE/2025-26/0042 (${(await prisma.customer.findUniqueOrThrow({ where: { id: sunriseId } })).code})`);
    expect((await prisma.invoice.findFirstOrThrow({ where: { customerId: visionId, isOpening: true } })).dueDate.toISOString().slice(0, 10)).toBe('2026-04-24');
    const pb = await prisma.purchaseBill.findFirstOrThrow({ where: { supplierId: alcon.id } });
    expect(pb).toMatchObject({ isOpening: true, billNo: 'AL/2025/778', status: 'ISSUED' });
    expect([Number(pb.grandTotal), pb.dueDate.toISOString().slice(0, 10)]).toEqual([88500, '2026-05-04']);
    expect(await prisma.voucher.count({ where: { sourceType: 'PurchaseBill', sourceId: pb.id } })).toBe(0);

    const log = await prisma.activityLog.findFirstOrThrow({ where: { action: 'accounts.import', actorId: owner.id }, orderBy: { createdAt: 'desc' } });
    expect(log.summary).toContain('Masters.xml');
    expect((log.after as { openings: Record<string, number> }).openings[`Laptop ${T}`]).toBe(60000);
  });

  it('is idempotent: importing the same file again changes nothing and duplicates nothing', async () => {
    const a = await api();
    const counts = async () => ({ ledgers: await prisma.ledger.count(), customers: await prisma.customer.count(), suppliers: await prisma.supplier.count(), invoices: await prisma.invoice.count(), bills: await prisma.purchaseBill.count() });
    const before = await counts();
    const p = await a.accountsSetup.previewImport(input({ groupMap: groupMap() }));
    expect(p.totals).toMatchObject({ create: 0, update: 0, customersNew: 0, suppliersNew: 0 });
    expect(p.ledgers.find((l) => l.name === `City Eye Hospital ${T}`)!.match).toMatchObject({ kind: 'CUSTOMER', by: 'GSTIN' });
    const r = await a.accountsSetup.runImport(input({ groupMap: groupMap() }));
    expect(r).toMatchObject({ ledgersCreated: 0, ledgersUpdated: 0, customersCreated: 0, suppliersCreated: 0, billsCreated: 0, billsUpdated: 0, billsRemoved: 0 });
    expect(await counts()).toEqual(before);
  });

  it('reads the customer ledger from the books: Tally opening, receipts against opening bills, journals', async () => {
    const a = await api();
    const city = await prisma.customer.findFirstOrThrow({ where: { name: `City Eye Hospital ${T}` } });
    const inv101 = await prisma.invoice.findFirstOrThrow({ where: { customerId: city.id, referenceNo: 'INV/101' } });
    let led = await customerLedger(prisma, city.id);
    expect(led).toMatchObject({ opening: 47200, closing: 47200, outstanding: 47200, totalDue: 53200, onAccount: 6000, rows: [] });
    const bare = (n: string) => n.replace(/ \(CUST-\d+\)$/, '');
    expect(led.openInvoices.map((i) => [bare(i.number), i.isOpening, i.due])).toEqual([['INV/101', true, 23600], ['INV/115', true, 29600]]);
    expect(led.ageing['90+']).toBe(53200);

    await a.payments.record({ customerId: city.id, date: today, amount: 1000, mode: 'NEFT_RTGS', reference: 'UTR-OB', allocations: [{ invoiceId: inv101.id, amount: 1000 }] });
    const disc = (await ledgerNamed(`Discount Allowed ${T}`))!;
    const party = (await prisma.ledger.findUniqueOrThrow({ where: { customerId: city.id } }));
    await a.accounts.vouchers.create({ type: 'JOURNAL', date: today, narration: 'Rate difference', entries: [{ ledgerId: disc.id, amount: 500 }, { ledgerId: party.id, amount: -500 }] });
    led = await customerLedger(prisma, city.id);
    expect(led.closing).toBe(45700);
    expect(led.outstanding).toBe(45700);
    const j = led.rows.find((r) => r.type === 'JOURNAL')!;
    expect(j).toMatchObject({ credit: 500, debit: 0, other: { ledger: disc.name, debit: false, vchType: 'Journal' }, narration: 'Rate difference' });
    expect(led.rows.find((r) => r.type === 'PAYMENT')).toMatchObject({ credit: 1000, mode: 'NEFT_RTGS' });
    expect(led.openInvoices.find((i) => bare(i.number) === 'INV/101')!.due).toBe(22600);
    // Statement and the staff screen show the same; the journal reads "By <ledger>".
    const { html } = await renderStatementHtml(prisma, city.id);
    expect(html).toContain(`By ${disc.name}`);
    const staff = await a.ledger.customer({ customerId: city.id });
    expect(staff.outstanding).toBe(45700);
    // The opening bill can't be cancelled or credited like a normal invoice.
    await expect(a.invoices.cancel({ id: inv101.id, reason: 'Testing opening bill' })).rejects.toThrow(/opening balance bill/);
  });

  it('re-importing a changed file updates bills, removes ones gone from Tally, keeps any with receipts', async () => {
    const a = await api();
    const changed = masters().replace('<NAME>INV/101</NAME>', '<NAME>INV/101-R</NAME>').replace('<NAME>MC/9</NAME>', '<NAME>MC/10</NAME>').replace('<OPENINGBALANCE>-29600.00</OPENINGBALANCE>', '<OPENINGBALANCE>-30000.00</OPENINGBALANCE>');
    const p = await a.accountsSetup.previewImport(input({ groupMap: groupMap() }, changed));
    const city = p.ledgers.find((l) => l.name === `City Eye Hospital ${T}`)!;
    expect(city.removedBills).toEqual([expect.objectContaining({ ref: 'INV/101', blocked: true })]);
    const r = await a.accountsSetup.runImport(input({ groupMap: groupMap() }, changed));
    expect(r).toMatchObject({ billsCreated: 2, billsUpdated: 1, billsRemoved: 1, billsKept: 1 });
    const cityId = (await prisma.customer.findFirstOrThrow({ where: { name: `City Eye Hospital ${T}` } })).id;
    const refs = (await prisma.invoice.findMany({ where: { customerId: cityId, isOpening: true }, orderBy: { number: 'asc' } })).map((i) => [i.referenceNo, Number(i.grandTotal)]);
    expect(refs).toEqual([['INV/101', 23600], ['INV/101-R', 23600], ['INV/115', 30000]]);
    const mehta = await prisma.customer.findFirstOrThrow({ where: { name: `Dr. Mehta Eye Clinic ${T}` } });
    expect((await prisma.invoice.findMany({ where: { customerId: mehta.id } })).map((i) => i.referenceNo)).toEqual(['MC/10']);
  });

  it('lets an unmatched party be linked to an existing customer or kept as a plain ledger', async () => {
    const a = await api();
    const t2 = tag();
    const linkTo = (await a.customers.create({ type: 'CLINIC', name: `Netra Clinic ${t2}`, stateCode: '24', paymentTermsDays: 30, billingAddress: { line1: 'x', city: 'Surat', pincode: '395001', stateCode: '24' } })).id;
    const xml = `<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>
      <TALLYMESSAGE><LEDGER NAME="Netra Eye Clinic ${t2}"><PARENT>Sundry Debtors</PARENT><OPENINGBALANCE>-1000.00</OPENINGBALANCE></LEDGER></TALLYMESSAGE>
      <TALLYMESSAGE><LEDGER NAME="Misc Party ${t2}"><PARENT>Sundry Debtors</PARENT><OPENINGBALANCE>-250.00</OPENINGBALANCE></LEDGER></TALLYMESSAGE>
      <TALLYMESSAGE><LEDGER NAME="Suspense ${t2}"><PARENT>Suspense A/c</PARENT><OPENINGBALANCE>1250.00</OPENINGBALANCE></LEDGER></TALLYMESSAGE>
    </REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
    const p = await a.accountsSetup.previewImport({ source: 'TALLY_XML', file: file(xml, 'm.xml'), decisions: {} as never });
    expect(p.ledgers.find((l) => l.name === `Netra Eye Clinic ${t2}`)!.party!.candidates.map((c) => c.id)).toContain(linkTo);
    const decisions = { parties: { [`Netra Eye Clinic ${t2}`]: { action: 'LINK', id: linkTo }, [`Misc Party ${t2}`]: { action: 'LEDGER_ONLY' } } };
    const r = await a.accountsSetup.runImport({ source: 'TALLY_XML', file: file(xml, 'm.xml'), decisions: decisions as never });
    expect(r.customersCreated).toBe(0);
    expect(Number((await prisma.ledger.findUniqueOrThrow({ where: { customerId: linkTo } })).openingBalance)).toBe(1000);
    expect(await ledgerNamed(`Misc Party ${t2}`)).toMatchObject({ group: 'SUNDRY_DEBTORS', customerId: null });
  });

  it('is owner only', async () => {
    await expect((await api(accountant)).accountsSetup.previewImport(input())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect((await api(accountant)).accountsSetup.setLock({ date: null })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('Marg / Busy Excel import through a column mapping', () => {
  it('reads the sheet, guesses the header row and columns, imports party openings with a Dr/Cr column', async () => {
    const a = await api();
    const csv = fixture('marg-party-list.csv');
    const sheet = await a.accountsSetup.readSheet({ file: file(csv, 'PartyList.csv') });
    const s = sheet.sheets[0]!;
    expect(s.rows[s.ledgers.headerRow - 1]).toContain('Party Name');
    const c = s.ledgers.columns;
    expect([c.name, c.city, c.gstin, c.mobile, c.amount, c.drCr].every((x) => x != null)).toBe(true);
    const mapping = { headerRow: s.ledgers.headerRow, columns: c, defaultGroup: 'SUNDRY_DEBTORS', plainAmount: 'AUTO' as const };
    const req = { source: 'SHEET_LEDGERS' as const, file: file(csv, 'PartyList.csv'), ledgerMapping: mapping, decisions: {} as never };
    const p = await a.accountsSetup.previewImport(req);
    expect(p.errors).toEqual([]);
    expect(p.ledgers.map((l) => [l.name, l.opening, l.group])).toEqual([
      [`Shree Optics ${T}`, 12500, 'SUNDRY_DEBTORS'], [`Nayan Eye Care ${T}`, 4300, 'SUNDRY_DEBTORS'], [`Lens World Distributors ${T}`, -7800, 'SUNDRY_DEBTORS'], [`Aarogya Hospital ${T}`, 3540, 'SUNDRY_DEBTORS'],
    ]);
    const r = await a.accountsSetup.runImport(req);
    expect(r.customersCreated).toBe(4);
    const shree = await prisma.customer.findFirstOrThrow({ where: { name: `Shree Optics ${T}` }, include: { addresses: true, ledger: true } });
    expect(shree).toMatchObject({ gstin: G.SHREE, mobile: '+919876543210', stateCode: '24' });
    expect(shree.addresses[0]!.city).toBe('Surat');
    expect(Number(shree.ledger!.openingBalance)).toBe(12500);
    expect((await prisma.customer.findFirstOrThrow({ where: { name: `Lens World Distributors ${T}` } })).stateCode).toBe('27');
    // Again: nothing new, and the mapping is remembered for the next file.
    expect((await a.accountsSetup.runImport(req))).toMatchObject({ ledgersCreated: 0, customersCreated: 0 });
    expect((await a.accountsSetup.readSheet({ file: file(csv, 'PartyList.csv') })).sheets[0]!.ledgers.remembered).toBe(true);
  });

  it('imports bill-wise outstanding (party carried down, dd-mm-yyyy and d-Mmm-yy dates) as opening bills', async () => {
    const a = await api();
    const csv = fixture('marg-outstanding.csv');
    const s = (await a.accountsSetup.readSheet({ file: file(csv, 'Outstanding.csv') })).sheets[0]!;
    const mapping = { headerRow: s.bills.headerRow, columns: s.bills.columns, side: 'RECEIVABLE' as const };
    const req = { source: 'SHEET_BILLS' as const, file: file(csv, 'Outstanding.csv'), billMapping: mapping, decisions: {} as never };
    const p = await a.accountsSetup.previewImport(req);
    expect(p.errors).toEqual([]);
    const shree = p.ledgers.find((l) => l.name === `Shree Optics ${T}`)!;
    expect(shree.bills!.map((b) => [b.ref, b.date, b.dueDate, b.amount])).toEqual([['SO/1201', '2026-02-15', '2026-03-17', 7500], ['SO/1250', '2026-03-05', '2026-04-04', 5000]]);
    expect(shree).toMatchObject({ billsMatch: true, opening: null }); // the opening from the party list stays
    expect(p.ledgers.find((l) => l.name === `New Vision Clinic ${T}`)).toMatchObject({ opening: 2360, match: expect.objectContaining({ kind: 'NEW_CUSTOMER' }) });
    const r = await a.accountsSetup.runImport(req);
    expect(r).toMatchObject({ billsCreated: 4, customersCreated: 1 });
    const nayan = await prisma.customer.findFirstOrThrow({ where: { name: `Nayan Eye Care ${T}` } });
    const nb = await prisma.invoice.findFirstOrThrow({ where: { customerId: nayan.id } });
    expect([nb.isOpening, nb.date.toISOString().slice(0, 10), nb.dueDate.toISOString().slice(0, 10), Number(nb.grandTotal)]).toEqual([true, '2026-03-20', '2026-04-19', 4300]);
    expect(Number((await prisma.ledger.findFirstOrThrow({ where: { customer: { name: `New Vision Clinic ${T}` } } })).openingBalance)).toBe(2360);
    expect((await a.accountsSetup.runImport(req))).toMatchObject({ billsCreated: 0, billsUpdated: 0, customersCreated: 0 });
  });

  it('takes a trial balance from Excel with title rows above the header', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Trial Balance');
    ws.addRow(['Kush Enterprise']);
    ws.addRow(['Trial Balance', '', '1-Apr-2026']);
    ws.addRow([]);
    ws.addRow(['Particulars', 'Debit', 'Credit']);
    ws.addRow([`Office Rent Deposit ${T}`, 15000, null]);
    ws.addRow([`Unsecured Loan - Family ${T}`, null, 15000]);
    ws.addRow(['Grand Total', 15000, 15000]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const a = await api();
    const s = (await a.accountsSetup.readSheet({ file: file(buf, 'TB.xlsx') })).sheets[0]!;
    expect(s.ledgers.headerRow).toBe(4);
    const req = { source: 'SHEET_LEDGERS' as const, file: file(buf, 'TB.xlsx'), ledgerMapping: { headerRow: 4, columns: s.ledgers.columns, plainAmount: 'AUTO' as const }, decisions: { groupMap: { '(no group)': 'DEPOSITS' } } as never };
    const p = await a.accountsSetup.previewImport(req);
    expect(p.ledgers.map((l) => [l.name, l.opening])).toEqual([[`Office Rent Deposit ${T}`, 15000], [`Unsecured Loan - Family ${T}`, -15000]]);
    expect(p.totals.fileDifference).toBe(0);
  });
});

describe('migration check', () => {
  it('compares our opening trial balance with Tally’s, ledger by ledger, and parties with their bills', async () => {
    const a = await api();
    const r = await a.accountsSetup.checkMigration({ file: file(fixture('tally-trial-balance.xml'), 'TB.xml'), format: 'XML' });
    const row = (n: string) => r.rows.find((x) => x.name === `${n} ${T}`)!;
    expect(row('Capital Account - Kush Shah')).toMatchObject({ status: 'OK', tally: -199900, ours: -199900, difference: 0 });
    expect(row('Laptop')).toMatchObject({ status: 'DIFFERENT', tally: 65000, ours: 60000, difference: 5000 });
    expect(row('Furniture')).toMatchObject({ status: 'NOT_IN_BOOKS', ours: null });
    expect(row('Alcon Labs India').status).toBe('OK');
    expect(row('Partner Current A/c - Ravi')).toMatchObject({ status: 'NOT_IN_TALLY', ours: -20000 });
    expect(r.groupRowsSkipped).toBe(1); // "Current Assets"
    expect(r.rows.some((x) => /grand total/i.test(x.name))).toBe(false);
    // Parties: City Eye's bills exceed its opening by the advance (on account); Dr. Mehta's opening has ₹2,000 in no bill.
    const party = (n: string) => r.parties.find((x) => x.name === `${n} ${T}`)!;
    expect(party('Dr. Mehta Eye Clinic')).toMatchObject({ opening: 10000, bills: 8000, onAccount: 2000, status: 'CHECK' });
    expect(party('Alcon Labs India')).toMatchObject({ opening: -88500, bills: -88500, status: 'OK' });
    expect(party('City Eye Hospital').status).toBe('ON_ACCOUNT');
    // Without a file: only the party checks.
    const plain = await a.accountsSetup.checkMigration({});
    expect(plain.compared).toBe(false);
    expect(plain.parties.length).toBeGreaterThan(0);
  });
});

describe('books start date', () => {
  it('moves earlier freely, never past entries already in the books, and is audit-logged', async () => {
    const a = await api();
    const first = await prisma.voucher.findFirstOrThrow({ where: { cancelled: false }, orderBy: { date: 'asc' } });
    const after = addDays(first.date.toISOString().slice(0, 10), 1);
    await expect(a.accountsSetup.setBooksFrom({ date: after })).rejects.toThrow(/already dated before/);
    await a.accountsSetup.setBooksFrom({ date: '2026-03-01' });
    await a.accountsSetup.setBooksFrom({ date: BOOKS_FROM });
    const log = await prisma.activityLog.findFirstOrThrow({ where: { action: 'books.start' }, orderBy: { createdAt: 'desc' } });
    expect([log.before, log.after]).toEqual([{ booksFrom: '2026-03-01' }, { booksFrom: BOOKS_FROM }]);
    expect((await a.accountsSetup.status()).booksFrom).toBe(BOOKS_FROM);
  });
});

describe('bank reconciliation', () => {
  it('lists entries, sets and clears bank dates, and prints books → not reflected → bank', async () => {
    const a = await api(accountant);
    const o = await api();
    const bank = await a.accounts.ledgers.create({ name: `Reco Bank ${T}`, group: 'BANK_ACCOUNTS', openingBalance: 10000 });
    const rent = await a.accounts.ledgers.create({ name: `Reco Rent ${T}`, group: 'INDIRECT_EXPENSES', openingBalance: 0 });
    const cust = (await o.customers.create({ type: 'CLINIC', name: `Reco Clinic ${T}`, stateCode: '24', paymentTermsDays: 30, billingAddress: { line1: 'x', city: 'Surat', pincode: '395001', stateCode: '24' } })).id;
    const rec = await o.payments.record({ customerId: cust, date: today, amount: 5000, mode: 'CHEQUE', reference: 'CHQ 101', ledgerId: bank.id });
    await a.accounts.vouchers.create({ type: 'PAYMENT', date: today, narration: 'Rent', entries: [{ ledgerId: rent.id, amount: 2000 }, { ledgerId: bank.id, amount: -2000 }] });

    expect((await a.accountsSetup.bank.ledgers()).find((l) => l.id === bank.id)).toMatchObject({ booksBalance: 13000, unreconciled: 2 });
    let st = await a.accountsSetup.bank.statement({ ledgerId: bank.id });
    expect(st.summary).toEqual({ booksBalance: 13000, notReflected: { deposits: 5000, withdrawals: 2000, count: 2 }, bankBalance: 10000 });
    const dep = st.rows.find((r) => r.deposit === 5000)!;
    expect(dep).toMatchObject({ reference: 'CHQ 101', vchType: 'Receipt', particulars: `Reco Clinic ${T}` });
    await expect(a.accountsSetup.bank.reconcile({ items: [{ entryId: dep.entryId, bankDate: addDays(today, -1) }] })).rejects.toThrow(/before the entry's date/);
    await expect(a.accountsSetup.bank.reconcile({ items: [{ entryId: dep.entryId, bankDate: addDays(today, 1) }] })).rejects.toThrow(/future/);
    await a.accountsSetup.bank.reconcile({ items: [{ entryId: dep.entryId, bankDate: today }] });
    st = await a.accountsSetup.bank.statement({ ledgerId: bank.id });
    expect(st.summary).toEqual({ booksBalance: 13000, notReflected: { deposits: 0, withdrawals: 2000, count: 1 }, bankBalance: 15000 });
    expect(st.rows.map((r) => r.withdrawal)).toEqual([2000]);
    // Re-posting the receipt (applying it to an invoice) keeps its bank date.
    await prisma.$transaction((tx) => postReceipt(tx, rec.id));
    const banked = (await a.accountsSetup.bank.statement({ ledgerId: bank.id, show: 'RECONCILED' })).rows;
    expect(banked.map((r) => [r.deposit, r.bankDate])).toEqual([[5000, today]]);
    await a.accountsSetup.bank.reconcile({ items: [{ entryId: banked[0]!.entryId, bankDate: null }] });
    expect((await a.accountsSetup.bank.statement({ ledgerId: bank.id })).summary.notReflected.count).toBe(2);
    await expect((await api(viewer)).accountsSetup.bank.ledgers()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(a.accountsSetup.bank.statement({ ledgerId: rent.id })).rejects.toThrow(/not a bank account/);
  });
});

describe('period lock', () => {
  let custId: string;
  let variantId: string;
  let supplierId: string;
  let oldInvoice: { id: string; number: string };
  let oldPayment: string;
  const yesterday = addDays(today, -1);

  beforeAll(async () => {
    const a = await api();
    const categoryId = (await a.settings.createCategory({ name: `Lock ${T}` })).id;
    const p = await a.products.create({ code: `LK${T}`.toUpperCase(), name: 'Lock Gel', categoryId, hsnCode: '30049099', gstRate: 5, unit: 'pcs', defaultRate: 100, mrp: 200, purchaseCost: 50 });
    variantId = (await a.products.get({ id: p.id })).variants[0]!.id;
    supplierId = (await a.suppliers.create({ name: `Lock Supplier ${T}`, addressLine1: 'GIDC', city: 'Ahmedabad', stateCode: '24', paymentTermsDays: 30 })).id;
    await a.inventory.createGrn({ supplierId, date: addDays(today, -5), lines: [{ variantId, batchNo: `LK${T}`, expiryDate: addDays(today, 500), qty: 50, rate: 50 }] });
    custId = (await a.customers.create({ type: 'CLINIC', name: `Lock Clinic ${T}`, stateCode: '24', paymentTermsDays: 30, billingAddress: { line1: 'x', city: 'Surat', pincode: '395001', stateCode: '24' } })).id;
    oldInvoice = await a.invoices.create({ customerId: custId, date: addDays(today, -2), lines: [{ variantId, qty: 2 }] });
    oldPayment = (await a.payments.record({ customerId: custId, date: addDays(today, -2), amount: 50, mode: 'CASH' })).id;
  });
  afterAll(async () => { await prisma.companySettings.update({ where: { id: 'company' }, data: { booksLockedUntil: null } }); });

  it('stops every write dated on or before the lock, with a message that says why', async () => {
    const a = await api();
    await expect(a.accountsSetup.setLock({ date: addDays(today, 1) })).rejects.toThrow(/beyond today/);
    await a.accountsSetup.setLock({ date: yesterday });
    expect((await a.accountsSetup.status()).lockedUntil).toBe(yesterday);
    const locked = /books are locked up to/;
    await expect(a.invoices.create({ customerId: custId, date: yesterday, lines: [{ variantId, qty: 1 }] })).rejects.toThrow(locked);
    await expect(a.invoices.cancel({ id: oldInvoice.id, reason: 'Wrong customer' })).rejects.toThrow(locked);
    const line = (await a.invoices.get({ id: oldInvoice.id })).lines[0]!;
    await expect(a.creditNotes.create({ invoiceId: oldInvoice.id, date: yesterday, reason: 'Damaged', restock: true, lines: [{ invoiceLineId: line.id, qty: 1 }] })).rejects.toThrow(locked);
    await expect(a.payments.record({ customerId: custId, date: yesterday, amount: 10, mode: 'CASH' })).rejects.toThrow(locked);
    await expect(a.payments.allocate({ paymentId: oldPayment, allocations: [{ invoiceId: oldInvoice.id, amount: 50 }] })).rejects.toThrow(locked);
    await expect(a.payments.remove({ id: oldPayment, reason: 'Entered twice' })).rejects.toThrow(locked);
    const batch = await prisma.batch.findFirstOrThrow({ where: { variantId } });
    await expect(a.inventory.returnToSupplier({ supplierId, date: yesterday, reason: 'Short expiry', lines: [{ variantId, batchId: batch.id, qty: 1, serialNos: [] }] })).rejects.toThrow(locked);
    // Opening balances (as on the books start, inside the lock) can't change, by hand or by import.
    const cash = await prisma.ledger.findUniqueOrThrow({ where: { systemKey: 'CASH' } });
    await expect(a.accounts.ledgers.update({ id: cash.id, name: cash.name, group: cash.group, openingBalance: Number(cash.openingBalance) + 1, isActive: true })).rejects.toThrow(locked);
    await expect(a.accounts.ledgers.create({ name: `Locked Opening ${T}`, group: 'INDIRECT_EXPENSES', openingBalance: 5 })).rejects.toThrow(locked);
    await a.accounts.ledgers.create({ name: `No Opening ${T}`, group: 'INDIRECT_EXPENSES', openingBalance: 0 });
    await expect(a.accountsSetup.runImport({ source: 'TALLY_XML', file: file(masters(), 'Masters.xml'), decisions: { groupMap: { [`Partners Accounts ${T}`]: 'CAPITAL' } } as never })).rejects.toThrow(locked);
    await expect(a.accountsSetup.setBooksFrom({ date: '2026-03-01' })).rejects.toThrow(locked);
    // Today is open.
    const ok = await a.invoices.create({ customerId: custId, date: today, lines: [{ variantId, qty: 1 }] });
    expect(ok.number).toMatch(/^KE\//);
    await a.payments.record({ customerId: custId, date: today, amount: 10, mode: 'CASH' });
  });

  it('unlocks, and every lock change is in the audit trail with before → after', async () => {
    const a = await api();
    await a.accountsSetup.setLock({ date: null });
    await a.payments.remove({ id: oldPayment, reason: 'Entered twice' });
    const audit = await a.accountsSetup.audit.list({ area: 'CONTROLS', limit: 10 });
    const lockRows = audit.items.filter((i) => i.action === 'books.lock');
    expect(lockRows[0]!.changes).toEqual([{ field: 'booksLockedUntil', before: yesterday, after: null }]);
    expect(lockRows[1]!.changes).toEqual([{ field: 'booksLockedUntil', before: null, after: yesterday }]);
    const all = await a.accountsSetup.audit.list({ limit: 200 });
    expect(all.items.some((i) => i.action === 'payment.delete')).toBe(true);
    expect(all.items.some((i) => i.action === 'bank.reconcile' && i.changes.length > 0)).toBe(true);
    const imports = await a.accountsSetup.audit.list({ area: 'CONTROLS', q: 'Masters.xml', limit: 20 });
    expect(imports.items.some((i) => i.changes.some((c) => c.field === `openings.Laptop ${T}` && c.after === 60000))).toBe(true);
    await expect((await api(accountant)).accountsSetup.audit.list({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
