import type { Metadata } from 'next';
import { requirePermission } from '@/lib/session';
import { ProfitLoss } from '@/components/accounts/books/final-accounts';

export const metadata: Metadata = { title: 'Profit & Loss A/c' };
export default async function Page({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  await requirePermission('VIEW_ACCOUNTS');
  const { from, to } = await searchParams;
  return <ProfitLoss from={from} to={to} />;
}
