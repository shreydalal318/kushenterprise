/**
 * Moving the books in: ledgers with opening balances and bill-wise opening bills from TallyPrime XML,
 * or from Excel / CSV (Tally trial balance, Marg ERP, Busy) through a column mapping.
 *
 * Upload → preview (nothing saved) → import in one transaction. Importing again updates what the last
 * import created and never duplicates: ledgers are found by party (GSTIN, then name), by Tally's names
 * for the app's own ledgers (Cash, Output CGST, Round Off…), then by name; opening bills by party and
 * bill reference. Opening bills become Invoice / PurchaseBill rows with isOpening = true: no lines, never
 * posted (their amount is already inside the party ledger's opening balance).
 */
import { TRPCError } from '@trpc/server';
import {
  ACCOUNT_GROUPS, accountGroup, addDays, DEFAULT_PREFIXES, financialYear, formatINR, gstinError, isValidIfsc, normalizeIndianMobile, primaryGroupOf, purchaseLedgerKey, round2,
  salesLedgerKey, stateByCode, tallyDate, toPaise, type AccountGroupKey,
} from '@kush/core';
import type { Db, Prisma, Tx } from '@kush/db';
import { logActivity } from '../activity';
import { nextCustomerCode, nextSupplierCode } from '../counters';
import { dayToDate, isoDay, num } from '../num';
import { getSettings } from '../settings';
import { partySnapshot, supplierSnapshot } from '../sales/common';
import {
  billDueDate, billsFromSheet, decodeText, emptyLedger, finalOpening, guessBillColumns, guessGroup, guessHeaderRow, guessLedgerColumns, ledgersFromSheet,
  normName, parseTallyMasters, readSheets, sniffFile, stateCodeFor, type BillSheetMapping, type BookBill, type BookLedger, type LedgerSheetMapping,
  type ParsedBook, type Sheet,
} from './import-parse';
import { ledgerForCustomer, ledgerForSupplier, systemLedgerIds, uniqueLedgerName } from './ledgers';
import { assertOpeningsOpen } from './lock';
import { stockValueAsOf } from './stock-value';

export type ImportSource = 'TALLY_XML' | 'SHEET_LEDGERS' | 'SHEET_BILLS';
export type PartyAction = 'CREATE' | 'LEDGER_ONLY' | 'LINK';
export interface ImportDecisions {
  /** A group the file names that isn't one of Tally's own → the app's group. */
  groupMap?: Record<string, string>;
  /** Per party (the name in the file): create a customer / supplier, keep it as a plain ledger, or link it to an existing one. */
  parties?: Record<string, { action: PartyAction; id?: string | null }>;
  /** Income and expense balances: carry their net into "Profit & Loss A/c" (CLOSE), import as they are (KEEP), or AUTO (close when the books start on 1 April). */
  pnl?: 'AUTO' | 'KEEP' | 'CLOSE';
  /** Bills import: set each party's opening balance to the total of its bills. New parties always get it. */
  setOpeningFromBills?: boolean;
}
export interface ImportRequest {
  source: ImportSource;
  file: Buffer;
  fileName: string;
  ledgerMapping?: LedgerSheetMapping | null;
  billMapping?: BillSheetMapping | null;
  decisions?: ImportDecisions;
}

const SOURCE_LABEL: Record<ImportSource, string> = { TALLY_XML: 'Tally', SHEET_LEDGERS: 'Excel', SHEET_BILLS: 'Excel' };
const bad = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });
const drcr = (n: number) => `₹${formatINR(Math.abs(n))} ${n < 0 ? 'Cr' : 'Dr'}`;
const sameMoney = (a: number, b: number) => toPaise(a) === toPaise(b);

/** The app's own ledgers, by the names Tally users give them. */
const SYSTEM_ALIASES: Record<string, string[]> = {
  CASH: ['cash', 'cash a c', 'cash account', 'cash in hand', 'cash ac'],
  ROUND_OFF: ['round off', 'rounding off', 'round off a c', 'rounded off', 'roundoff', 'round off account', 'rounding', 'round off ac', 'rounding off a c', 'round off ledger'],
  OUTPUT_CGST: ['output cgst', 'cgst output', 'output cgst a c', 'cgst payable', 'output cgst account', 'cgst on sales', 'output cgst ac'],
  OUTPUT_SGST: ['output sgst', 'sgst output', 'output sgst a c', 'sgst payable', 'output sgst account', 'sgst on sales', 'output sgst utgst', 'output sgst ac'],
  OUTPUT_IGST: ['output igst', 'igst output', 'output igst a c', 'igst payable', 'output igst account', 'igst on sales', 'output igst ac'],
  INPUT_CGST: ['input cgst', 'cgst input', 'input cgst a c', 'cgst input credit', 'cgst receivable', 'input cgst credit', 'cgst on purchase', 'input cgst ac'],
  INPUT_SGST: ['input sgst', 'sgst input', 'input sgst a c', 'sgst input credit', 'sgst receivable', 'input sgst credit', 'sgst on purchase', 'input sgst utgst', 'input sgst ac'],
  INPUT_IGST: ['input igst', 'igst input', 'input igst a c', 'igst input credit', 'igst receivable', 'input igst credit', 'igst on purchase', 'input igst ac'],
  SALES_RETURNS: ['sales returns', 'sales return', 'sales return a c', 'sales returns a c'],
  PURCHASE_RETURNS: ['purchase returns', 'purchase return', 'purchase return a c', 'purchase returns a c'],
};
const ALIAS_TO_KEY = new Map<string, string>(Object.entries(SYSTEM_ALIASES).flatMap(([k, names]) => names.map((n) => [n, k] as const)));

/** "Sales GST 12%", "Sales @ 12%", "Local Sales 12%", "Purchase - 5%" → SALES_12 / PURCHASE_5. */
function rateLedgerKey(name: string, group: string | null): string | null {
  if (group !== 'SALES' && group !== 'PURCHASE') return null;
  const t = name.toLowerCase();
  const m = /(\d+(?:\.\d+)?)\s*%/.exec(t);
  if (/exempt|nil rated|nil-rated/.test(t)) return group === 'SALES' ? salesLedgerKey(0) : purchaseLedgerKey(0);
  if (!m) return null;
  if (/return/.test(t)) return null;
  const isSales = /\bsales?\b/.test(t);
  const isPurchase = /\bpurchases?\b/.test(t);
  if (group === 'SALES' && isSales) return salesLedgerKey(Number(m[1]));
  if (group === 'PURCHASE' && isPurchase) return purchaseLedgerKey(Number(m[1]));
  return null;
}
export const systemKeyFor = (name: string, group: string | null) => ALIAS_TO_KEY.get(normName(name)) ?? rateLedgerKey(name, group);

/** Customer type from the name: hospitals, doctors ("Dr. …"), everyone else a clinic. */
export const customerTypeFor = (name: string): 'HOSPITAL' | 'DOCTOR' | 'CLINIC' =>
  /hospital|nursing home|medical college|institute|healthcare|health care|medical centre|medical center/i.test(name) ? 'HOSPITAL'
  : /^(dr|doctor)\b\.?\s/i.test(name.trim()) ? 'DOCTOR' : 'CLINIC';

