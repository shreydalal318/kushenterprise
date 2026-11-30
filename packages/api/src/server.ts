// Server-only exports for the Next.js app (route handlers, server components).
export { appRouter, createCaller } from './root';
export { createContext, type Context } from './trpc';
export { validateSessionToken, tokenFromHeaders, type SessionUser, type SessionInfo } from './auth/session';
export { AUTH, env } from './env';
export { saveFile, loadFile, sniffImageType, ALLOWED_IMAGE_TYPES } from './storage';
export { logActivity } from './services/activity';
export { getSettings, settingsView } from './services/settings';
export { nextDocNumber } from './services/numbering';
export { exportPriceSheet, previewPriceImport, type SheetTarget } from './services/price-sheets';
export { resolveCustomerPrices } from './services/pricing';
export { renderDocument, renderDocumentHtml, renderStatement, renderStatementHtml, documentSource, type DocKind } from './services/sales/documents';
export { deliverQueued } from './notify';
export { runSurgeryReminders, startSurgeryReminderSchedule } from './services/reminders';
export { buildReportWorkbook, type SheetSpec } from './services/report-excel';
export { tallyMastersXml, tallyVouchersXml } from './services/integrations/tally';
export { verifyShareToken } from './services/integrations/share';
export { booksReportHtml, htmlToPdf, isBooksReport, ledgerAccountHtml, voucherHtml, BOOKS_REPORTS, type BooksReport } from './services/accounts/books-print';
