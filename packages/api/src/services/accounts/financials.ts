/**
 * Final accounts the way Tally shows them, with inventory integrated:
 *  - Trial Balance (group-wise, as on a date)
 *  - Profit & Loss A/c for a period (T-format: trading part to Gross Profit, then Net Profit)
 *  - Balance Sheet as on a date (Liabilities | Assets), which always balances
 *  - Group Summary, ledger list with balances, Cash / Bank book summary, the accounts home figures.
 *
 * Sign convention: + Debit, − Credit (as everywhere in accounts). Cancelled vouchers never count.
 *
 * Stock: Opening and Closing Stock come from the stock register (stock-value.ts), as in Tally with
 * "integrate accounts and inventory". Tally counts the opening stock as part of the opening balances, so
 * "Difference in opening balances" = ledger openings + opening stock (as on the day before the books start).
 * When the ledger openings were entered from Tally they already include the stock on the Cr side (capital),
 * and the difference is nil. The Trial Balance shows the Opening Stock under Stock-in-Hand (closing stock is
 * not a ledger; it appears only in the Profit & Loss and the Balance Sheet), so its difference agrees.
 *
 * Profit & Loss ledgers are not closed at year end in this app: the Balance Sheet's "Profit & Loss A/c"
 * shows the profit of earlier periods (since the books start) as its opening balance and this financial
 * year's profit as the current period, which is exactly the Profit & Loss for that period.
 */
import {
  ACCOUNT_GROUPS, accountGroup, addDays, creditPart, debitPart, financialYear, financialYearRange, istDateString, isCashBankGroup,
  openingDifferenceLine, round2, toPaise, type AccountNature,
} from '@kush/core';
import type { Db } from '@kush/db';
import { isoDay, num } from '../num';
import { getSettings } from '../settings';
import { booksStart } from './reports';
import { stockValueAsOf } from './stock-value';

const sum = (xs: number[]) => xs.reduce((t, x) => t + toPaise(x), 0) / 100;

// ------------------------------------------------------------------ ledger movements

interface Move { debit: number; credit: number }

/** Debit and credit totals per ledger for vouchers dated in [from, to] (from = null: from the beginning). */
export async function ledgerMovements(db: Db, from: string | null, to: string): Promise<Map<string, Move>> {
  const rows = await db.$queryRawUnsafe<{ ledgerId: string; dr: string; cr: string }[]>(
    `SELECT e."ledgerId",
            COALESCE(SUM(CASE WHEN e."amount" > 0 THEN e."amount" ELSE 0 END), 0)::text AS dr,
            COALESCE(SUM(CASE WHEN e."amount" < 0 THEN -e."amount" ELSE 0 END), 0)::text AS cr
       FROM "VoucherEntry" e JOIN "Voucher" v ON v."id" = e."voucherId"
      WHERE v."cancelled" = false AND v."date" <= $1::date ${from ? 'AND v."date" >= $2::date' : ''}
      GROUP BY e."ledgerId"`,
    to, ...(from ? [from] : []),
  );
  return new Map(rows.map((r) => [r.ledgerId, { debit: round2(Number(r.dr)), credit: round2(Number(r.cr)) }]));
}

const net = (m: Move | undefined) => (m ? round2(m.debit - m.credit) : 0);

type LedgerRow = { id: string; name: string; group: string; openingBalance: number; isActive: boolean; systemKey: string | null; customerId: string | null; supplierId: string | null };
async function allLedgers(db: Db): Promise<LedgerRow[]> {
  const rows = await db.ledger.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, group: true, openingBalance: true, isActive: true, systemKey: true, customerId: true, supplierId: true } });
  return rows.map((l) => ({ ...l, group: accountGroup(l.group) ? l.group : 'SUSPENSE', openingBalance: num(l.openingBalance) }));
}

/** A small per-call cache so a report asks for each date's stock value once. */
function stockMemo(db: Db, booksFrom: string | null) {
  const cache = new Map<string, Promise<number>>();
  return (day: string) => {
    let p = cache.get(day);
    if (!p) { p = stockValueAsOf(db, day, { booksFrom }).then((s) => s.value); cache.set(day, p); }
    return p;
  };
}
type StockAt = ReturnType<typeof stockMemo>;

