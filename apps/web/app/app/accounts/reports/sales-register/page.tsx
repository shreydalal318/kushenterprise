import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { Register } from '@/components/accounts/books/books';

export const metadata: Metadata = { title: 'Sales Register' };
export default async function Page({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  const { from, to } = await searchParams;
  return <Register kind="sales" from={from} to={to} />;
}