function tokenScore(a: string, b: string) {
  const stop = new Set(['dr', 'the', 'and', 'of', 'm', 's', 'ms', 'pvt', 'ltd', 'private', 'limited']);
  const ta = new Set(normName(a).split(' ').filter((w) => w && !stop.has(w)));
  const tb = new Set(normName(b).split(' ').filter((w) => w && !stop.has(w)));
  if (!ta.size || !tb.size) return 0;
  let hit = 0;
  for (const w of ta) if (tb.has(w)) hit++;
  return hit / Math.max(ta.size, tb.size);
}

// ------------------------------------------------------------------ loading the file

export interface LoadedBook { book: ParsedBook; billsOnly: boolean; side: 'CUSTOMER' | 'SUPPLIER' | null }

export async function loadBook(req: Pick<ImportRequest, 'source' | 'file' | 'fileName' | 'ledgerMapping' | 'billMapping'>): Promise<LoadedBook> {
  const kind = sniffFile(req.file, req.fileName);
  if (req.source === 'TALLY_XML') {
    if (kind !== 'xml') throw bad('That is not an XML file. In TallyPrime use Export → Masters with the format set to XML (Data Interchange).');
    return { book: parseTallyMasters(decodeText(req.file)), billsOnly: false, side: null };
  }
  let sheets: Sheet[];
  try {
    sheets = await readSheets(req.file, req.fileName);
  } catch (e) {
    throw bad(e instanceof Error ? e.message : String(e));
  }
  if (req.source === 'SHEET_LEDGERS') {
    if (!req.ledgerMapping) throw bad('Choose which column holds what');
    return { book: ledgersFromSheet(sheets, req.ledgerMapping), billsOnly: false, side: null };
  }
  if (!req.billMapping) throw bad('Choose which column holds what');
  const { bills, warnings } = billsFromSheet(sheets, req.billMapping);
  const side = req.billMapping.side === 'RECEIVABLE' ? 'CUSTOMER' : 'SUPPLIER';
  const byParty = new Map<string, BookLedger>();
  for (const b of bills) {
    const k = normName(b.party);
    let l = byParty.get(k);
    if (!l) {
      l = emptyLedger(b.party);
      l.groupKey = side === 'CUSTOMER' ? 'SUNDRY_DEBTORS' : 'SUNDRY_CREDITORS';
      l.groupName = accountGroup(l.groupKey)!.name;
      l.row = b.row;
      byParty.set(k, l);
    }
    l.bills.push({ ref: b.ref, date: b.date, dueDate: b.dueDate, creditDays: b.creditDays, amount: b.amount, row: b.row });
    l.opening = round2(l.opening + b.amount);
  }
  return { book: { source: 'SHEET', ledgers: [...byParty.values()], warnings }, billsOnly: true, side };
}

// ------------------------------------------------------------------ the plan (shared by preview and import)

export interface PlanBill {
  ref: string;
  date: string;
  dueDate: string;
  /** + Dr / − Cr, as in the file. */
  amount: number;
  /** BILL = becomes an opening invoice / supplier bill; ON_ACCOUNT = an advance or credit, left inside the opening balance. */
  kind: 'BILL' | 'ON_ACCOUNT';
  action: 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'KEEP' | 'SKIP';
  existingId: string | null;
  warning: string | null;
}
export interface PlanLedger {
  name: string;
  row: number | null;
  fileGroup: string | null;
  groupPath: string[];
  group: AccountGroupKey | null;
  askGroup: string | null;
  /** The opening this import sets (+Dr / −Cr); null when the import leaves the opening alone. */
  opening: number | null;
  /** What the file said before any P&L close. */
  fileOpening: number;
  match: {
    kind: 'SYSTEM' | 'LEDGER' | 'CUSTOMER' | 'SUPPLIER' | 'NEW_CUSTOMER' | 'NEW_SUPPLIER' | 'NEW_LEDGER' | 'NEW_SYSTEM';
    by: 'GSTIN' | 'NAME' | 'ALIAS' | 'LINK' | 'BANK' | null;
    ledgerId: string | null;
    ledgerName: string | null;
    systemKey: string | null;
    partyId: string | null;
    partyName: string | null;
    currentOpening: number | null;
    currentGroup: string | null;
  };
  party: null | {
    side: 'CUSTOMER' | 'SUPPLIER';
    action: PartyAction;
    candidates: { id: string; code: string; name: string }[];
    gstin: string | null;
    stateCode: string | null;
    city: string | null;
    mobile: string | null;
    email: string | null;
    creditDays: number | null;
  };
  action: 'CREATE' | 'UPDATE' | 'UNCHANGED';
  changes: string[];
  warnings: string[];
  /** Bill-wise: replaced by this import (null = this import doesn't touch the party's bills). */
  bills: PlanBill[] | null;
  billsTotal: number;
  onAccount: number;
  billsMatch: boolean;
  removedBills: { id: string; ref: string; amount: number; blocked: boolean }[];
  source: BookLedger;
}

export interface ImportPlan {
  source: ImportSource;
  fileName: string;
  booksFrom: string | null;
  lockedUntil: string | null;
  ledgers: PlanLedger[];
  unknownGroups: { name: string; ledgers: number; examples: string[]; suggestion: AccountGroupKey | null; chosen: string | null }[];
  pnl: { mode: 'KEEP' | 'CLOSE'; net: number; ledgers: number; into: string };
  totals: {
    ledgers: number; create: number; update: number; unchanged: number;
    customersNew: number; suppliersNew: number; partiesMatched: number;
    bills: number; billsAmount: number; billsRemoved: number; billsKept: number;
    /** Openings in the file: Dr, Cr and the difference (Tally's "Difference in opening balances"). */
    fileDebit: number; fileCredit: number; fileDifference: number;
    /** Opening stock from the stock register (as on the day before the books start); Tally counts it with the openings. */
    openingStock: number;
    /** All ledger openings after this import + opening stock: the trial balance's "Difference in opening balances". */
    booksDifferenceAfter: number;
    partiesNotAddingUp: number;
  };
  warnings: string[];
  errors: string[];
}

type LedgerRow = { id: string; name: string; group: string; systemKey: string | null; customerId: string | null; supplierId: string | null; openingBalance: Prisma.Decimal; isActive: boolean };

