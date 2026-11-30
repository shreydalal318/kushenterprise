/**
 * Books & reports (Tally's Display menu): Trial Balance, Profit & Loss, Balance Sheet, Group Summary, Cash /
 * Bank Book, Ledger, Day Book, Sales / Purchase Register, GSTR-3B, the accounts home, and "record an expense".
 * Reading needs VIEW_ACCOUNTS (the owner always has it); entering needs MANAGE_ACCOUNTS.
 */
import { TRPCError } from '@trpc/server';
import { ACCOUNT_GROUP_KEYS, accountGroup, can, isCashBankGroup, isOwner, VOUCHER_TYPE_LABEL, VOUCHER_TYPES } from '@kush/core';
import { z } from 'zod';
import {
  balanceSheet, booksOverview, booksTrialBalance, cashBankSummary, groupSummary, ledgerList, profitAndLoss,
} from '../services/accounts/financials';
import { gstr3b } from '../services/accounts/gst3b';
import { booksLockedUntil } from '../services/accounts/lock';
import { booksDayBook, purchaseRegister, salesRegister } from '../services/accounts/registers';
import { ledgerReport } from '../services/accounts/reports';
import { stockValueAsOf } from '../services/accounts/stock-value';
import { recordExpense } from '../services/accounts/vouchers';
import { systemLedgerIds } from '../services/accounts/ledgers';
import { isoDay, num } from '../services/num';
import { anyPermissionProcedure, permissionProcedure, router } from '../trpc';

const view = permissionProcedure('VIEW_ACCOUNTS');
const manage = permissionProcedure('MANAGE_ACCOUNTS');
const viewOrManage = anyPermissionProcedure('VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS');
const tx60 = { timeout: 60_000 };

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date');
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a month (YYYY-MM)');
const period = z.object({ from: isoDate.optional(), to: isoDate.optional() })
  .refine((p) => !p.from || !p.to || p.from <= p.to, { message: 'The start date is after the end date', path: ['from'] });
const asOfInput = z.object({ asOf: isoDate.optional() }).optional();
const groupKey = z.enum(ACCOUNT_GROUP_KEYS as [string, ...string[]], { message: 'Choose a group' });
const LIMIT = 99_99_99_99_999;
const money = z.coerce.number().min(0).max(LIMIT).transform((n) => Math.round(n * 100) / 100);

export const expenseInput = z.object({
  date: isoDate,
  paidFromId: z.string().min(1, 'Choose where the money was paid from'),
  narration: z.string().trim().max(500).optional().nullable().transform((v) => (v ? v : null)),
  lines: z.array(z.object({ ledgerId: z.string().min(1, 'Choose what it was for'), amount: money.refine((n) => n > 0, 'Enter the amount') })).min(1, 'Add what the money was spent on').max(20),
  gstRate: z.union([z.null(), z.coerce.number().min(0).max(40)]).optional(),
  interState: z.boolean().default(false),
});

