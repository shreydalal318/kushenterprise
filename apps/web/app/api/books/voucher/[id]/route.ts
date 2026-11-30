import { prisma } from '@kush/db';
import { voucherHtml } from '@kush/api/server';
import { booksPrint } from '@/lib/books-route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** A voucher printed as Tally prints it (Payment / Receipt / Contra / Journal …). ?format=html, ?download=1. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return booksPrint(req, () => voucherHtml(prisma, id));
}