/** Work out everything the import would do. Reads only. */
export async function planImport(db: Db, loaded: LoadedBook, req: Pick<ImportRequest, 'source' | 'fileName' | 'decisions'>): Promise<ImportPlan> {
  const d = req.decisions ?? {};
  const settings = await getSettings(db);
  const booksFrom = isoDay(settings.booksFrom);
  const lockedUntil = isoDay(settings.booksLockedUntil);
  const errors: string[] = [];
  const warnings = [...loaded.book.warnings];
  if (!booksFrom) errors.push('Set the books start date first (step 1): opening balances are as on that date.');
  if (booksFrom && lockedUntil && booksFrom <= lockedUntil) errors.push(`The books are locked up to ${tallyDate(lockedUntil)}, which includes the opening balances (books start ${tallyDate(booksFrom)}). Unlock them first.`);
  const openingDayBefore = booksFrom ? addDays(booksFrom, -1) : isoDay(new Date())!;

  const [ledgers, customers, suppliers] = await Promise.all([
    db.ledger.findMany({ select: { id: true, name: true, group: true, systemKey: true, customerId: true, supplierId: true, openingBalance: true, isActive: true } }) as Promise<LedgerRow[]>,
    db.customer.findMany({ where: { deletedAt: null }, select: { id: true, code: true, name: true, gstin: true, stateCode: true, paymentTermsDays: true } }),
    db.supplier.findMany({ select: { id: true, code: true, name: true, gstin: true, stateCode: true, paymentTermsDays: true } }),
  ]);
  const ledgerByCustomer = new Map(ledgers.filter((l) => l.customerId).map((l) => [l.customerId!, l]));
  const ledgerBySupplier = new Map(ledgers.filter((l) => l.supplierId).map((l) => [l.supplierId!, l]));
  const ledgerBySystem = new Map(ledgers.filter((l) => l.systemKey).map((l) => [l.systemKey!, l]));
  const plainLedgers = ledgers.filter((l) => !l.customerId && !l.supplierId);
  const claimed = new Set<string>(); // ledger ids / party ids already taken by an earlier row of the file

  // Groups: decisions resolve the ones the file doesn't make clear.
  const groupFor = (l: BookLedger): AccountGroupKey | null => {
    if (l.groupKey) return l.groupKey;
    const chosen = l.askGroup ? d.groupMap?.[l.askGroup] : undefined;
    return chosen && accountGroup(chosen) ? (chosen as AccountGroupKey) : null;
  };
  const unknown = new Map<string, { name: string; ledgers: number; examples: string[] }>();
  for (const l of loaded.book.ledgers) {
    if (l.groupKey || !l.askGroup) continue;
    const u = unknown.get(l.askGroup) ?? { name: l.askGroup, ledgers: 0, examples: [] };
    u.ledgers++;
    if (u.examples.length < 3) u.examples.push(l.name);
    unknown.set(l.askGroup, u);
  }
  const unknownGroups = [...unknown.values()].map((u) => ({ ...u, suggestion: guessGroup(u.name), chosen: d.groupMap?.[u.name] && accountGroup(d.groupMap[u.name]!) ? d.groupMap[u.name]! : null }));
  const unresolved = unknownGroups.filter((u) => !u.chosen);
  if (unresolved.length) errors.push(`Choose the group for ${unresolved.map((u) => `"${u.name}"`).join(', ')}`);

  // Opening bills already in the books, by party.
  const [openInv, openBills] = await Promise.all([
    db.invoice.findMany({ where: { isOpening: true }, select: { id: true, customerId: true, number: true, referenceNo: true, date: true, dueDate: true, grandTotal: true, amountPaid: true, status: true, creditNotes: { select: { grandTotal: true } } } }),
    db.purchaseBill.findMany({ where: { isOpening: true }, select: { id: true, supplierId: true, number: true, billNo: true, billDate: true, dueDate: true, grandTotal: true, amountPaid: true, status: true } }),
  ]);
  type Existing = { id: string; ref: string; date: string; dueDate: string; amount: number; settled: number };
  const existingBills = new Map<string, Existing[]>();
  for (const i of openInv) {
    if (i.status === 'CANCELLED') continue;
    const list = existingBills.get(`C:${i.customerId}`) ?? [];
    list.push({ id: i.id, ref: i.referenceNo ?? i.number, date: isoDay(i.date)!, dueDate: isoDay(i.dueDate)!, amount: num(i.grandTotal), settled: round2(num(i.amountPaid) + i.creditNotes.reduce((t, c) => t + num(c.grandTotal), 0)) });
    existingBills.set(`C:${i.customerId}`, list);
  }
  for (const b of openBills) {
    if (b.status === 'CANCELLED') continue;
    const list = existingBills.get(`S:${b.supplierId}`) ?? [];
    list.push({ id: b.id, ref: b.billNo, date: isoDay(b.billDate)!, dueDate: isoDay(b.dueDate)!, amount: num(b.grandTotal), settled: num(b.amountPaid) });
    existingBills.set(`S:${b.supplierId}`, list);
  }

  // The only bank account in the file becomes the app's default bank (unless it matches a ledger by name).
  const fileBanks = loaded.book.ledgers.filter((l) => groupFor(l) === 'BANK_ACCOUNTS');
  const defaultBank = ledgerBySystem.get('BANK');
  const bankTakeover = fileBanks.length === 1 && !plainLedgers.some((x) => normName(x.name) === normName(fileBanks[0]!.name)) && (!defaultBank || num(defaultBank.openingBalance) === 0 || normName(defaultBank.name) === normName(fileBanks[0]!.name))
    ? fileBanks[0]! : null;

  const seenNames = new Set<string>();
  const out: PlanLedger[] = [];
  for (const src of loaded.book.ledgers) {
    const key = normName(src.name);
    if (seenNames.has(key)) { warnings.push(`${src.name} appears twice in the file; the second one was left out`); continue; }
    seenNames.add(key);
    const group = groupFor(src);
    const fileOpening = finalOpening(src, group);
    const p: PlanLedger = {
      name: src.name, row: src.row ?? null, fileGroup: src.groupName, groupPath: src.groupPath, group, askGroup: src.groupKey ? null : src.askGroup,
      opening: loaded.billsOnly ? null : fileOpening, fileOpening,
      match: { kind: 'NEW_LEDGER', by: null, ledgerId: null, ledgerName: null, systemKey: null, partyId: null, partyName: null, currentOpening: null, currentGroup: null },
      party: null, action: 'CREATE', changes: [], warnings: [], bills: null, billsTotal: 0, onAccount: 0, billsMatch: true, removedBills: [], source: src,
    };
    const side = group === 'SUNDRY_DEBTORS' ? 'CUSTOMER' : group === 'SUNDRY_CREDITORS' ? 'SUPPLIER' : null;
    const dec = d.parties?.[src.name];
    const useLedger = (l: LedgerRow, kind: PlanLedger['match']['kind'], by: PlanLedger['match']['by']) => {
      claimed.add(l.id);
      p.match = { ...p.match, kind, by, ledgerId: l.id, ledgerName: l.name, systemKey: l.systemKey, partyId: l.customerId ?? l.supplierId, currentOpening: num(l.openingBalance), currentGroup: l.group };
    };

    if (side && dec?.action !== 'LEDGER_ONLY') {
      // ----- a party: match a customer / supplier by GSTIN, then name; or link / create as decided
      const gstin = src.gstin && !gstinError(src.gstin) ? src.gstin : null;
      if (src.gstin && !gstin) p.warnings.push(`GSTIN ${src.gstin} is not valid; left out`);
      const pool = side === 'CUSTOMER' ? customers : suppliers;
      const ledgerOf = (id: string) => (side === 'CUSTOMER' ? ledgerByCustomer.get(id) : ledgerBySupplier.get(id));
      let hit: { id: string; code: string; name: string } | undefined;
      let by: PlanLedger['match']['by'] = null;
      if (dec?.action === 'LINK' && dec.id) {
        hit = pool.find((x) => x.id === dec.id);
        by = 'LINK';
        if (!hit) p.warnings.push('The customer / supplier chosen to link to was not found');
      }
      if (!hit && dec?.action !== 'CREATE') {
        hit = gstin ? pool.find((x) => !claimed.has(x.id) && x.gstin?.toUpperCase() === gstin) : undefined;
        if (hit) by = 'GSTIN';
        else {
          hit = pool.find((x) => !claimed.has(x.id) && (normName(x.name) === key || normName(ledgerOf(x.id)?.name ?? '') === key));
          if (hit) by = 'NAME';
        }
      }
      const stateCode = (gstin ? gstin.slice(0, 2) : null) ?? stateCodeFor(src.state);
      p.party = {
        side, action: hit ? 'LINK' : 'CREATE',
        candidates: hit ? [] : pool.map((x) => ({ x, s: tokenScore(x.name, src.name) })).filter((c) => c.s >= 0.5).sort((a, b) => b.s - a.s).slice(0, 5).map((c) => ({ id: c.x.id, code: c.x.code, name: c.x.name })),
        gstin, stateCode: stateCode && stateByCode(stateCode) ? stateCode : null, city: src.city, mobile: src.mobile ? normalizeIndianMobile(src.mobile) : null,
        email: src.email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(src.email) ? src.email.toLowerCase() : null, creditDays: src.creditDays,
      };
      if (hit) {
        claimed.add(hit.id);
        const l = ledgerOf(hit.id);
        if (l) useLedger(l, side, by);
        else p.match = { ...p.match, kind: side, by, partyId: hit.id, partyName: hit.name };
        p.match.partyName = hit.name;
        p.match.partyId = hit.id;
      } else {
        p.match = { ...p.match, kind: side === 'CUSTOMER' ? 'NEW_CUSTOMER' : 'NEW_SUPPLIER' };
        // A plain ledger of this name (from an earlier import as "ledger only") becomes the party's ledger.
        const plain = plainLedgers.find((x) => !x.systemKey && !claimed.has(x.id) && normName(x.name) === key);
        if (plain) useLedger(plain, side === 'CUSTOMER' ? 'NEW_CUSTOMER' : 'NEW_SUPPLIER', 'NAME');
      }
    } else {
      // ----- not a party: the app's own ledgers by Tally's names, the only bank, then any ledger by name
      const sys = group ? systemKeyFor(src.name, group) : null;
      const byName = plainLedgers.find((x) => !claimed.has(x.id) && normName(x.name) === key);
      if (byName) useLedger(byName, byName.systemKey ? 'SYSTEM' : 'LEDGER', 'NAME');
      else if (sys && ledgerBySystem.get(sys) && !claimed.has(ledgerBySystem.get(sys)!.id)) useLedger(ledgerBySystem.get(sys)!, 'SYSTEM', 'ALIAS');
      else if (sys && !ledgerBySystem.get(sys) && !claimed.has(`sys:${sys}`)) { claimed.add(`sys:${sys}`); p.match = { ...p.match, kind: 'NEW_SYSTEM', by: 'ALIAS', systemKey: sys }; }
      else if (src === bankTakeover && defaultBank && !claimed.has(defaultBank.id)) useLedger(defaultBank, 'SYSTEM', 'BANK');
      else if (src === bankTakeover && !defaultBank && !claimed.has('sys:BANK')) { claimed.add('sys:BANK'); p.match = { ...p.match, kind: 'NEW_SYSTEM', by: 'BANK', systemKey: 'BANK' }; }
      if (side && dec?.action === 'LEDGER_ONLY') p.warnings.push(`Kept as a plain ledger (no ${side === 'CUSTOMER' ? 'customer' : 'supplier'}); its bills are left out`);
    }

    // Group changes: the app's own and party ledgers keep their group.
    const cur = p.match.currentGroup;
    if (group && cur && cur !== group) {
      if (p.match.kind === 'LEDGER') p.changes.push(`group ${accountGroup(cur)?.name ?? cur} → ${accountGroup(group)?.name}`);
      else if (primaryGroupOf(cur) !== primaryGroupOf(group)) p.warnings.push(`Stays under ${accountGroup(cur)?.name ?? cur} (the file has ${src.groupName ?? accountGroup(group)?.name})`);
    }
    if (p.match.by === 'BANK' && p.match.ledgerName && normName(p.match.ledgerName) !== key) p.changes.push(`renamed ${p.match.ledgerName} → ${src.name} (your default bank)`);
    out.push(p);
  }

  // Income and expenses start the year at zero: their net goes into Profit & Loss A/c (Tally does the same at year end).
  const pnlLedgers = loaded.billsOnly ? [] : out.filter((p) => p.group && ['INCOME', 'EXPENSE'].includes(accountGroup(p.group)!.nature) && p.opening);
  const pnlNet = round2(pnlLedgers.reduce((t, p) => t + (p.opening ?? 0), 0));
  const firstOfYear = !!booksFrom && booksFrom.slice(5) === '04-01';
  const pnlMode: 'KEEP' | 'CLOSE' = d.pnl === 'KEEP' ? 'KEEP' : d.pnl === 'CLOSE' ? 'CLOSE' : firstOfYear ? 'CLOSE' : 'KEEP';
  const pnlName = 'Profit & Loss A/c';
  if (pnlMode === 'CLOSE' && pnlLedgers.length) {
    for (const p of pnlLedgers) { p.opening = 0; p.warnings.push(`Income / expense: starts the year at zero; ${drcr(p.fileOpening)} goes into ${pnlName}`); }
    const target = out.find((p) => /^profit (and )?loss( a c| account)?$/.test(normName(p.name)));
    if (target) target.opening = round2((target.opening ?? 0) + pnlNet);
    else {
      const existing = plainLedgers.find((x) => /^profit (and )?loss( a c| account)?$/.test(normName(x.name)));
      const p: PlanLedger = {
        name: existing?.name ?? pnlName, row: null, fileGroup: null, groupPath: [], group: 'CAPITAL', askGroup: null, opening: pnlNet, fileOpening: 0,
        match: { kind: existing ? 'LEDGER' : 'NEW_LEDGER', by: existing ? 'NAME' : null, ledgerId: existing?.id ?? null, ledgerName: existing?.name ?? null, systemKey: null, partyId: null, partyName: null, currentOpening: existing ? num(existing.openingBalance) : null, currentGroup: existing?.group ?? null },
        party: null, action: 'CREATE', changes: [], warnings: ['Net of the income and expense balances in the file'], bills: null, billsTotal: 0, onAccount: 0, billsMatch: true, removedBills: [], source: emptyLedger(pnlName),
      };
      out.push(p);
    }
  }

  // Bills and the action per ledger.
  for (const p of out) {
    const src = p.source;
    const sideKey = p.party && p.party.action !== 'LEDGER_ONLY' && (d.parties?.[src.name]?.action !== 'LEDGER_ONLY') ? (p.party.side === 'CUSTOMER' ? 'C' : 'S') : null;
    const touchBills = !!sideKey && (loaded.billsOnly || src.bills.length > 0 || src.billWise === true);
    if (loaded.billsOnly && (!sideKey)) p.warnings.push('Not a customer / supplier: its bills are left out');
    if (touchBills) {
      const partyId = p.match.partyId;
      const existing = partyId ? existingBills.get(`${sideKey}:${partyId}`) ?? [] : [];
      const byRef = new Map(existing.map((e) => [normName(e.ref), e]));
      // Same reference twice for one party: one bill with the amounts added.
      const merged = new Map<string, BookBill>();
      for (const b of src.bills) {
        const k = normName(b.ref);
        const m = merged.get(k);
        if (m) { m.amount = round2(m.amount + b.amount); p.warnings.push(`Bill ${b.ref} appears twice; amounts added`); } else merged.set(k, { ...b });
      }
      const billSide = sideKey === 'C' ? 1 : -1; // customers' bills are Dr, suppliers' Cr
      // Bill's own credit period, else the party's (as in the file, else its terms here; 30 days for a party this import creates).
      const partyDays = src.creditDays ?? (partyId ? (sideKey === 'C' ? customers : suppliers).find((x) => x.id === partyId)?.paymentTermsDays ?? null : 30);
      p.bills = [...merged.values()].map((b) => {
        const date = b.date ?? openingDayBefore;
        const dueDate = billDueDate(b, openingDayBefore, partyDays);
        const kind: PlanBill['kind'] = b.amount * billSide > 0 && !/^on account$/i.test(b.ref) ? 'BILL' : 'ON_ACCOUNT';
        const amount = round2(Math.abs(b.amount));
        const e = byRef.get(normName(b.ref));
        let action: PlanBill['action'] = kind === 'ON_ACCOUNT' ? 'SKIP' : e ? (e.date === date && e.dueDate === dueDate && sameMoney(e.amount, amount) ? 'UNCHANGED' : 'UPDATE') : 'CREATE';
        let warning: string | null = null;
        if (kind === 'BILL' && e && action === 'UPDATE' && amount < e.settled - 0.001) { action = 'KEEP'; warning = `₹${formatINR(e.settled)} is already received / settled against it; kept at ₹${formatINR(e.amount)}`; }
        if (kind === 'BILL' && booksFrom && date >= booksFrom) warning ??= `Dated on or after the books start (${tallyDate(booksFrom)})`;
        if (kind === 'BILL' && !b.date) warning ??= `No bill date; dated ${tallyDate(openingDayBefore)}`;
        return { ref: b.ref, date, dueDate, amount: b.amount, kind, action, existingId: e?.id ?? null, warning };
      });
      const inFile = new Set([...merged.keys()]);
      p.removedBills = existing.filter((e) => !inFile.has(normName(e.ref)) || p.bills!.find((b) => b.existingId === e.id)?.kind === 'ON_ACCOUNT')
        .map((e) => ({ id: e.id, ref: e.ref, amount: e.amount, blocked: e.settled > 0 }));
      for (const r of p.removedBills.filter((r) => r.blocked)) p.warnings.push(`Bill ${r.ref} is no longer in the file but has receipts / payments against it; kept`);
      p.billsTotal = round2(src.bills.reduce((t, b) => t + b.amount, 0));
      if (loaded.billsOnly) {
        const isNew = !p.match.ledgerId;
        const setIt = isNew || !!d.setOpeningFromBills;
        p.opening = setIt ? p.billsTotal : null;
        const opening = p.opening ?? p.match.currentOpening ?? 0;
        p.onAccount = round2(opening - p.billsTotal);
      } else {
        p.onAccount = round2((p.opening ?? 0) - p.billsTotal);
      }
      p.billsMatch = sameMoney(p.onAccount, 0);
      if (!p.billsMatch && src.bills.length) p.warnings.push(`Bills add up to ${drcr(p.billsTotal)}; the opening balance is ${drcr(round2(p.billsTotal + p.onAccount))}. The difference of ${drcr(p.onAccount)} stays on account.`);
      else if (!p.billsMatch && src.billWise) p.warnings.push(`No pending bills; the whole opening of ${drcr(p.onAccount)} is on account`);
    } else if (src.bills.length && p.party === null && !loaded.billsOnly) {
      p.warnings.push(`${src.bills.length} bill(s) left out: bills are kept only for customers and suppliers`);
    }

    const m = p.match;
    if (!m.ledgerId) {
      p.action = 'CREATE';
      if (p.opening) p.changes.unshift(`opening ${drcr(p.opening)}`);
    } else {
      if (p.opening != null && !sameMoney(p.opening, m.currentOpening ?? 0)) p.changes.unshift(`opening ${drcr(m.currentOpening ?? 0)} → ${drcr(p.opening)}`);
      const billChanges = (p.bills ?? []).some((b) => b.action === 'CREATE' || b.action === 'UPDATE') || p.removedBills.some((r) => !r.blocked);
      p.action = p.changes.length || billChanges || (m.kind === 'NEW_CUSTOMER' || m.kind === 'NEW_SUPPLIER') ? 'UPDATE' : 'UNCHANGED';
    }
  }

  // Totals, and the trial balance difference the books will show afterwards.
  const touched = new Map(out.filter((p) => p.match.ledgerId && p.opening != null).map((p) => [p.match.ledgerId!, p.opening!]));
  const untouchedTotal = ledgers.filter((l) => !touched.has(l.id)).reduce((t, l) => t + toPaise(num(l.openingBalance)), 0);
  const newTotal = out.filter((p) => !p.match.ledgerId).reduce((t, p) => t + toPaise(p.opening ?? 0), 0);
  const touchedTotal = [...touched.values()].reduce((t, v) => t + toPaise(v), 0);
  const fileOpenings = loaded.billsOnly ? [] : out.map((p) => p.opening ?? 0);
  const fileDebit = round2(fileOpenings.filter((v) => v > 0).reduce((t, v) => t + v, 0));
  const fileCredit = round2(-fileOpenings.filter((v) => v < 0).reduce((t, v) => t + v, 0));
  const bills = out.flatMap((p) => p.bills ?? []).filter((b) => b.kind === 'BILL');
  const openingStock = booksFrom ? (await stockValueAsOf(db, openingDayBefore, { booksFrom })).value : 0;
  const totals: ImportPlan['totals'] = {
    ledgers: out.length,
    create: out.filter((p) => p.action === 'CREATE').length,
    update: out.filter((p) => p.action === 'UPDATE').length,
    unchanged: out.filter((p) => p.action === 'UNCHANGED').length,
    customersNew: out.filter((p) => p.match.kind === 'NEW_CUSTOMER').length,
    suppliersNew: out.filter((p) => p.match.kind === 'NEW_SUPPLIER').length,
    partiesMatched: out.filter((p) => p.match.kind === 'CUSTOMER' || p.match.kind === 'SUPPLIER').length,
    bills: bills.length,
    billsAmount: round2(bills.reduce((t, b) => t + Math.abs(b.amount), 0)),
    billsRemoved: out.reduce((t, p) => t + p.removedBills.filter((r) => !r.blocked).length, 0),
    billsKept: out.reduce((t, p) => t + p.removedBills.filter((r) => r.blocked).length + (p.bills ?? []).filter((b) => b.action === 'KEEP').length, 0),
    fileDebit, fileCredit, fileDifference: round2(fileDebit - fileCredit),
    openingStock,
    booksDifferenceAfter: round2((untouchedTotal + newTotal + touchedTotal) / 100 + openingStock),
    partiesNotAddingUp: out.filter((p) => !p.billsMatch && p.bills && p.source.bills.length).length,
  };
  if (!loaded.billsOnly && totals.fileDifference !== 0) {
    // Tally keeps the opening stock in stock items, not ledgers: a balanced Tally file nets to minus the stock.
    const withStock = round2(totals.fileDifference + openingStock);
    warnings.push(withStock === 0
      ? `The ledger openings net to ${drcr(totals.fileDifference)}, which is exactly the opening stock in this app (₹${formatINR(openingStock)}): the books will balance.`
      : `The ledger openings net to ${drcr(totals.fileDifference)}${openingStock ? ` and the opening stock in this app is ₹${formatINR(openingStock)}` : ''}, so the trial balance will show a difference of ${drcr(withStock)}. If Tally's opening stock (Stock Summary as on ${tallyDate(openingDayBefore)}) is different, enter the opening stock in Stock first; otherwise check the balances in Tally.`);
  }
  if (!out.length) errors.push('Nothing to import: the file has no ledgers or bills.');
  return {
    source: req.source, fileName: req.fileName, booksFrom, lockedUntil, ledgers: out, unknownGroups,
    pnl: { mode: pnlMode, net: pnlNet, ledgers: pnlLedgers.length, into: pnlName }, totals, warnings, errors,
  };
}