async function context(db: Db) {
  const s = await getSettings(db);
  const booksFrom = isoDay(s.booksFrom);
  const start = await booksStart(db);
  return { booksFrom, start, stockAt: stockMemo(db, start), openingStockDay: addDays(start, -1) };
}

// ------------------------------------------------------------------ group tree

export interface TreeLedger { id: string | null; name: string; amount: number }
export interface TreeGroup { key: string; name: string; nature: AccountNature; amount: number; groups: TreeGroup[]; ledgers: TreeLedger[] }

/**
 * Groups (sub-groups nested under their primary group) with their ledgers and totals. `amount` is
 * whatever the caller measures (signed closing, a period's net, …); empty groups are dropped unless kept.
 */
function groupTree(items: { id: string | null; name: string; group: string; amount: number }[], opts: { keepZeroLedgers?: boolean; keepEmpty?: boolean; only?: readonly string[] } = {}): TreeGroup[] {
  const own = new Map<string, TreeLedger[]>();
  for (const l of items) {
    if (!opts.keepZeroLedgers && toPaise(l.amount) === 0) continue;
    own.set(l.group, [...(own.get(l.group) ?? []), { id: l.id, name: l.name, amount: round2(l.amount) }]);
  }
  const build = (key: string): TreeGroup => {
    const g = accountGroup(key)!;
    const groups = ACCOUNT_GROUPS.filter((c) => c.parent === key).map((c) => build(c.key)).filter((c) => opts.keepEmpty || c.groups.length || c.ledgers.length || toPaise(c.amount) !== 0);
    const ledgers = own.get(key) ?? [];
    return { key, name: g.name, nature: g.nature, groups, ledgers, amount: round2(sum([...ledgers.map((l) => l.amount), ...groups.map((c) => c.amount)])) };
  };
  return ACCOUNT_GROUPS.filter((g) => g.parent === null && (!opts.only || opts.only.includes(g.key)))
    .map((g) => build(g.key))
    .filter((g) => opts.keepEmpty || g.groups.length || g.ledgers.length || toPaise(g.amount) !== 0);
}

/** Put a stock line (Opening / Closing Stock) under Current Assets → Stock-in-Hand. */
function addStockLine(tree: TreeGroup[], name: string, amount: number) {
  if (toPaise(amount) === 0) return tree;
  let ca = tree.find((g) => g.key === 'CURRENT_ASSETS');
  if (!ca) {
    ca = { key: 'CURRENT_ASSETS', name: accountGroup('CURRENT_ASSETS')!.name, nature: 'ASSET', amount: 0, groups: [], ledgers: [] };
    const at = ACCOUNT_GROUPS.findIndex((g) => g.key === 'CURRENT_ASSETS');
    const pos = tree.findIndex((g) => ACCOUNT_GROUPS.findIndex((x) => x.key === g.key) > at);
    tree.splice(pos < 0 ? tree.length : pos, 0, ca);
  }
  let sih = ca.groups.find((g) => g.key === 'STOCK_IN_HAND');
  if (!sih) {
    sih = { key: 'STOCK_IN_HAND', name: accountGroup('STOCK_IN_HAND')!.name, nature: 'ASSET', amount: 0, groups: [], ledgers: [] };
    const order = ACCOUNT_GROUPS.map((g) => g.key);
    ca.groups.push(sih);
    ca.groups.sort((a, b) => order.indexOf(a.key as never) - order.indexOf(b.key as never));
  }
  sih.ledgers.unshift({ id: null, name, amount: round2(amount) });
  sih.amount = round2(sih.amount + amount);
  ca.amount = round2(ca.amount + amount);
  return tree;
}

/** The other sign, never a "-0". */
const flip = (n: number) => (toPaise(n) === 0 ? 0 : round2(-n));
/** Flip a tree's sign (liabilities and incomes are shown as positive credits). */
function negate(g: TreeGroup): TreeGroup {
  return { ...g, amount: flip(g.amount), groups: g.groups.map(negate), ledgers: g.ledgers.map((l) => ({ ...l, amount: flip(l.amount) })) };
}

