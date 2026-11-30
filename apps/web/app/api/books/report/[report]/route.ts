import { prisma } from '@kush/db';
import { booksReportHtml, isBooksReport } from '@kush/api/server';
import { booksPrint, day } from '@/lib/books-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Trial Balance / Profit & Loss / Balance Sheet print:
 * /api/books/report/trial-balance?asOf=…, /profit-loss?from=…&to=…, /balance-sheet?asOf=…
 * ?detailed=0 for the condensed (groups only) view, ?format=html for the app preview, ?download=1.
 */
export async function GET(req: Request, { params }: { params: Promise<{ report: string }> }) {
  const report = (await params).report.replace(/\.pdf$/, '');
  if (!isBooksReport(report)) return new Response('Not found', { status: 404 });
  const q = new URL(req.url).searchParams;
  return booksPrint(req, () => booksReportHtml(prisma, report, { from: day(q.get('from')), to: day(q.get('to')), asOf: day(q.get('asOf')), detailed: q.get('detailed') !== '0' }));
}