/** What the screen shows: the plan without the raw file rows. */
export function previewView(plan: ImportPlan) {
  return {
    ...plan,
    ledgers: plan.ledgers.map(({ source, ...p }) => ({
      ...p, billWise: source.billWise, gstin: source.gstin, state: source.state, city: source.city,
      bills: p.bills?.map((b) => ({ ...b })) ?? null,
    })),
  };
}

// ------------------------------------------------------------------ the import

const STATE_ROWS = async (tx: Tx, codes: string[]) => {
  for (const code of new Set(codes)) {
    const s = stateByCode(code);
    if (s) await tx.state.upsert({ where: { code }, create: { code, name: s.name, shortCode: s.shortCode }, update: {} });
  }
};

/** A reference written like our own invoice numbers (prefix + financial year + serial, e.g. KE/2026-27/0012). */
export function looksLikeOurNumber(ref: string, prefixes: string[]) {
  const t = ref.trim().toUpperCase();
  return prefixes.some((p) => {
    const P = p.toUpperCase();
    return t.startsWith(P) && /^\d{4}-\d{2}\/\d+$/.test(t.slice(P.length));
  });
}
async function invoicePrefixes(tx: Tx) {
  const rows = await tx.numberSeries.findMany({ where: { docType: 'TAX_INVOICE' }, select: { prefix: true }, distinct: ['prefix'] });
  return [...new Set([DEFAULT_PREFIXES.TAX_INVOICE, ...rows.map((r) => r.prefix)])];
}

