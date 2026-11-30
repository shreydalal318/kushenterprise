import 'server-only';
import { can } from '@kush/core';
import { htmlToPdf } from '@kush/api/server';
import { getSessionUser } from '@/lib/session';

/** A YYYY-MM-DD query value, or undefined. */
export const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);

/**
 * Shared by the books print routes (ledger, voucher, reports): staff with VIEW_ACCOUNTS (the owner always),
 * signed in by cookie (website) or Bearer token (the app). ?format=html returns the page the PDF is printed
 * from, for the app's preview (same locked-down CSP as the customer statement); ?download=1 saves the PDF.
 */
export async function booksPrint(req: Request, build: () => Promise<{ html: string; filename: string }>) {
  const user = await getSessionUser();
  if (!user || user.mustChangePassword) return new Response('Sign in required', { status: 401 });
  if (user.role === 'CUSTOMER' || !can(user, 'VIEW_ACCOUNTS')) return new Response('Not found', { status: 404 });
  const url = new URL(req.url);
  try {
    const page = await build();
    if (url.searchParams.get('format') === 'html') {
      return new Response(page.html.replace('<head>', '<head><meta name="viewport" content="width=820">'), {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:" },
      });
    }
    const { pdf, filename } = await htmlToPdf(page);
    return new Response(new Uint8Array(pdf), {
      headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `${url.searchParams.get('download') ? 'attachment' : 'inline'}; filename="${filename}"`, 'Cache-Control': 'private, no-store' },
    });
  } catch (e) {
    const notFound = /NOT_FOUND|not found/i.test((e as Error).message);
    return new Response(notFound ? 'Not found' : 'Could not create the PDF', { status: notFound ? 404 : 500 });
  }
}
