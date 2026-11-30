/**
 * Purchases and payables (part of the accounts router): supplier bills, payments to suppliers, and
 * what we owe. Reading needs VIEW_ACCOUNTS or MANAGE_ACCOUNTS (balances and reports VIEW_ACCOUNTS
 * only); entering needs MANAGE_ACCOUNTS; cancelling a bill or deleting a payment is the owner's.
 */
import { can } from '@kush/core';
import { z } from 'zod';
import {
  grnBillDraftInput, payablesSupplierInput, purchaseBillInput, purchaseBillListInput, purchaseRegisterInput, supplierPaymentAllocateInput,
  supplierPaymentDeleteInput, supplierPaymentInput, supplierPaymentListInput, unbilledGrnsInput, voucherCancelInput,
} from '../schemas';
import {
  allocateSupplierPayment, cancelPurchaseBill, createPurchaseBill, createSupplierPayment, deleteSupplierPayment, grnBillDraft,
} from '../services/accounts/payables';
import {
  listPurchaseBills, listSupplierPayments, payablesSummary, payableSuppliers, purchaseBillDetail, purchaseRegister, supplierPaymentDetail, supplierPayables, unbilledGrns,
} from '../services/accounts/purchases';
import { anyPermissionProcedure, ownerProcedure, permissionProcedure, router } from '../trpc';

const view = permissionProcedure('VIEW_ACCOUNTS');
const manage = permissionProcedure('MANAGE_ACCOUNTS');
const viewOrManage = anyPermissionProcedure('VIEW_ACCOUNTS', 'MANAGE_ACCOUNTS');
const tx60 = { timeout: 60_000 };

export const purchaseBillsRouter = router({
  /** Bills by supplier, payment state (due / unpaid / part / paid / overdue), dates; opening bills from Tally included and flagged. */
  list: viewOrManage.input(purchaseBillListInput).query(({ ctx, input }) => listPurchaseBills(ctx.db, input ?? {})),
  /** One bill with lines, tax by rate, payments applied and its Purchase voucher (entries for VIEW_ACCOUNTS). */
  get: viewOrManage.input(z.object({ id: z.string() })).query(({ ctx, input }) => purchaseBillDetail(ctx.db, input.id, { withVoucher: can(ctx.user, 'VIEW_ACCOUNTS') })),
  /** GRNs (goods received) that have no bill yet, oldest first. */
  unbilledGrns: viewOrManage.input(unbilledGrnsInput).query(({ ctx, input }) => unbilledGrns(ctx.db, input ?? {})),
  /** A bill filled in from a GRN, to check against the supplier's bill before saving. */
  fromGrn: viewOrManage.input(grnBillDraftInput).query(({ ctx, input }) => grnBillDraft(ctx.db, input.grnId)),
  /** Purchase register for a period (Excel export uses the same call); opening bills left out. */
  register: view.input(purchaseRegisterInput).query(({ ctx, input }) => purchaseRegister(ctx.db, input)),
  create: manage.input(purchaseBillInput).mutation(({ ctx, input }) => ctx.db.$transaction((tx) => createPurchaseBill(tx, input, ctx.user, ctx.ip), tx60)),
  cancel: ownerProcedure.input(voucherCancelInput).mutation(({ ctx, input }) => ctx.db.$transaction((tx) => cancelPurchaseBill(tx, input.id, input.reason, ctx.user, ctx.ip))),
});

export const supplierPaymentsRouter = router({
  list: viewOrManage.input(supplierPaymentListInput).query(({ ctx, input }) => listSupplierPayments(ctx.db, input ?? {})),
  /** One payment with the bills it paid and what is left on account. */
  get: viewOrManage.input(z.object({ id: z.string() })).query(({ ctx, input }) => supplierPaymentDetail(ctx.db, input.id)),
  create: manage.input(supplierPaymentInput).mutation(({ ctx, input }) => ctx.db.$transaction((tx) => createSupplierPayment(tx, input, ctx.user, ctx.ip), tx60)),
  /** Apply money left on account (an advance) to bills. */
  allocate: manage.input(supplierPaymentAllocateInput).mutation(({ ctx, input }) => ctx.db.$transaction((tx) => allocateSupplierPayment(tx, input, ctx.user, ctx.ip), tx60)),
  /** Owner: delete a payment entered by mistake (its bills are due again, its voucher goes; logged with the reason). */
  remove: ownerProcedure.input(supplierPaymentDeleteInput).mutation(({ ctx, input }) => ctx.db.$transaction((tx) => deleteSupplierPayment(tx, input.id, input.reason, ctx.user, ctx.ip), tx60)),
});

export const payablesRouter = router({
  /** Who we owe: per supplier balance in the books, pending bills, overdue, ageing (0–30 … 90+), on account. */
  summary: view.query(({ ctx }) => payablesSummary(ctx.db)),
  /** One supplier: Pending Bills (Tally layout, opening bills included), ageing, advances, and the ledger id. */
  supplier: view.input(payablesSupplierInput).query(({ ctx, input }) => supplierPayables(ctx.db, input.supplierId)),
  /** Suppliers to pick from when entering a bill or a payment (balances only with VIEW_ACCOUNTS). */
  suppliers: viewOrManage.query(({ ctx }) => payableSuppliers(ctx.db, can(ctx.user, 'VIEW_ACCOUNTS'))),
});
