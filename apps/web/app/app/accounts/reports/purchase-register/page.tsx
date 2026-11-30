import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { Register } from '@/components/accounts/books/books';

export const metadata: Metadata = { title: 'Purchase Register' };
export default async function Page({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  const { from, to } = await searchParams;
  return <Register kind="purchase" from={from} to={to} />;
}
