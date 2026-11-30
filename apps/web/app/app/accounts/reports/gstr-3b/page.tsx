import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { Gstr3b } from '@/components/accounts/books/books';

export const metadata: Metadata = { title: 'GSTR-3B' };
export default async function Page({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  return <Gstr3b month={(await searchParams).month} />;
}
