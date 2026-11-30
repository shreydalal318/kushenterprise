/**
 * Moving the books in and keeping them safe: books start date, Tally / Marg / Busy import, migration
 * check, period lock (owner), bank reconciliation (MANAGE_ACCOUNTS) and the accounting audit trail (owner).
 */
import { TRPCError } from '@trpc/server';
import { ACCOUNT_GROUP_KEYS } from '@kush/core';
import { z } from 'zod';
import { auditList, AUDIT_AREAS, setBooksLock, type AuditArea } from '../services/accounts/audit';
import { bankLedgers, bankStatement, setBankDates } from '../services/accounts/bank-reco';
import { BILL_FIELDS, LEDGER_FIELDS } from '../services/accounts/import-parse';
import { migrationCheck, setBooksFrom, setupStatus } from '../services/accounts/migration';
import { GROUP_CHOICES, loadBook, planImport, previewView, readSheetForMapping, runImport } from '../services/accounts/tally-import';
import { ownerProcedure, permissionProcedure, router } from '../trpc';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date');
const MAX_FILE = 15 * 1024 * 1024;
/** An uploaded file travels as base64 inside the request (mutations only, never in a URL). */
const fileInput = z.object({
  fileName: z.string().trim().max(200).default('upload'),
  base64: z.string().min(1, 'Choose a file').max(Math.ceil((MAX_FILE * 4) / 3) + 16, 'The file must be under 15 MB'),
});
const toBuffer = (f: z.infer<typeof fileInput>) => {
  const buf = Buffer.from(f.base64.replace(/^data:[^,]*,/, ''), 'base64');
  if (!buf.length) throw new TRPCError({ code: 'BAD_REQUEST', message: 'The file is empty' });
  return buf;
};
const col = z.number().int().min(0).max(200).nullable().optional();
const ledgerMapping = z.object({
  headerRow: z.number().int().min(1).max(10_000),
  sheet: z.string().max(200).nullable().optional(),
  columns: z.object(Object.fromEntries(LEDGER_FIELDS.map((f) => [f, col])) as Record<(typeof LEDGER_FIELDS)[number], typeof col>),
  defaultGroup: z.string().max(100).nullable().optional(),
  plainAmount: z.enum(['AUTO', 'DR', 'CR']).default('AUTO'),
});
const billMapping = z.object({
  headerRow: z.number().int().min(1).max(10_000),
  sheet: z.string().max(200).nullable().optional(),
  columns: z.object(Object.fromEntries(BILL_FIELDS.map((f) => [f, col])) as Record<(typeof BILL_FIELDS)[number], typeof col>),
  side: z.enum(['RECEIVABLE', 'PAYABLE']),
});
const decisions = z.object({
  groupMap: z.record(z.string(), z.enum(ACCOUNT_GROUP_KEYS as [string, ...string[]])).default({}),
  parties: z.record(z.string(), z.object({ action: z.enum(['CREATE', 'LEDGER_ONLY', 'LINK']), id: z.string().nullable().optional() })).default({}),
  pnl: z.enum(['AUTO', 'KEEP', 'CLOSE']).default('AUTO'),
  setOpeningFromBills: z.boolean().default(false),
}).default({ groupMap: {}, parties: {}, pnl: 'AUTO', setOpeningFromBills: false });
const importInput = z.object({
  source: z.enum(['TALLY_XML', 'SHEET_LEDGERS', 'SHEET_BILLS']),
  file: fileInput,
  ledgerMapping: ledgerMapping.nullable().optional(),
  billMapping: billMapping.nullable().optional(),
  decisions,
});
const request = (i: z.infer<typeof importInput>) => ({ source: i.source, file: toBuffer(i.file), fileName: i.file.fileName, ledgerMapping: i.ledgerMapping ?? null, billMapping: i.billMapping ?? null, decisions: i.decisions });

const manage = permissionProcedure('MANAGE_ACCOUNTS');

