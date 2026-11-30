import { prisma } from '@kush/db';
import { ledgerAccountHtml } from '@kush/api/server';
import { booksPrint, day } from '@/lib/books-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Ledger Account of any ledger (Tally layout). ?from&to (default books start to today), ?detailed=1, ?format=html, ?download=1. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const q = new URL(req.url).searchParams;
  return booksPrint(req, () => ledgerAccountHtml(prisma, id, { from: day(q.get('from')), to: day(q.get('to')), detailed: q.get('detailed') === '1' }));
}