// ------------------------------------------------------------------ trial balance

export interface TbRow { key: string; ledgerId: string | null; name: string; level: number; kind: 'group' | 'ledger'; debit: number; credit: number }

/**
 * Trial Balance as on a date, Tally's group-wise layout: primary groups, their sub-groups and ledgers with
 * the closing balance on the Dr or Cr side, the Opening Stock under Stock-in-Hand, and "Difference in opening
 * balances" when the openings (ledgers + opening stock) don't net to zero. Totals add the primary groups.
 */
export async function booksTrialBalance(db: Db, opts: { asOf?: string | null } = {}) {
  const asOf = opts.asOf || istDateString();
  const ctx = await context(db);
  const [ledgers, moves, openingStock] = await Promise.all([allLedgers(db), ledgerMovements(db, null, asOf), ctx.stockAt(ctx.openingStockDay)]);
  const openingTotal = sum(ledgers.map((l) => l.openingBalance));
  const tree = addStockLine(groupTree(ledgers.map((l) => ({ id: l.id, name: l.name, group: l.group, amount: round2(l.openingBalance + net(moves.get(l.id))) }))), 'Opening Stock', openingStock);
  const rows: TbRow[] = [];
  const walk = (g: TreeGroup, level: number) => {
    rows.push({ key: g.key, ledgerId: null, name: g.name, level, kind: 'group', debit: debitPart(g.amount), credit: creditPart(g.amount) });
    for (const c of g.groups) walk(c, level + 1);
    for (const l of g.ledgers) rows.push({ key: `${g.key}:${l.id ?? l.name}`, ledgerId: l.id, name: l.name, level: level + 1, kind: 'ledger', debit: debitPart(l.amount), credit: creditPart(l.amount) });
  };
  for (const g of tree) walk(g, 0);
  const diffBase = round2(openingTotal + openingStock);
  const openingDifference = diffBase !== 0 ? openingDifferenceLine(diffBase) : null;
  const totals = {
    debit: round2(sum(tree.map((g) => debitPart(g.amount))) + (openingDifference?.debit ?? 0)),
    credit: round2(sum(tree.map((g) => creditPart(g.amount))) + (openingDifference?.credit ?? 0)),
  };
  return { asOf, booksFrom: ctx.start, groups: tree, rows, openingStock, openingLedgerTotal: openingTotal, openingDifference, totals };
}

// ------------------------------------------------------------------ profit & loss

export interface TSideLine { key: string; label: string; amount: number; kind: 'stock' | 'group' | 'profit' | 'loss'; ledgers?: TreeLedger[] }

const PL_GROUPS = ['SALES', 'PURCHASE', 'DIRECT_INCOMES', 'DIRECT_EXPENSES', 'INDIRECT_INCOMES', 'INDIRECT_EXPENSES'] as const;