/**
 * The opening bill's number: the bill reference itself, unless another invoice has it or it is written
 * like our own series (then our next invoice could collide with it): then "<ref> (CUST-0004)".
 */
async function uniqueInvoiceNumber(tx: Tx, ref: string, code: string, exceptId: string | null, prefixes: string[]) {
  const base = ref.trim().slice(0, 60) || 'Opening';
  const free = async (n: string) => !(await tx.invoice.findFirst({ where: { number: n, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } }));
  if (!looksLikeOurNumber(base, prefixes) && (await free(base))) return base;
  const withCode = `${base} (${code})`;
  if (await free(withCode)) return withCode;
  for (let i = 2; ; i++) if (await free(`${withCode} (${i})`)) return `${withCode} (${i})`;
}
async function uniqueBillNumber(tx: Tx, ref: string, code: string, exceptId: string | null) {
  const base = `OB/${code}/${ref.trim().slice(0, 50) || 'Opening'}`;
  const free = async (n: string) => !(await tx.purchaseBill.findFirst({ where: { number: n, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } }));
  if (await free(base)) return base;
  for (let i = 2; ; i++) if (await free(`${base} (${i})`)) return `${base} (${i})`;
}

export interface ImportResult {
  ledgersCreated: number;
  ledgersUpdated: number;
  ledgersUnchanged: number;
  customersCreated: number;
  suppliersCreated: number;
  billsCreated: number;
  billsUpdated: number;
  billsRemoved: number;
  billsKept: number;
  booksDifference: number;
}

