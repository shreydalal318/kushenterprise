import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { BalanceSheet } from '@/components/accounts/books/final-accounts';

export const metadata: Metadata = { title: 'Balance Sheet' };
export default async function Page({ searchParams }: { searchParams: Promise<{ asOf?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  return <BalanceSheet asOf={(await searchParams).asOf} />;
}