async function computePL(db: Db, ctx: Awaited<ReturnType<typeof context>>, from: string, to: string) {
  const [ledgers, moves, openingStock, closingStock] = await Promise.all([allLedgers(db), ledgerMovements(db, from, to), ctx.stockAt(addDays(from, -1)), ctx.stockAt(to)]);
  // Expenses as Dr positive, incomes as Cr positive.
  const tree = groupTree(ledgers.map((l) => ({ id: l.id, name: l.name, group: l.group, amount: net(moves.get(l.id)) })), { only: PL_GROUPS, keepEmpty: true });
  const shown = new Map(tree.map((g) => [g.key, g.nature === 'INCOME' ? negate(g) : g]));
  const amt = (k: (typeof PL_GROUPS)[number]) => shown.get(k)?.amount ?? 0;
  const line = (k: (typeof PL_GROUPS)[number]): TSideLine => ({ key: k, label: accountGroup(k)!.name, amount: amt(k), kind: 'group', ledgers: shown.get(k)?.ledgers ?? [] });

  const tradingDr = round2(openingStock + amt('PURCHASE') + amt('DIRECT_EXPENSES'));
  const tradingCr = round2(amt('SALES') + amt('DIRECT_INCOMES') + closingStock);
  const grossProfit = round2(tradingCr - tradingDr);
  const netProfit = round2(grossProfit + amt('INDIRECT_INCOMES') - amt('INDIRECT_EXPENSES'));
  const tradingTotal = round2(Math.max(tradingDr, tradingCr));

  const trading = {
    debit: [
      { key: 'OPENING_STOCK', label: 'Opening Stock', amount: openingStock, kind: 'stock' } as TSideLine,
      line('PURCHASE'), line('DIRECT_EXPENSES'),
      ...(grossProfit > 0 ? [{ key: 'GROSS_PROFIT', label: 'Gross Profit c/o', amount: grossProfit, kind: 'profit' } as TSideLine] : []),
    ],
    credit: [
      line('SALES'), line('DIRECT_INCOMES'),
      { key: 'CLOSING_STOCK', label: 'Closing Stock', amount: closingStock, kind: 'stock' } as TSideLine,
      ...(grossProfit < 0 ? [{ key: 'GROSS_LOSS', label: 'Gross Loss c/o', amount: -grossProfit, kind: 'loss' } as TSideLine] : []),
    ],
    total: tradingTotal,
  };
  const plDr = round2((grossProfit < 0 ? -grossProfit : 0) + amt('INDIRECT_EXPENSES') + (netProfit > 0 ? netProfit : 0));
  const plCr = round2((grossProfit > 0 ? grossProfit : 0) + amt('INDIRECT_INCOMES') + (netProfit < 0 ? -netProfit : 0));
  const profitLoss = {
    debit: [
      ...(grossProfit < 0 ? [{ key: 'GROSS_LOSS_BF', label: 'Gross Loss b/f', amount: -grossProfit, kind: 'loss' } as TSideLine] : []),
      line('INDIRECT_EXPENSES'),
      ...(netProfit > 0 ? [{ key: 'NET_PROFIT', label: 'Nett Profit', amount: netProfit, kind: 'profit' } as TSideLine] : []),
    ],
    credit: [
      ...(grossProfit > 0 ? [{ key: 'GROSS_PROFIT_BF', label: 'Gross Profit b/f', amount: grossProfit, kind: 'profit' } as TSideLine] : []),
      line('INDIRECT_INCOMES'),
      ...(netProfit < 0 ? [{ key: 'NET_LOSS', label: 'Nett Loss', amount: -netProfit, kind: 'loss' } as TSideLine] : []),
    ],
    total: round2(Math.max(plDr, plCr)),
  };
  return {
    from, to, openingStock, closingStock, grossProfit, netProfit, trading, profitLoss,
    totals: {
      sales: amt('SALES'), purchases: amt('PURCHASE'), directExpenses: amt('DIRECT_EXPENSES'), directIncomes: amt('DIRECT_INCOMES'),
      indirectExpenses: amt('INDIRECT_EXPENSES'), indirectIncomes: amt('INDIRECT_INCOMES'),
      costOfGoodsSold: round2(openingStock + amt('PURCHASE') + amt('DIRECT_EXPENSES') - closingStock),
    },
  };
}

/** Profit & Loss A/c for a period (default: the books start / this financial year to today). */
export async function profitAndLoss(db: Db, opts: { from?: string | null; to?: string | null } = {}) {
  const ctx = await context(db);
  const to = opts.to || istDateString();
  const from = opts.from || currentPeriodStart(to, ctx.start);
  return computePL(db, ctx, from, to);
}

/** This financial year's start, or the books start when the books began later in the year. */
function currentPeriodStart(asOf: string, booksStartDay: string) {
  const fyStart = financialYearRange(financialYear(asOf)).start;
  return booksStartDay > fyStart && booksStartDay <= asOf ? booksStartDay : fyStart;
}

// ------------------------------------------------------------------ balance sheet

export interface BsLine { key: string; label: string; amount: number; kind: 'group' | 'pl' | 'difference'; groups?: TreeGroup[]; ledgers?: TreeLedger[]; detail?: { label: string; amount: number }[] }

const LIABILITY_GROUPS = ['CAPITAL', 'LOANS_LIABILITY', 'CURRENT_LIABILITIES', 'SUSPENSE'] as const;
const ASSET_GROUPS = ['FIXED_ASSETS', 'INVESTMENTS', 'CURRENT_ASSETS'] as const;