const bankRouter = router({
  ledgers: manage.query(({ ctx }) => bankLedgers(ctx.db)),
  statement: manage.input(z.object({ ledgerId: z.string().min(1), asOf: isoDate.nullable().optional(), show: z.enum(['UNRECONCILED', 'ALL', 'RECONCILED']).default('UNRECONCILED'), from: isoDate.nullable().optional() }))
    .query(({ ctx, input }) => bankStatement(ctx.db, input)),
  reconcile: manage.input(z.object({ items: z.array(z.object({ entryId: z.string().min(1), bankDate: isoDate.nullable() })).min(1).max(1000) }))
    .mutation(({ ctx, input }) => ctx.db.$transaction((tx) => setBankDates(tx, input.items, ctx.user, ctx.ip))),
});

const auditRouter = router({
  areas: ownerProcedure.query(() => Object.entries(AUDIT_AREAS).map(([key, a]) => ({ key: key as AuditArea, label: a.label }))),
  list: ownerProcedure.input(z.object({
    area: z.enum(Object.keys(AUDIT_AREAS) as [AuditArea, ...AuditArea[]]).nullable().optional(),
    actorId: z.string().nullable().optional(), from: isoDate.nullable().optional(), to: isoDate.nullable().optional(),
    q: z.string().trim().max(100).nullable().optional(), cursor: z.string().nullable().optional(), limit: z.number().int().min(1).max(200).default(50),
  }).default({ limit: 50 })).query(({ ctx, input }) => auditList(ctx.db, input)),
});

export const accountsSetupRouter = router({
  /** Where the move from Tally stands (the setup checklist). */
  status: ownerProcedure.query(({ ctx }) => setupStatus(ctx.db)),
  /** The app's groups, for mapping a file's groups. */
  groups: ownerProcedure.query(() => GROUP_CHOICES),
  setBooksFrom: ownerProcedure.input(z.object({ date: isoDate })).mutation(({ ctx, input }) => ctx.db.$transaction((tx) => setBooksFrom(tx, input.date, ctx.user, ctx.ip))),
  /** Lock the books up to a date (null clears the lock). */
  setLock: ownerProcedure.input(z.object({ date: isoDate.nullable() })).mutation(({ ctx, input }) => ctx.db.$transaction((tx) => setBooksLock(tx, input.date, ctx.user, ctx.ip))),
  /** Excel / CSV: the first rows of each sheet with a guessed (or remembered) column mapping. */
  readSheet: ownerProcedure.input(z.object({ file: fileInput })).mutation(({ ctx, input }) => readSheetForMapping(ctx.db, toBuffer(input.file), input.file.fileName)),
  /** Everything the import would do; nothing is saved. */
  previewImport: ownerProcedure.input(importInput).mutation(async ({ ctx, input }) => {
    const req = request(input);
    return previewView(await planImport(ctx.db, await loadBook(req), req));
  }),
  /** The import, in one transaction (idempotent: importing the same file again changes nothing). */
  runImport: ownerProcedure.input(importInput).mutation(async ({ ctx, input }) => {
    const req = request(input);
    const r = await ctx.db.$transaction((tx) => runImport(tx, req, ctx.user, ctx.ip), { timeout: 600_000, maxWait: 20_000 });
    const { plan: _plan, ...result } = r;
    return result;
  }),
  /** Our opening trial balance against Tally's (Excel / CSV / XML), and parties' openings against their bills. */
  checkMigration: ownerProcedure.input(z.object({ file: fileInput.nullable().optional(), format: z.enum(['XML', 'SHEET']).nullable().optional(), mapping: ledgerMapping.nullable().optional() }).default({}))
    .mutation(({ ctx, input }) => migrationCheck(ctx.db, { file: input.file ? toBuffer(input.file) : null, fileName: input.file?.fileName ?? null, format: input.format ?? null, mapping: input.mapping ?? null })),
  bank: bankRouter,
  audit: auditRouter,
});