export const booksRouter = router({
  /** Accounts home: cash and bank balances, receivables, payables, this month's sales / purchases / expenses / net profit. */
  overview: view.query(({ ctx }) => booksOverview(ctx.db)),

  trialBalance: view.input(asOfInput).query(({ ctx, input }) => booksTrialBalance(ctx.db, input ?? {})),
  profitLoss: view.input(period.optional()).query(({ ctx, input }) => profitAndLoss(ctx.db, input ?? {})),
  balanceSheet: view.input(asOfInput).query(({ ctx, input }) => balanceSheet(ctx.db, input ?? {})),
  groupSummary: view.input(z.object({ group: groupKey, from: isoDate.optional(), to: isoDate.optional() })).query(({ ctx, input }) => groupSummary(ctx.db, input)),

  /** Every ledger with opening, debits, credits and closing balance as on a date. */
  ledgers: view.input(z.object({ asOf: isoDate.optional(), group: groupKey.optional(), q: z.string().trim().max(100).optional(), includeInactive: z.boolean().default(false) }).optional())
    .query(({ ctx, input }) => ledgerList(ctx.db, input ?? {})),

  /** One ledger's account (Tally's Ledger Vouchers) with what the ledger is. */
  ledger: view.input(z.object({ ledgerId: z.string().min(1), from: isoDate.optional(), to: isoDate.optional() })).query(async ({ ctx, input }) => {
    const l = await ctx.db.ledger.findUnique({ where: { id: input.ledgerId } });
    if (!l) throw new TRPCError({ code: 'NOT_FOUND', message: 'Ledger not found' });
    const rep = await ledgerReport(ctx.db, input.ledgerId, input);
    return {
      ...rep,
      info: {
        openingBalance: num(l.openingBalance), isActive: l.isActive, isCashBank: isCashBankGroup(l.group), nature: accountGroup(l.group)?.nature ?? null,
        bankAccountNo: l.bankAccountNo, bankIfsc: l.bankIfsc, note: l.note, kind: l.systemKey ? 'SYSTEM' : l.customerId || l.supplierId ? 'PARTY' : 'MANUAL',
      },
    };
  }),

  /** Cash Book / Bank Book: the cash and bank ledgers with opening, receipts, payments and closing for a period. */
  cashBank: view.input(z.object({ kind: z.enum(['CASH', 'BANK']).optional(), from: isoDate.optional(), to: isoDate.optional() }).optional())
    .query(({ ctx, input }) => cashBankSummary(ctx.db, input ?? {})),

  dayBook: view.input(z.object({
    from: isoDate.optional(), to: isoDate.optional(), type: z.enum(VOUCHER_TYPES).optional(), ledgerId: z.string().optional(),
    limit: z.number().int().min(1).max(5000).default(1000),
  }).optional()).query(({ ctx, input }) => booksDayBook(ctx.db, input ?? {})),

  salesRegister: view.input(z.object({ from: isoDate.optional(), to: isoDate.optional(), month: month.optional() }).optional()).query(({ ctx, input }) => salesRegister(ctx.db, input ?? {})),
  purchaseRegister: view.input(z.object({ from: isoDate.optional(), to: isoDate.optional(), month: month.optional() }).optional()).query(({ ctx, input }) => purchaseRegister(ctx.db, input ?? {})),
  gstr3b: view.input(z.object({ month })).query(({ ctx, input }) => gstr3b(ctx.db, input)),

  /** Stock value at cost as on a date (the Closing Stock in the P&L and Balance Sheet). */
  stockValue: view.input(z.object({ asOf: isoDate })).query(async ({ ctx, input }) => {
    const s = await stockValueAsOf(ctx.db, input.asOf);
    return { asOf: s.asOf, value: s.value, units: s.units };
  }),

  /** A voucher with what may be done to it (cancel: owner, manual vouchers, open period). */
  voucher: view.input(z.object({ id: z.string().min(1) })).query(async ({ ctx, input }) => {
    const v = await ctx.db.voucher.findUnique({ where: { id: input.id }, include: { entries: { orderBy: { sl: 'asc' }, include: { ledger: { select: { id: true, name: true, group: true } } } } } });
    if (!v) throw new TRPCError({ code: 'NOT_FOUND', message: 'Voucher not found' });
    const [by, lock] = await Promise.all([
      v.createdById ? ctx.db.user.findUnique({ where: { id: v.createdById }, select: { name: true } }) : null,
      booksLockedUntil(ctx.db),
    ]);
    const date = isoDay(v.date)!;
    const locked = !!lock && date <= lock;
    return {
      id: v.id, type: v.type, vchType: VOUCHER_TYPE_LABEL[v.type], number: v.number, date, narration: v.narration, amount: num(v.amount),
      sourceType: v.sourceType, sourceId: v.sourceId, manual: !v.sourceType, cancelled: v.cancelled, cancelReason: v.cancelReason, cancelledAt: v.cancelledAt,
      createdBy: by?.name ?? null, createdAt: v.createdAt, locked, lockedUntil: lock,
      canCancel: !v.sourceType && !v.cancelled && !locked && isOwner(ctx.user),
      entries: v.entries.map((e) => ({ sl: e.sl, ledgerId: e.ledger.id, ledger: e.ledger.name, group: e.ledger.group, groupName: accountGroup(e.ledger.group)?.name ?? e.ledger.group, amount: num(e.amount), debit: Math.max(0, num(e.amount)), credit: Math.max(0, -num(e.amount)), billRef: e.billRef })),
    };
  }),

  /**
   * Ledgers to pick from when entering a voucher: cash / bank, expenses, incomes, capital & loans, and the rest
   * (party ledgers left out: customers and suppliers have their own screens). Balances only with VIEW_ACCOUNTS.
   */
  pickers: viewOrManage.query(async ({ ctx }) => {
    const [rows, tax, lock] = await Promise.all([
      ctx.db.ledger.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, group: true, systemKey: true, customerId: true, supplierId: true, openingBalance: true } }),
      systemLedgerIds(ctx.db, ['INPUT_CGST', 'INPUT_SGST', 'INPUT_IGST', 'CASH']),
      booksLockedUntil(ctx.db),
    ]);
    const showBal = can(ctx.user, 'VIEW_ACCOUNTS');
    const bal = showBal ? await ledgerList(ctx.db, {}) : [];
    const closing = new Map(bal.map((b) => [b.id, b.closing]));
    const item = (l: (typeof rows)[number]) => ({ id: l.id, name: l.name, group: l.group, groupName: accountGroup(l.group)?.name ?? l.group, systemKey: l.systemKey, closing: showBal ? closing.get(l.id) ?? num(l.openingBalance) : null });
    const nonParty = rows.filter((l) => !l.customerId && !l.supplierId);
    const inGroups = (...gs: string[]) => nonParty.filter((l) => gs.includes(l.group)).map(item);
    return {
      cashBank: inGroups('CASH_IN_HAND', 'BANK_ACCOUNTS'),
      expense: inGroups('INDIRECT_EXPENSES', 'DIRECT_EXPENSES'),
      income: inGroups('INDIRECT_INCOMES', 'DIRECT_INCOMES'),
      capital: inGroups('CAPITAL', 'LOANS_LIABILITY'),
      assets: inGroups('FIXED_ASSETS', 'INVESTMENTS', 'DEPOSITS', 'LOANS_ADVANCES'),
      all: rows.map((l) => ({ ...item(l), party: !!(l.customerId || l.supplierId) })),
      inputTax: { cgst: tax.get('INPUT_CGST')!, sgst: tax.get('INPUT_SGST')!, igst: tax.get('INPUT_IGST')! },
      cashId: tax.get('CASH')!,
      lockedUntil: lock,
    };
  }),

  /** "Record an expense": a Payment voucher (Dr expense, Dr input GST if any, Cr cash / bank). */
  recordExpense: manage.input(expenseInput).mutation(({ ctx, input }) => ctx.db.$transaction((tx) => recordExpense(tx, input, ctx.user, ctx.ip), tx60)),
});