/**
 * Balance Sheet as on a date. Liabilities: Capital, Loans, Current Liabilities (Duties & Taxes, Sundry
 * Creditors…), Suspense, the Profit & Loss A/c (opening balance + current period). Assets: Fixed Assets,
 * Investments, Current Assets with the Closing Stock under Stock-in-Hand. A group stays on its own side
 * with a minus when its balance is the other way round, as in Tally. "Difference in opening balances"
 * closes any gap left by the openings, so the two sides always agree.
 */
export async function balanceSheet(db: Db, opts: { asOf?: string | null } = {}) {
  const asOf = opts.asOf || istDateString();
  const ctx = await context(db);
  const periodStart = currentPeriodStart(asOf, ctx.start);
  const [ledgers, moves, closingStock, openingStock, current] = await Promise.all([
    allLedgers(db), ledgerMovements(db, null, asOf), ctx.stockAt(asOf), ctx.stockAt(ctx.openingStockDay), computePL(db, ctx, periodStart, asOf),
  ]);
  const closing = (l: LedgerRow) => round2(l.openingBalance + net(moves.get(l.id)));
  const items = ledgers.map((l) => ({ id: l.id, name: l.name, group: l.group, amount: closing(l) }));
  const liabTree = groupTree(items, { only: LIABILITY_GROUPS }).map(negate);
  const assetTree = addStockLine(groupTree(items, { only: ASSET_GROUPS }), 'Closing Stock', closingStock);
  const plLedgerTotal = sum(ledgers.filter((l) => (PL_GROUPS as readonly string[]).includes(l.group)).map(closing));
  const plTotal = round2(-plLedgerTotal + closingStock - openingStock);
  const plOpening = round2(plTotal - current.netProfit);
  const openingTotal = sum(ledgers.map((l) => l.openingBalance));
  const diffBase = round2(openingTotal + openingStock);
  const diff = diffBase !== 0 ? openingDifferenceLine(diffBase) : null;

  const groupLine = (g: TreeGroup): BsLine => ({ key: g.key, label: g.name, amount: g.amount, kind: 'group', groups: g.groups, ledgers: g.ledgers });
  const plLine: BsLine = {
    key: 'PROFIT_LOSS', label: 'Profit & Loss A/c', amount: Math.abs(plTotal), kind: 'pl',
    detail: [{ label: 'Opening Balance', amount: plTotal >= 0 ? plOpening : -plOpening }, { label: 'Current Period', amount: plTotal >= 0 ? current.netProfit : -current.netProfit }],
  };
  const diffLine = (amount: number): BsLine => ({ key: 'OPENING_DIFFERENCE', label: 'Difference in opening balances', amount, kind: 'difference' });
  // Profit & Loss sits with the capital (it is the owner's); a loss goes on the assets side, as in Tally.
  const liabilities: BsLine[] = [];
  for (const g of liabTree) {
    liabilities.push(groupLine(g));
    if (g.key === 'CAPITAL' && plTotal > 0) liabilities.push(plLine);
  }
  if (plTotal > 0 && !liabilities.includes(plLine)) liabilities.splice(0, 0, plLine);
  if (diff?.credit) liabilities.push(diffLine(diff.credit));
  const assets: BsLine[] = assetTree.map(groupLine);
  if (plTotal < 0) assets.push(plLine);
  if (diff?.debit) assets.push(diffLine(diff.debit));
  const totals = { liabilities: sum(liabilities.map((l) => l.amount)), assets: sum(assets.map((l) => l.amount)) };
  return {
    asOf, periodStart, booksFrom: ctx.start, liabilities, assets, totals, closingStock, openingStock,
    profitLoss: { opening: plOpening, currentPeriod: current.netProfit, total: plTotal },
    netProfit: current.netProfit, openingDifference: diff,
  };
}

// ------------------------------------------------------------------ group summary, ledger list, cash / bank

export interface SummaryRow { kind: 'group' | 'ledger' | 'stock'; key: string; ledgerId: string | null; name: string; opening: number; debit: number; credit: number; closing: number }

/**
 * Group Summary for a period: the group's sub-groups and ledgers with opening balance, debits, credits and
 * closing balance (+ Dr / − Cr). Stock-in-Hand also shows the stock value at the start and end.
 */