/** Run the import (owner, one transaction). Everything the preview showed, nothing else. */
export async function runImport(tx: Tx, req: ImportRequest, actor: { id: string }, ip?: string | null): Promise<ImportResult & { plan: ImportPlan }> {
  await assertOpeningsOpen(tx, 'The opening balances');
  const loaded = await loadBook(req);
  const plan = await planImport(tx, loaded, req);
  if (plan.errors.length) throw bad(plan.errors[0]!);
  const settings = await getSettings(tx);
  const company = supplierSnapshot(settings);
  const label = SOURCE_LABEL[req.source];
  const res: ImportResult = { ledgersCreated: 0, ledgersUpdated: 0, ledgersUnchanged: 0, customersCreated: 0, suppliersCreated: 0, billsCreated: 0, billsUpdated: 0, billsRemoved: 0, billsKept: 0, booksDifference: 0 };
  const before: Record<string, number> = {};
  const after: Record<string, number> = {};
  const companyState = stateByCode(settings.stateCode) ? settings.stateCode : null;
  const prefixes = await invoicePrefixes(tx);
  await STATE_ROWS(tx, plan.ledgers.map((p) => p.party?.stateCode ?? companyState).filter((c): c is string => !!c));

  for (const p of plan.ledgers) {
    const src = p.source;
    const m = p.match;
    let ledgerId = m.ledgerId;
    let partyId = m.partyId;
    const party = p.party;
    const stateCode = party?.stateCode ?? companyState ?? '24';
    if (!stateByCode(stateCode)) throw bad(`Set the company state in Settings before importing (needed for ${p.name})`);
    if ((m.kind === 'NEW_CUSTOMER' || m.kind === 'NEW_SUPPLIER') && party) {
      // ----- create the customer / supplier with what the file gave
      const city = (party.city ?? '').slice(0, 80) || stateByCode(stateCode)!.name;
      const lines = src.addressLines.length ? src.addressLines : [];
      if (m.kind === 'NEW_CUSTOMER') {
        await STATE_ROWS(tx, [stateCode]);
        const c = await tx.customer.create({
          data: {
            code: await nextCustomerCode(tx), type: customerTypeFor(p.name), name: p.name.slice(0, 200), contactPerson: src.contact?.slice(0, 120) ?? null,
            mobile: party.mobile, email: party.email, stateCode, gstin: party.gstin, paymentTermsDays: party.creditDays ?? 30,
            notes: `Brought over from ${label} on ${tallyDate(isoDay(new Date()))}`,
            addresses: { create: [{ kind: 'BILLING', isDefault: true, line1: (lines[0] ?? '-').slice(0, 200), line2: lines.slice(1).join(', ').slice(0, 200) || null, city, pincode: src.pincode ?? '', stateCode, gstin: party.gstin }] },
          },
        });
        partyId = c.id;
        res.customersCreated++;
      } else {
        const s = await tx.supplier.create({
          data: {
            code: await nextSupplierCode(tx), name: p.name.slice(0, 200), addressLine1: (lines[0] ?? '-').slice(0, 200), addressLine2: lines.slice(1).join(', ').slice(0, 200) || null,
            city, pincode: src.pincode, stateCode, gstin: party.gstin, contactPerson: src.contact?.slice(0, 120) ?? null, mobile: party.mobile, email: party.email,
            paymentTermsDays: party.creditDays ?? 30,
          },
        });
        partyId = s.id;
        res.suppliersCreated++;
      }
      if (ledgerId) {
        // An earlier "ledger only" import: that ledger now belongs to the new party.
        await tx.ledger.update({ where: { id: ledgerId }, data: m.kind === 'NEW_CUSTOMER' ? { customerId: partyId, group: 'SUNDRY_DEBTORS' } : { supplierId: partyId, group: 'SUNDRY_CREDITORS' } });
      }
    }

    const opening = p.opening;
    if (ledgerId) {
      // ----- update an existing ledger
      const cur = await tx.ledger.findUniqueOrThrow({ where: { id: ledgerId } });
      const data: Record<string, unknown> = {};
      if (opening != null && !sameMoney(opening, num(cur.openingBalance))) data.openingBalance = opening;
      if (m.kind === 'LEDGER' && p.group && p.group !== cur.group) data.group = p.group;
      if (m.by === 'BANK' && normName(cur.name) !== normName(p.name)) data.name = await uniqueLedgerName(tx, p.name, null, cur.id);
      if ((p.group === 'BANK_ACCOUNTS' || cur.group === 'BANK_ACCOUNTS') && !cur.bankAccountNo && src.bankAccountNo) data.bankAccountNo = src.bankAccountNo.slice(0, 40);
      if ((p.group === 'BANK_ACCOUNTS' || cur.group === 'BANK_ACCOUNTS') && !cur.bankIfsc && src.bankIfsc && isValidIfsc(src.bankIfsc)) data.bankIfsc = src.bankIfsc;
      if (!cur.isActive && opening) data.isActive = true;
      if (Object.keys(data).length) {
        await tx.ledger.update({ where: { id: ledgerId }, data });
        if ('openingBalance' in data) { before[cur.name] = num(cur.openingBalance); after[cur.name] = opening!; }
      }
      if (p.action === 'UNCHANGED') res.ledgersUnchanged++; else res.ledgersUpdated++;
    } else {
      // ----- a new ledger: the party's, one of the app's own, or a plain one
      let id: string;
      if (partyId && party) {
        const l = party.side === 'CUSTOMER' ? await ledgerForCustomer(tx, partyId) : await ledgerForSupplier(tx, partyId);
        id = l.id;
        before[l.name] = num(l.openingBalance);
        if (opening != null) { await tx.ledger.update({ where: { id }, data: { openingBalance: opening } }); after[l.name] = opening; }
      } else if (m.systemKey) {
        id = (await systemLedgerIds(tx, [m.systemKey])).get(m.systemKey)!;
        const data: Record<string, unknown> = { openingBalance: opening ?? 0 };
        if (m.systemKey === 'BANK') {
          data.name = await uniqueLedgerName(tx, p.name, null, id);
          if (src.bankAccountNo) data.bankAccountNo = src.bankAccountNo.slice(0, 40);
          if (src.bankIfsc && isValidIfsc(src.bankIfsc)) data.bankIfsc = src.bankIfsc;
        }
        const l = await tx.ledger.update({ where: { id }, data });
        after[l.name] = opening ?? 0;
      } else {
        const bank = p.group === 'BANK_ACCOUNTS';
        const l = await tx.ledger.create({
          data: {
            name: await uniqueLedgerName(tx, p.name), group: p.group!, openingBalance: opening ?? 0, note: `Brought over from ${label}`,
            bankAccountNo: bank && src.bankAccountNo ? src.bankAccountNo.slice(0, 40) : null, bankIfsc: bank && src.bankIfsc && isValidIfsc(src.bankIfsc) ? src.bankIfsc : null,
          },
        });
        id = l.id;
        after[l.name] = opening ?? 0;
      }
      ledgerId = id;
      res.ledgersCreated++;
    }

    // ----- opening bills
    if (!p.bills || !partyId || !party) continue;
    if (party.side === 'CUSTOMER') {
      const c = await tx.customer.findUniqueOrThrow({ where: { id: partyId }, include: { addresses: true } });
      const billing = c.addresses.find((a) => a.kind === 'BILLING' && a.isDefault) ?? c.addresses.find((a) => a.kind === 'BILLING');
      const buyer = billing ? partySnapshot(c, billing) : { name: c.name, attn: null, addressLines: [], gstin: c.gstin, stateName: stateByCode(c.stateCode)?.name ?? c.stateCode, stateCode: c.stateCode, drugLicence: c.drugLicenceNo };
      const placeOfSupply = billing?.stateCode ?? c.stateCode;
      const taxType = placeOfSupply === settings.stateCode ? 'INTRA_STATE' as const : 'INTER_STATE' as const;
      for (const b of p.bills) {
        if (b.kind !== 'BILL' || b.action === 'UNCHANGED' || b.action === 'KEEP' || b.action === 'SKIP') { if (b.action === 'KEEP') res.billsKept++; continue; }
        const amount = round2(Math.abs(b.amount));
        const data = {
          financialYear: financialYear(b.date), date: dayToDate(b.date)!, dueDate: dayToDate(b.dueDate)!, grandTotal: amount, referenceNo: b.ref.slice(0, 100),
        };
        if (b.existingId) {
          await tx.invoice.update({ where: { id: b.existingId }, data });
          res.billsUpdated++;
        } else {
          await tx.invoice.create({
            data: {
              ...data, isOpening: true, number: await uniqueInvoiceNumber(tx, b.ref, c.code, null, prefixes), status: 'ISSUED', taxType, customerId: c.id,
              supplierSnapshot: company, buyerSnapshot: buyer, consigneeSnapshot: buyer, placeOfSupply,
              paymentTerms: `Opening balance (${label})`, otherReferences: `Pending bill brought over from ${label}`,
              taxableTotal: 0, cgstTotal: 0, sgstTotal: 0, igstTotal: 0, roundOff: 0, createdById: actor.id,
            },
          });
          res.billsCreated++;
        }
      }
      for (const r of p.removedBills) {
        if (r.blocked) { res.billsKept++; continue; }
        await tx.invoice.delete({ where: { id: r.id } });
        res.billsRemoved++;
      }
    } else {
      const s = await tx.supplier.findUniqueOrThrow({ where: { id: partyId } });
      const taxType = s.stateCode === settings.stateCode ? 'INTRA_STATE' as const : 'INTER_STATE' as const;
      for (const b of p.bills) {
        if (b.kind !== 'BILL' || b.action === 'UNCHANGED' || b.action === 'KEEP' || b.action === 'SKIP') { if (b.action === 'KEEP') res.billsKept++; continue; }
        const amount = round2(Math.abs(b.amount));
        const data = { billNo: b.ref.slice(0, 60), billDate: dayToDate(b.date)!, dueDate: dayToDate(b.dueDate)!, grandTotal: amount };
        if (b.existingId) {
          await tx.purchaseBill.update({ where: { id: b.existingId }, data });
          res.billsUpdated++;
        } else {
          await tx.purchaseBill.create({
            data: {
              ...data, isOpening: true, number: await uniqueBillNumber(tx, b.ref, s.code, null), supplierId: s.id, taxType,
              taxableTotal: 0, cgstTotal: 0, sgstTotal: 0, igstTotal: 0, roundOff: 0, status: 'ISSUED', note: `Opening balance bill brought over from ${label}`, createdById: actor.id,
            },
          });
          res.billsCreated++;
        }
      }
      for (const r of p.removedBills) {
        if (r.blocked) { res.billsKept++; continue; }
        await tx.purchaseBill.delete({ where: { id: r.id } });
        res.billsRemoved++;
      }
    }
  }

  const sum = await tx.ledger.aggregate({ _sum: { openingBalance: true } });
  // What the trial balance shows as "Difference in opening balances": ledger openings + opening stock (as in the preview).
  res.booksDifference = round2(num(sum._sum.openingBalance) + plan.totals.openingStock);
  const mapping = req.source === 'SHEET_LEDGERS' ? req.ledgerMapping : req.source === 'SHEET_BILLS' ? req.billMapping : null;
  await logActivity(tx, {
    actorId: actor.id, action: 'accounts.import', entityType: 'Ledger', entityId: '-', ip,
    summary: `Imported ${req.fileName} (${req.source === 'TALLY_XML' ? 'Tally XML' : req.source === 'SHEET_LEDGERS' ? 'ledgers from Excel' : 'pending bills from Excel'}): ${res.ledgersCreated} ledger(s) created, ${res.ledgersUpdated} updated, ${res.customersCreated} customer(s) and ${res.suppliersCreated} supplier(s) added, ${res.billsCreated} bill(s) added, ${res.billsUpdated} updated, ${res.billsRemoved} removed${res.booksDifference ? `; difference in opening balances ${drcr(res.booksDifference)}` : ''}`,
    before: { openings: before },
    after: { openings: after, source: req.source, fileName: req.fileName, mapping: mapping ?? null, headers: req.source !== 'TALLY_XML' ? await mappingHeaders(req) : null, result: res },
  });
  return { ...res, plan };
}