export async function groupSummary(db: Db, opts: { group: string; from?: string | null; to?: string | null }) {
  const g = accountGroup(opts.group);
  if (!g) throw new Error('Unknown group');
  const ctx = await context(db);
  const to = opts.to || istDateString();
  const from = opts.from || ctx.start;
  const [ledgers, before, period] = await Promise.all([allLedgers(db), ledgerMovements(db, null, addDays(from, -1)), ledgerMovements(db, from, to)]);
  const row = (l: LedgerRow): SummaryRow => {
    const opening = round2(l.openingBalance + net(before.get(l.id)));
    const m = period.get(l.id) ?? { debit: 0, credit: 0 };
    return { kind: 'ledger', key: l.id, ledgerId: l.id, name: l.name, opening, debit: m.debit, credit: m.credit, closing: round2(opening + m.debit - m.credit) };
  };
  const kids = (key: string): string[] => [key, ...ACCOUNT_GROUPS.filter((c) => c.parent === key).flatMap((c) => kids(c.key))];
  const stockRow = async (): Promise<SummaryRow> => {
    const [o, c] = await Promise.all([ctx.stockAt(addDays(from, -1)), ctx.stockAt(to)]);
    return { kind: 'stock', key: 'STOCK', ledgerId: null, name: 'Closing Stock', opening: o, debit: 0, credit: 0, closing: c };
  };
  const total = (rs: SummaryRow[], name: string, key: string): SummaryRow => ({
    kind: 'group', key, ledgerId: null, name,
    opening: sum(rs.map((r) => r.opening)), debit: sum(rs.map((r) => r.debit)), credit: sum(rs.map((r) => r.credit)), closing: sum(rs.map((r) => r.closing)),
  });
  const rows: SummaryRow[] = [];
  for (const c of ACCOUNT_GROUPS.filter((x) => x.parent === g.key)) {
    const inside = ledgers.filter((l) => kids(c.key).includes(l.group)).map(row);
    if (c.key === 'STOCK_IN_HAND') inside.push(await stockRow());
    const t = total(inside, c.name, c.key);
    if (inside.some((r) => r.opening || r.debit || r.credit || r.closing)) rows.push(t);
  }
  const own = ledgers.filter((l) => l.group === g.key).map(row).filter((r) => r.opening || r.debit || r.credit || r.closing);
  if (g.key === 'STOCK_IN_HAND') own.unshift(await stockRow());
  rows.push(...own);
  return { group: { key: g.key, name: g.name, nature: g.nature, parent: g.parent }, from, to, rows, totals: total(rows, 'Grand Total', 'TOTAL') };
}

/** Every ledger with its opening (as on the books start), debits, credits and closing balance as on a date. */
export async function ledgerList(db: Db, opts: { asOf?: string | null; group?: string | null; q?: string | null; includeInactive?: boolean } = {}) {
  const asOf = opts.asOf || istDateString();
  const [ledgers, moves] = await Promise.all([allLedgers(db), ledgerMovements(db, null, asOf)]);
  const q = opts.q?.trim().toLowerCase();
  return ledgers
    .filter((l) => (opts.includeInactive || l.isActive) && (!opts.group || l.group === opts.group || accountGroup(l.group)?.parent === opts.group) && (!q || l.name.toLowerCase().includes(q)))
    .map((l) => {
      const m = moves.get(l.id) ?? { debit: 0, credit: 0 };
      const g = accountGroup(l.group)!;
      return {
        id: l.id, name: l.name, group: l.group, groupName: g.name, nature: g.nature, isActive: l.isActive, isCashBank: isCashBankGroup(l.group),
        kind: l.systemKey ? ('SYSTEM' as const) : l.customerId || l.supplierId ? ('PARTY' as const) : ('MANUAL' as const),
        opening: l.openingBalance, debit: m.debit, credit: m.credit, closing: round2(l.openingBalance + m.debit - m.credit),
      };
    });
}