/** Header text of each mapped column, so the next file's columns can be matched by name. */
async function mappingHeaders(req: ImportRequest): Promise<Record<string, string> | null> {
  const m = req.source === 'SHEET_LEDGERS' ? req.ledgerMapping : req.billMapping;
  if (!m) return null;
  try {
    const sheets = await readSheets(req.file, req.fileName);
    const sheet = sheets.find((s) => s.name === m.sheet) ?? sheets[0];
    const header = sheet?.rows[m.headerRow - 1] ?? [];
    return Object.fromEntries(Object.entries(m.columns as Record<string, number | null | undefined>).filter(([, i]) => i != null && header[i!]).map(([f, i]) => [f, header[i!]!]));
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ reading a sheet for the mapping step

/** Remembered mapping of the last import of this kind (from the audit trail), matched to a new file by header names. */
async function lastMapping(db: Db, source: 'SHEET_LEDGERS' | 'SHEET_BILLS') {
  const logs = await db.activityLog.findMany({ where: { action: 'accounts.import' }, orderBy: { createdAt: 'desc' }, take: 30, select: { after: true } });
  for (const l of logs) {
    const a = l.after as { source?: string; mapping?: Record<string, unknown> | null; headers?: Record<string, string> | null } | null;
    if (a?.source === source && a.mapping) return { mapping: a.mapping, headers: a.headers ?? {} };
  }
  return null;
}

/** First rows of each sheet with a guessed header row and column mapping, for the mapping screen. */
export async function readSheetForMapping(db: Db, file: Buffer, fileName: string) {
  let sheets: Sheet[];
  try {
    sheets = await readSheets(file, fileName);
  } catch (e) {
    throw bad(e instanceof Error ? e.message : String(e));
  }
  if (!sheets.length) throw bad('The file is empty');
  const [lastLedgers, lastBills] = await Promise.all([lastMapping(db, 'SHEET_LEDGERS'), lastMapping(db, 'SHEET_BILLS')]);
  const remember = <F extends string>(header: string[], guess: Partial<Record<F, number | null>>, last: { headers: Record<string, string> } | null) => {
    if (!last) return { columns: guess, remembered: false };
    const out: Partial<Record<F, number | null>> = { ...guess };
    let hits = 0;
    for (const [f, h] of Object.entries(last.headers)) {
      const i = header.findIndex((x) => normName(x) === normName(h));
      if (i >= 0) {
        for (const k of Object.keys(out) as F[]) if (out[k] === i) out[k] = null;
        out[f as F] = i;
        hits++;
      }
    }
    return { columns: out, remembered: hits > 0 };
  };
  return {
    fileName,
    sheets: sheets.map((s) => {
      const lh = guessHeaderRow(s.rows, 'ledgers');
      const bh = guessHeaderRow(s.rows, 'bills');
      const lHeader = s.rows[lh - 1] ?? [];
      const bHeader = s.rows[bh - 1] ?? [];
      const width = Math.min(40, Math.max(0, ...s.rows.slice(0, 60).map((r) => r.length)));
      return {
        name: s.name,
        rowCount: s.rows.length,
        width,
        rows: s.rows.slice(0, 40).map((r) => Array.from({ length: width }, (_, i) => (r[i] ?? '').slice(0, 80))),
        ledgers: { headerRow: lh, ...remember(lHeader, guessLedgerColumns(lHeader), lastLedgers) },
        bills: { headerRow: bh, ...remember(bHeader, guessBillColumns(bHeader), lastBills) },
      };
    }),
    last: {
      ledgers: (lastLedgers?.mapping as { defaultGroup?: string | null; plainAmount?: string } | undefined) ? { defaultGroup: (lastLedgers!.mapping as { defaultGroup?: string | null }).defaultGroup ?? null, plainAmount: (lastLedgers!.mapping as { plainAmount?: string }).plainAmount ?? 'AUTO' } : null,
      bills: lastBills ? { side: (lastBills.mapping as { side?: string }).side ?? 'RECEIVABLE' } : null,
    },
  };
}

/** For screens: the app's groups as choices. */
export const GROUP_CHOICES = ACCOUNT_GROUPS.map((g) => ({ key: g.key, name: g.name, nature: g.nature }));