/** Cash Book / Bank Book summary for a period: each cash or bank ledger with opening, receipts (Dr), payments (Cr), closing. */
export async function cashBankSummary(db: Db, opts: { kind?: 'CASH' | 'BANK' | null; from?: string | null; to?: string | null } = {}) {
  const ctx = await context(db);
  const to = opts.to || istDateString();
  const from = opts.from || `${to.slice(0, 8)}01`;
  const groups = opts.kind === 'CASH' ? ['CASH_IN_HAND'] : opts.kind === 'BANK' ? ['BANK_ACCOUNTS'] : ['CASH_IN_HAND', 'BANK_ACCOUNTS'];
  const [ledgers, before, period] = await Promise.all([allLedgers(db), ledgerMovements(db, null, addDays(from, -1)), ledgerMovements(db, from, to)]);
  const rows = ledgers.filter((l) => groups.includes(l.group)).map((l) => {
    const opening = round2(l.openingBalance + net(before.get(l.id)));
    const m = period.get(l.id) ?? { debit: 0, credit: 0 };
    return { id: l.id, name: l.name, group: l.group, kind: l.group === 'CASH_IN_HAND' ? ('CASH' as const) : ('BANK' as const), isActive: l.isActive, opening, receipts: m.debit, payments: m.credit, closing: round2(opening + m.debit - m.credit) };
  }).filter((r) => r.isActive || r.opening || r.receipts || r.payments || r.closing);
  return {
    from, to, booksFrom: ctx.start, rows,
    totals: { opening: sum(rows.map((r) => r.opening)), receipts: sum(rows.map((r) => r.receipts)), payments: sum(rows.map((r) => r.payments)), closing: sum(rows.map((r) => r.closing)) },
  };
}

/**
 * The accounts home: cash and bank balances, what customers owe (Sundry Debtors) and what we owe suppliers
 * (Sundry Creditors), and this month's sales, purchases, expenses and net profit (stock included).
 */
export async function booksOverview(db: Db, opts: { today?: string } = {}) {
  const today = opts.today || istDateString();
  const monthStart = `${today.slice(0, 8)}01`;
  // The same days of last month (1st to today's day number, or that month's end), for "up / down vs last month".
  const prevEnd = addDays(monthStart, -1);
  const prevStart = `${prevEnd.slice(0, 8)}01`;
  const prevTo = `${prevEnd.slice(0, 8)}${String(Math.min(Number(today.slice(8, 10)), Number(prevEnd.slice(8, 10)))).padStart(2, '0')}`;
  const ctx = await context(db);
  const [ledgers, moves, month, prev, settings] = await Promise.all([
    allLedgers(db), ledgerMovements(db, null, today), computePL(db, ctx, monthStart, today), computePL(db, ctx, prevStart, prevTo), getSettings(db),
  ]);
  const closing = (l: LedgerRow) => round2(l.openingBalance + net(moves.get(l.id)));
  const pick = (group: string) => ledgers.filter((l) => l.group === group && (l.isActive || closing(l) !== 0)).map((l) => ({ id: l.id, name: l.name, closing: closing(l) }));
  const cash = pick('CASH_IN_HAND');
  const bank = pick('BANK_ACCOUNTS');
  const debtors = ledgers.filter((l) => l.group === 'SUNDRY_DEBTORS').map(closing);
  const creditors = ledgers.filter((l) => l.group === 'SUNDRY_CREDITORS').map(closing);
  return {
    today, booksFrom: ctx.start, lockedUntil: isoDay(settings.booksLockedUntil),
    cash, bank, cashTotal: sum(cash.map((c) => c.closing)), bankTotal: sum(bank.map((b) => b.closing)),
    receivables: sum(debtors), payables: round2(-sum(creditors)),
    month: {
      from: monthStart, to: today, sales: month.totals.sales, purchases: month.totals.purchases,
      expenses: round2(month.totals.directExpenses + month.totals.indirectExpenses), grossProfit: month.grossProfit, netProfit: month.netProfit,
    },
    prevMonth: {
      from: prevStart, to: prevTo, sales: prev.totals.sales, purchases: prev.totals.purchases,
      expenses: round2(prev.totals.directExpenses + prev.totals.indirectExpenses), grossProfit: prev.grossProfit, netProfit: prev.netProfit,
    },
  };
}
